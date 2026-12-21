'use strict';

const http = require('http');
const { URL } = require('url');
const { parseLocalisation } = require('./loc-parser');

const MAX_KEY_LENGTH = 512;

/**
 * Create a tiny read-only HTTP bridge on the loopback interface.
 *
 * @param {object} options
 * @param {string} options.token
 * @param {string} options.extensionOrigin
 * @param {() => ({ text: string, fileName: string, version?: number, isDirty?: boolean } | null)} options.getActiveDocument
 * @param {number} [options.port]
 * @param {string} [options.host]
 */
function createBridgeServer(options) {
  const {
    token,
    extensionOrigin,
    getActiveDocument,
    port = 17653,
    host = '127.0.0.1'
  } = options;

  function sendJson(response, status, payload, origin) {
    const body = JSON.stringify(payload);
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    response.setHeader('Cache-Control', 'no-store');
    if (origin === extensionOrigin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    response.end(body);
  }

  const server = http.createServer((request, response) => {
    const origin = request.headers.origin;
    let parsed;
    try {
      parsed = new URL(request.url, `http://${host}:${port}`);
    } catch {
      sendJson(response, 400, { ok: false, error: 'bad_request' });
      return;
    }

    if (request.method === 'OPTIONS') {
      if (origin !== extensionOrigin) {
        sendJson(response, 403, { ok: false, error: 'origin_not_allowed' });
        return;
      }
      response.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Paratranz-Token',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin'
      });
      response.end();
      return;
    }

    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method_not_allowed' }, origin);
      return;
    }

    if (request.headers['x-paratranz-token'] !== token) {
      sendJson(response, 403, { ok: false, error: 'unauthorized' }, origin);
      return;
    }

    if (parsed.pathname === '/health') {
      sendJson(response, 200, { ok: true, service: 'paratranz-autofill-bridge', version: '0.1.0' }, origin);
      return;
    }

    if (parsed.pathname !== '/lookup') {
      sendJson(response, 404, { ok: false, error: 'not_found' }, origin);
      return;
    }

    const key = parsed.searchParams.get('key') || '';
    if (!key || key.length > MAX_KEY_LENGTH) {
      sendJson(response, 400, { ok: false, error: 'invalid_key' }, origin);
      return;
    }

    let documentSnapshot;
    try {
      documentSnapshot = getActiveDocument();
    } catch (error) {
      sendJson(response, 500, { ok: false, error: 'cannot_read_document', detail: String(error.message || error) }, origin);
      return;
    }

    if (!documentSnapshot) {
      sendJson(response, 409, { ok: false, error: 'no_active_document' }, origin);
      return;
    }

    const entries = parseLocalisation(documentSnapshot.text);
    const entry = entries.get(key);
    const documentInfo = {
      fileName: documentSnapshot.fileName,
      isDirty: Boolean(documentSnapshot.isDirty),
      version: documentSnapshot.version ?? null
    };

    if (!entry) {
      sendJson(response, 404, {
        ok: false,
        error: 'key_not_found',
        key,
        document: documentInfo,
        entryCount: entries.size
      }, origin);
      return;
    }

    sendJson(response, 200, {
      ok: true,
      key,
      value: entry.value,
      line: entry.line,
      document: documentInfo
    }, origin);
  });

  return {
    server,
    port,
    host,
    start() {
      return new Promise((resolve, reject) => {
        const onError = (error) => {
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
      return new Promise((resolve) => {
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

module.exports = { createBridgeServer, MAX_KEY_LENGTH };
