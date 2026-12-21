'use strict';

const http = require('http');
const { URL } = require('url');

const MAX_BODY_BYTES = 64 * 1024;

class BridgeError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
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
 * Loopback HTTP bridge for the Chrome extension.
 * handlers: { health(), resolveEntry({webFilePath,key}), selectRoot() }
 */
function createBridgeServer(options) {
  const {
    token,
    extensionOrigin,
    handlers,
    port = 17654,
    host = '127.0.0.1',
    version = '2.0.0'
  } = options;
  if (!token) throw new Error('bridge token is required');
  if (!handlers || typeof handlers !== 'object') throw new Error('handlers are required');

  function sendJson(response, status, payload, origin) {
    const body = JSON.stringify(payload);
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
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
      response.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-PTA-Token',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin'
      });
      response.end();
      return;
    }

    if (request.headers['x-pta-token'] !== token) {
      sendJson(response, 403, { ok: false, error: 'unauthorized', message: '桥接鉴权失败' }, origin);
      return;
    }

    try {
      if (request.method === 'GET' && parsed.pathname === '/health') {
        const health = await handlers.health();
        sendJson(response, 200, {
          ok: true,
          service: 'paratranz-autofill-vscode-bridge',
          version,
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
    port,
    host,
    start() {
      return new Promise((resolve, reject) => {
        const onError = error => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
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

module.exports = { createBridgeServer, BridgeError, readJsonBody };
