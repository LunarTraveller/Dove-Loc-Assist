'use strict';

const crypto = require('crypto');
const http = require('http');
const { URL } = require('url');

const MAX_BODY_BYTES = 64 * 1024;
const BRIDGE_SERVICE_NAME = 'paratranz-autofill-vscode-bridge';

class BridgeError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function tokensEqual(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    crypto.timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

function parseProtocolHeader(rawHeader) {
  if (rawHeader === undefined || rawHeader === null) return { present: false, value: null, valid: true };
  const text = String(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader).trim();
  if (!/^\d+$/.test(text)) return { present: true, value: text, valid: false };
  return { present: true, value: Number.parseInt(text, 10), valid: true };
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BridgeError('body_too_large', '请求内容过大', 413));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (size === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new BridgeError('invalid_json', '请求内容必须是 JSON 对象', 400));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new BridgeError('invalid_json', '请求内容不是有效 JSON', 400));
      }
    });
    request.on('error', reject);
  });
}

function isNonEmptyString(value, maxLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

/**
 * Probe an already-occupied loopback port to tell apart another healthy
 * ParaTranz VS Code bridge instance from an unrelated process.
 */
function probeExistingBridge({ host = '127.0.0.1', port = 17654, token, timeoutMs = 1500 } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const headers = {};
    if (typeof token === 'string' && token.length > 0) {
      headers['X-PTA-Token'] = token;
    }

    const req = http.request({
      host,
      port,
      path: '/health',
      method: 'GET',
      headers,
      timeout: timeoutMs
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (raw.length < 32 * 1024) raw += chunk;
      });
      res.on('end', () => {
        let body = null;
        try {
          body = raw ? JSON.parse(raw) : null;
        } catch {}
        if (res.statusCode === 200 && body && body.ok === true && body.service === BRIDGE_SERVICE_NAME) {
          finish({ status: 'sibling_bridge', health: body, httpStatus: res.statusCode });
          return;
        }
        finish({
          status: 'port_conflict',
          reason: res.statusCode === 403 ? 'auth_mismatch' : 'unexpected_service',
          httpStatus: res.statusCode
        });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      finish({ status: 'port_conflict', reason: 'timeout' });
    });
    req.on('error', error => {
      finish({ status: 'port_conflict', reason: error?.code || error?.message || 'probe_error' });
    });
    req.end();
  });
}

/**
 * Loopback HTTP bridge for the Chrome extension.
 * handlers: { health(), resolveEntry({webFilePath,key}), selectRoot(), listDirectory({path}), setRoot({path}) }
 */
function createBridgeServer(options) {
  const {
    token,
    extensionOrigin,
    handlers,
    port = 17654,
    host = '127.0.0.1',
    version = '2.1.0',
    protocolVersion = 2,
    minProtocolVersion = 2
  } = options;
  if (!token) throw new Error('bridge token is required');
  if (!handlers || typeof handlers !== 'object') throw new Error('handlers are required');

  let boundPort = port;

  function setProtocolHeaders(response) {
    response.setHeader('X-PTA-Protocol', String(protocolVersion));
    response.setHeader('X-PTA-Version', String(version));
    response.setHeader('Access-Control-Expose-Headers', 'X-PTA-Protocol, X-PTA-Version');
  }

  function sendJson(response, status, payload, origin) {
    const body = JSON.stringify(payload);
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    setProtocolHeaders(response);
    if (origin === extensionOrigin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    response.end(body);
  }

  function failure(response, error, origin) {
    if (error instanceof BridgeError || error?.name === 'ResolverError') {
      sendJson(
        response,
        error.status || 409,
        {
          ok: false,
          error: error.code || 'bridge_error',
          message: error.message || '桥接操作失败',
          ...(error.details ? { details: error.details } : {})
        },
        origin
      );
      return;
    }
    sendJson(
      response,
      500,
      { ok: false, error: 'bridge_internal_error', message: 'VS Code 桥接内部错误' },
      origin
    );
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    let parsed;
    try {
      parsed = new URL(request.url, `http://${host}:${port}`);
    } catch {
      sendJson(response, 400, { ok: false, error: 'bad_request', message: '请求地址无效' });
      return;
    }

    if (request.method === 'OPTIONS') {
      if (origin !== extensionOrigin) {
        sendJson(response, 403, { ok: false, error: 'origin_not_allowed', message: '请求来源不允许' });
        return;
      }
      setProtocolHeaders(response);
      response.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-PTA-Token, X-PTA-Protocol, X-PTA-Client-Version',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin'
      });
      response.end();
      return;
    }

    if (!tokensEqual(token, request.headers['x-pta-token'])) {
      sendJson(response, 403, { ok: false, error: 'unauthorized', message: '桥接鉴权失败' }, origin);
      return;
    }

    const protocolHeader = parseProtocolHeader(request.headers['x-pta-protocol']);
    if (
      protocolHeader.present &&
      (!protocolHeader.valid || protocolHeader.value < minProtocolVersion || protocolHeader.value > protocolVersion)
    ) {
      sendJson(
        response,
        426,
        {
          ok: false,
          error: 'protocol_mismatch',
          message: `协议版本不兼容：期望 ${minProtocolVersion}–${protocolVersion}，收到 ${protocolHeader.value}`,
          expectedProtocol: protocolVersion,
          minProtocolVersion,
          receivedProtocol: protocolHeader.value
        },
        origin
      );
      return;
    }

    try {
      if (request.method === 'GET' && parsed.pathname === '/health') {
        const health = await handlers.health();
        sendJson(response, 200, {
          ok: true,
          service: BRIDGE_SERVICE_NAME,
          version,
          protocolVersion,
          minProtocolVersion,
          instanceRole: 'primary',
          ...health
        }, origin);
        return;
      }

      if (request.method === 'POST' && parsed.pathname === '/v1/resolve-entry') {
        const body = await readJsonBody(request);
        if (!isNonEmptyString(body.webFilePath, 2048) || !isNonEmptyString(body.key, 512)) {
          throw new BridgeError('invalid_request', 'webFilePath 和 key 必须是非空字符串', 400);
        }
        const result = await handlers.resolveEntry({ webFilePath: body.webFilePath, key: body.key });
        sendJson(response, 200, { ok: true, ...result }, origin);
        return;
      }

      if (request.method === 'POST' && parsed.pathname === '/v1/root/select') {
        await readJsonBody(request);
        const result = await handlers.selectRoot();
        sendJson(response, 200, { ok: true, ...result }, origin);
        return;
      }

      if (request.method === 'POST' && parsed.pathname === '/v1/fs/list') {
        const body = await readJsonBody(request);
        if (body.path !== undefined && body.path !== null && typeof body.path !== 'string') {
          throw new BridgeError('invalid_request', 'path 必须是字符串或 null', 400);
        }
        if (!handlers.listDirectory) throw new BridgeError('not_supported', '目录浏览接口不可用', 501);
        const result = await handlers.listDirectory({ path: body.path || '' });
        sendJson(response, 200, { ok: true, ...result }, origin);
        return;
      }

      if (request.method === 'POST' && parsed.pathname === '/v1/root/set') {
        const body = await readJsonBody(request);
        if (!isNonEmptyString(body.path, 4096)) {
          throw new BridgeError('invalid_request', 'path 必须是非空字符串', 400);
        }
        if (!handlers.setRoot) throw new BridgeError('not_supported', '设置目录接口不可用', 501);
        const result = await handlers.setRoot({ path: body.path });
        sendJson(response, 200, { ok: true, ...result }, origin);
        return;
      }

      const knownPaths = [
        '/health', '/v1/resolve-entry', '/v1/root/select', '/v1/fs/list', '/v1/root/set'
      ];
      if (knownPaths.includes(parsed.pathname)) {
        sendJson(response, 405, { ok: false, error: 'method_not_allowed', message: '请求方法不允许' }, origin);
        return;
      }
      sendJson(response, 404, { ok: false, error: 'not_found', message: '未知的桥接接口' }, origin);
    } catch (error) {
      failure(response, error, origin);
    }
  });

  return {
    server,
    host,
    get port() {
      return boundPort;
    },
    start() {
      return new Promise((resolve, reject) => {
        const onError = error => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const address = server.address();
          boundPort = typeof address === 'object' && address ? address.port : port;
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
    },
    stop() {
      return new Promise(resolve => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
  };
}

module.exports = {
  createBridgeServer,
  probeExistingBridge,
  BridgeError,
  readJsonBody,
  tokensEqual,
  BRIDGE_SERVICE_NAME
};
