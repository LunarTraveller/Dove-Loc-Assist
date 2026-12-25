'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createBridgeServer, probeExistingBridge, BridgeError } = require('../src/bridge-server');
const { ResolverError } = require('../src/file-resolver');
const { parseLocalisation } = require('../src/loc-parser');
const config = require('../src/config');

const TEST_TOKEN = 'a'.repeat(48);

function request(port, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(options.headers || {}) };
    if (options.token !== false) headers['X-PTA-Token'] = options.token || TEST_TOKEN;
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

test('serves authenticated health with protocol v2 headers, entry resolution and root selection', async t => {
  const sampleLoc = 'l_simp_chinese:\n sample_focus.hint:0 "在首都颁布§Y太空探索计划§!决议。"\n';
  const parsed = parseLocalisation(sampleLoc);
  const entry = parsed.entries.get('sample_focus.hint:0');
  let selectCalls = 0;
  let lastKey = null;
  const bridge = createBridgeServer({
    token: TEST_TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    version: '2.1.0',
    protocolVersion: 2,
    minProtocolVersion: 2,
    handlers: {
      health: async () => ({ workspaceTrusted: true, rootConfigured: true, rootName: '译文' }),
      resolveEntry: async ({ key }) => {
        lastKey = key;
        return { key, value: entry.value, line: entry.line, document: { fileName: 'sample_l_simp_chinese.yml', isDirty: true } };
      },
      selectRoot: async () => {
        selectCalls += 1;
        return { cancelled: false, root: '/mock/translations', rootName: 'translations' };
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  assert.ok(bridge.port > 0);
  const port = bridge.port;
  assert.equal(port, bridge.server.address().port);

  let response = await request(port, { headers: { 'X-PTA-Protocol': '2', 'X-PTA-Client-Version': '2.1.0' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.service, 'paratranz-autofill-vscode-bridge');
  assert.equal(response.body.version, '2.1.0');
  assert.equal(response.body.protocolVersion, 2);
  assert.equal(response.body.minProtocolVersion, 2);
  assert.equal(response.body.instanceRole, 'primary');
  assert.equal(response.body.rootName, '译文');
  assert.equal(response.headers['x-pta-protocol'], '2');
  assert.equal(response.headers['x-pta-version'], '2.1.0');
  assert.equal(response.headers['access-control-expose-headers'], 'X-PTA-Protocol, X-PTA-Version');

  // Missing X-PTA-Protocol stays backward-compatible for CLI/tests.
  response = await request(port);
  assert.equal(response.status, 200);

  // Wrong token is rejected.
  response = await request(port, { token: 'wrong' });
  assert.equal(response.status, 403);
  assert.equal(response.body.error, 'unauthorized');

  response = await request(port, {
    method: 'POST',
    path: '/v1/resolve-entry',
    json: { webFilePath: '集中汉化/Example Mod/sample_l_english.yml', key: 'sample_focus.hint:0' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.value, '在首都颁布§Y太空探索计划§!决议。');
  assert.equal(response.body.document.isDirty, true);
  assert.equal(lastKey, 'sample_focus.hint:0');

  response = await request(port, { method: 'POST', path: '/v1/root/select', json: {} });
  assert.equal(response.status, 200);
  assert.equal(response.body.rootName, 'translations');
  assert.equal(selectCalls, 1);

  response = await request(port, { path: '/health', method: 'OPTIONS', token: false, origin: config.EXTENSION_ORIGIN });
  assert.equal(response.status, 204);
  assert.equal(response.headers['access-control-allow-origin'], config.EXTENSION_ORIGIN);
  assert.match(response.headers['access-control-allow-headers'], /X-PTA-Protocol/);
  assert.match(response.headers['access-control-allow-headers'], /X-PTA-Client-Version/);
  assert.equal(response.headers['x-pta-protocol'], '2');
  assert.equal(response.headers['x-pta-version'], '2.1.0');
  assert.equal(response.headers['cache-control'], undefined);
});

test('rejects incompatible X-PTA-Protocol with HTTP 426 protocol_mismatch', async t => {
  const bridge = createBridgeServer({
    token: TEST_TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    version: '2.1.0',
    protocolVersion: 2,
    minProtocolVersion: 2,
    handlers: {
      health: async () => ({ workspaceTrusted: true })
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  assert.ok(bridge.port > 0);
  const port = bridge.port;
  assert.equal(port, bridge.server.address().port);

  for (const [raw, expected] of [['1', 1], ['3', 3], ['bad', 'bad']]) {
    const response = await request(port, { headers: { 'X-PTA-Protocol': raw } });
    assert.equal(response.status, 426);
    assert.equal(response.body.ok, false);
    assert.equal(response.body.error, 'protocol_mismatch');
    assert.equal(response.body.expectedProtocol, 2);
    assert.equal(response.body.minProtocolVersion, 2);
    assert.equal(response.body.receivedProtocol, expected);
  }
});

test('maps handler errors and ResolverError status codes to structured JSON', async t => {
  const bridge = createBridgeServer({
    token: TEST_TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    handlers: {
      health: async () => ({ workspaceTrusted: true }),
      resolveEntry: async ({ key }) => {
        if (key === 'missing') throw new ResolverError('file_not_found', '找不到文件', {}, 404);
        throw new BridgeError('workspace_untrusted', '请先信任工作区', 409);
      },
      listDirectory: async ({ path: dir }) => {
        if (dir === 'bad') throw new ResolverError('invalid_directory', '目录路径无效', {}, 400);
        throw new ResolverError('not_a_directory', '不是文件夹', {}, 422);
      },
      selectRoot: async () => ({ cancelled: true })
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  assert.ok(bridge.port > 0);
  const port = bridge.port;
  assert.equal(port, bridge.server.address().port);

  let response = await request(port, {
    method: 'POST',
    path: '/v1/resolve-entry',
    json: { webFilePath: 'x_english.yml', key: 'k' }
  });
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { ok: false, error: 'workspace_untrusted', message: '请先信任工作区' });

  response = await request(port, {
    method: 'POST',
    path: '/v1/resolve-entry',
    json: { webFilePath: 'x_english.yml', key: 'missing' }
  });
  assert.equal(response.status, 404);
  assert.equal(response.body.error, 'file_not_found');

  response = await request(port, { method: 'POST', path: '/v1/fs/list', json: { path: 'bad' } });
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'invalid_directory');

  response = await request(port, { method: 'POST', path: '/v1/fs/list', json: { path: '/mock/file' } });
  assert.equal(response.status, 422);
  assert.equal(response.body.error, 'not_a_directory');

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

test('static config is read-only with empty tokens and matches shared config', () => {
  const shared = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../shared/config.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  const staticCfg = config.readStaticConfig();
  assert.equal(staticCfg.vscodeBridge.token, '');
  assert.equal(staticCfg.dshGateway.token, '');
  assert.equal(config.TOKEN, '');
  assert.equal(config.PORT, shared.vscodeBridge.port);
  assert.equal(config.EXTENSION_ORIGIN, shared.chromeExtension.origin);
  assert.equal(config.VERSION, pkg.version);
});

test('ensureLocalConfig bootstraps atomically with distinct tokens and converges on concurrent calls', async t => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pta2-local-cfg-'));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  const localConfigPath = path.join(dir, '.paratranz-autofill-2.0', 'local-config.json');

  const results = await Promise.all(
    Array.from({ length: 5 }, () => Promise.resolve().then(() => config.ensureLocalConfig({ localConfigPath })))
  );
  const createdCount = results.filter(item => item.created).length;
  assert.equal(createdCount, 1);
  const firstToken = results[0].config.vscodeBridge.token;
  assert.match(firstToken, /^[0-9a-f]{48}$/);
  assert.match(results[0].config.dshGateway.token, /^[0-9a-f]{48}$/);
  assert.notEqual(results[0].config.vscodeBridge.token, results[0].config.dshGateway.token);
  for (const item of results) {
    assert.equal(item.config.vscodeBridge.token, firstToken);
    assert.equal(item.config.dshGateway.token, results[0].config.dshGateway.token);
  }
  if (process.platform !== 'win32') {
    const fileMode = fs.statSync(localConfigPath).mode & 0o777;
    const dirMode = fs.statSync(path.dirname(localConfigPath)).mode & 0o777;
    assert.equal(fileMode, 0o600);
    assert.equal(dirMode, 0o700);
  }

  const overridden = config.loadRuntimeConfig({
    localConfigPath,
    port: 18654,
    env: { PTA_VSCODE_TOKEN: 'b'.repeat(48) }
  });
  assert.equal(overridden.port, 18654);
  assert.equal(overridden.token, 'b'.repeat(48));

  const pairing = config.buildPairingPayload(overridden.localConfig, { vscodePort: overridden.port });
  assert.equal(pairing.vscodeBridge.port, 18654);
  assert.equal(pairing.vscodeBridge.token, firstToken);
  assert.equal(pairing.dshGateway.token, results[0].config.dshGateway.token);
});

test('probeExistingBridge distinguishes sibling bridge from foreign port conflicts', async t => {
  const bridge = createBridgeServer({
    token: TEST_TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    port: 0,
    handlers: {
      health: async () => ({ workspaceTrusted: true, rootConfigured: false, rootName: null })
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  const bridgePort = bridge.server.address().port;

  const sibling = await probeExistingBridge({ host: '127.0.0.1', port: bridgePort, token: TEST_TOKEN });
  assert.equal(sibling.status, 'sibling_bridge');
  assert.equal(sibling.health.service, 'paratranz-autofill-vscode-bridge');

  const wrongToken = await probeExistingBridge({ host: '127.0.0.1', port: bridgePort, token: 'wrong' });
  assert.equal(wrongToken.status, 'port_conflict');
  assert.equal(wrongToken.reason, 'auth_mismatch');

  const foreign = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'other-service' }));
  });
  await new Promise(resolve => foreign.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => foreign.close(resolve)));
  const foreignPort = foreign.address().port;

  const conflict = await probeExistingBridge({ host: '127.0.0.1', port: foreignPort, token: TEST_TOKEN });
  assert.equal(conflict.status, 'port_conflict');
  assert.equal(conflict.reason, 'unexpected_service');
});

test('browses directories and sets the root only through authenticated POST routes', async t => {
  const calls = [];
  const mockHome = path.join('/mock', 'home');
  const mockRoot = path.join('/mock', 'translations');
  const bridge = createBridgeServer({
    token: TEST_TOKEN,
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
          entries: [{ name: 'translations', path: path.join(directoryPath || '/', 'translations') }],
          shortcuts: [{ name: '主目录', path: mockHome }],
          drives: [{ name: '/', path: '/' }],
          truncated: false
        };
      },
      setRoot: async ({ path: directoryPath }) => {
        calls.push(['set', directoryPath]);
        return { cancelled: false, root: directoryPath, rootName: 'translations', fileCount: 42 };
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.stop());
  assert.ok(bridge.port > 0);
  const port = bridge.port;
  assert.equal(port, bridge.server.address().port);
  let response = await request(port, { method: 'POST', path: '/v1/fs/list', json: { path: '' } });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.drives[0].name, '/');
  assert.deepEqual(calls[0], ['list', '']);
  response = await request(port, { method: 'POST', path: '/v1/root/set', json: { path: mockRoot } });
  assert.equal(response.status, 200);
  assert.equal(response.body.fileCount, 42);
  assert.deepEqual(calls[1], ['set', mockRoot]);
  response = await request(port, { method: 'POST', path: '/v1/fs/list', json: { path: 42 } });
  assert.equal(response.status, 400);
  response = await request(port, { method: 'POST', path: '/v1/root/set', json: { path: '' } });
  assert.equal(response.status, 400);
  response = await request(port, { path: '/v1/fs/list' });
  assert.equal(response.status, 405);
});
