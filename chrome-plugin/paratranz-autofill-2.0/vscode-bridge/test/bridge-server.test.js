'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { createBridgeServer, BridgeError } = require('../src/bridge-server');
const { parseLocalisation } = require('../src/loc-parser');
const config = require('../src/config');

function request(port, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (options.token !== false) headers['X-PTA-Token'] = options.token || config.TOKEN;
    if (options.origin) headers.Origin = options.origin;
    let payload;
    if (options.json !== undefined) {
      payload = Buffer.from(JSON.stringify(options.json));
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: options.path || '/health',
      method: options.method || 'GET',
      headers
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        let body = raw;
        try { body = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('serves authenticated health, entry resolution and root selection', async t => {
  const realFile = path.resolve(__dirname, '../../../../dsh-plugin/有道-API路径/批量文本测试/结果/adastra_l_simp_chinese.yml');
  const parsed = parseLocalisation(fs.readFileSync(realFile, 'utf8'));
  const entry = parsed.entries.get('adastra_focus_130.hint:0');
  let selectCalls = 0;
  let lastKey = null;
  const bridge = createBridgeServer({
    token: config.TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    handlers: {
      health: async () => ({ workspaceTrusted: true, rootConfigured: true, rootName: '译文' }),
      resolveEntry: async ({ key }) => {
        lastKey = key;
        return { key, value: entry.value, line: entry.line, document: { fileName: 'adastra_l_simp_chinese.yml', isDirty: true } };
      },
      selectRoot: async () => {
        selectCalls += 1;
        return { cancelled: false, root: 'D:/译文', rootName: '译文' };
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  const port = bridge.server.address().port;

  let response = await request(port);
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.service, 'paratranz-autofill-vscode-bridge');
  assert.equal(response.body.version, config.VERSION);
  assert.equal(response.body.rootName, '译文');

  response = await request(port, { token: 'wrong' });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'unauthorized');

  response = await request(port, {
    method: 'POST',
    path: '/v1/resolve-entry',
    json: { webFilePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml', key: 'adastra_focus_130.hint:0' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.value, '在首都颁布§Y太空探索计划§!决议。');
  assert.equal(response.body.document.isDirty, true);
  assert.equal(lastKey, 'adastra_focus_130.hint:0');

  response = await request(port, { method: 'POST', path: '/v1/root/select', json: {} });
  assert.equal(response.status, 200);
  assert.equal(response.body.rootName, '译文');
  assert.equal(selectCalls, 1);

  response = await request(port, { path: '/health', method: 'OPTIONS', token: false, origin: config.EXTENSION_ORIGIN });
  assert.equal(response.status, 204);
  assert.equal(response.headers['access-control-allow-origin'], config.EXTENSION_ORIGIN);
  assert.equal(response.headers['cache-control'], undefined);
});

test('maps handler errors to structured JSON and validates inputs', async t => {
  const bridge = createBridgeServer({
    token: config.TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    handlers: {
      health: async () => ({ workspaceTrusted: true }),
      resolveEntry: async () => {
        throw new BridgeError('workspace_untrusted', '请先信任工作区', 409);
      },
      selectRoot: async () => ({ cancelled: true })
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  const port = bridge.server.address().port;

  let response = await request(port, {
    method: 'POST',
    path: '/v1/resolve-entry',
    json: { webFilePath: 'x_english.yml', key: 'k' }
  });
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { ok: false, error: 'workspace_untrusted', message: '请先信任工作区' });

  response = await request(port, { method: 'POST', path: '/v1/resolve-entry', json: { key: '' } });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'invalid_request');

  response = await request(port, { path: '/v1/resolve-entry' });
  assert.equal(response.status, 405);

  response = await request(port, { path: '/health', method: 'OPTIONS', token: false, origin: 'https://evil.example' });
  assert.equal(response.status, 403);

  response = await request(port, { path: '/nope' });
  assert.equal(response.status, 404);
});

test('config token and port agree with shared config', () => {
  const shared = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../shared/config.json'), 'utf8'));
  assert.equal(config.TOKEN, shared.vscodeBridge.token);
  assert.equal(config.PORT, shared.vscodeBridge.port);
  assert.equal(config.EXTENSION_ORIGIN, shared.chromeExtension.origin);
});

test('browses directories and sets the root only through authenticated POST routes', async t => {
  const calls = [];
  const bridge = createBridgeServer({
    token: config.TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    handlers: {
      health: async () => ({ workspaceTrusted: true }),
      resolveEntry: async () => ({}),
      selectRoot: async () => ({ cancelled: true }),
      listDirectory: async ({ path: directoryPath }) => {
        calls.push(['list', directoryPath]);
        return {
          path: directoryPath,
          parent: null,
          entries: [{ name: '译文', path: directoryPath + '\\译文' }],
          shortcuts: [{ name: '主目录', path: 'C:\\Users\\ASUS' }],
          drives: [{ name: 'E:', path: 'E:\\' }],
          truncated: false
        };
      },
      setRoot: async ({ path: directoryPath }) => {
        calls.push(['set', directoryPath]);
        return { cancelled: false, root: directoryPath, rootName: '译文', fileCount: 720 };
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  const port = bridge.server.address().port;
  let response = await request(port, { method: 'POST', path: '/v1/fs/list', json: { path: '' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.drives[0].name, 'E:');
  assert.deepEqual(calls[0], ['list', '']);
  response = await request(port, { method: 'POST', path: '/v1/root/set', json: { path: 'E:\\译文' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.fileCount, 720);
  assert.deepEqual(calls[1], ['set', 'E:\\译文']);
  response = await request(port, { method: 'POST', path: '/v1/fs/list', json: { path: 42 } });
  assert.equal(response.status, 400);
  response = await request(port, { method: 'POST', path: '/v1/root/set', json: { path: '' } });
  assert.equal(response.status, 400);
  response = await request(port, { path: '/v1/fs/list' });
  assert.equal(response.status, 405);
});
