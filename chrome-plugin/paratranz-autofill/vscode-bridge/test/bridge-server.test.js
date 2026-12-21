'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const config = require('../src/config');
const { createBridgeServer } = require('../src/bridge-server');

function request(port, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (options.token !== false) headers['X-Paratranz-Token'] = config.TOKEN;
    if (options.origin) headers.Origin = options.origin;
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: options.path || '/health',
      method: options.method || 'GET',
      headers
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let body = raw;
        try { body = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const repoRoot = path.resolve(__dirname, '../../../..');
  const currentFile = path.join(repoRoot, 'dsh-plugin', '有道-API路径', '批量文本测试', '结果', 'adastra_l_simp_chinese.yml');
  const liveText = fs.readFileSync(currentFile, 'utf8');
  let snapshot = { text: liveText, fileName: path.basename(currentFile), isDirty: true, version: 7 };
  const bridge = createBridgeServer({
    token: config.TOKEN,
    extensionOrigin: config.EXTENSION_ORIGIN,
    getActiveDocument: () => snapshot,
    port: 0
  });
  await bridge.start();
  const port = bridge.server.address().port;

  try {
    let response = await request(port, { path: '/health' });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.ok, true);
    assert.strictEqual(response.body.service, 'paratranz-autofill-bridge');

    response = await request(port, { path: '/health', token: false });
    assert.strictEqual(response.status, 403);
    assert.strictEqual(response.body.error, 'unauthorized');

    response = await request(port, { path: '/lookup?key=' + encodeURIComponent('adastra_focus_130.hint:0') });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.ok, true);
    assert.strictEqual(response.body.value, '在首都颁布§Y太空探索计划§!决议。');
    assert.strictEqual(response.body.line, 123);
    assert.strictEqual(response.body.document.fileName, 'adastra_l_simp_chinese.yml');
    assert.strictEqual(response.body.document.isDirty, true);

    // The bridge must return the live buffer, not only what was last saved.
    snapshot = { ...snapshot, text: snapshot.text.replace('在首都颁布§Y太空探索计划§!决议。', '未保存测试译文\\n第二行'), version: 8 };
    response = await request(port, { path: '/lookup?key=' + encodeURIComponent('adastra_focus_130.hint:0') });
    assert.strictEqual(response.body.value, '未保存测试译文\\n第二行');

    response = await request(port, { path: '/lookup?key=' + encodeURIComponent('does.not.exist:0') });
    assert.strictEqual(response.status, 404);
    assert.strictEqual(response.body.error, 'key_not_found');
    assert.strictEqual(response.body.entryCount, 720);

    response = await request(port, { path: '/lookup?key=', token: true });
    assert.strictEqual(response.status, 400);
    assert.strictEqual(response.body.error, 'invalid_key');

    response = await request(port, { path: '/lookup', method: 'POST' });
    assert.strictEqual(response.status, 405);

    response = await request(port, { path: '/nope' });
    assert.strictEqual(response.status, 404);

    response = await request(port, { path: '/health', method: 'OPTIONS', token: false, origin: config.EXTENSION_ORIGIN });
    assert.strictEqual(response.status, 204);
    assert.strictEqual(response.headers['access-control-allow-origin'], config.EXTENSION_ORIGIN);

    response = await request(port, { path: '/health', method: 'OPTIONS', token: false, origin: 'https://example.com' });
    assert.strictEqual(response.status, 403);

    response = await request(port, { path: '/health', origin: config.EXTENSION_ORIGIN });
    assert.strictEqual(response.headers['access-control-allow-origin'], config.EXTENSION_ORIGIN);
    assert.strictEqual(response.headers['cache-control'], 'no-store');

    snapshot = null;
    response = await request(port, { path: '/lookup?key=x:0' });
    assert.strictEqual(response.status, 409);
    assert.strictEqual(response.body.error, 'no_active_document');
  } finally {
    await bridge.stop();
  }

  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../chrome-extension/manifest.json'), 'utf8'));
  const publicKeyDer = Buffer.from(manifest.key, 'base64');
  const canonicalDer = crypto.createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' })
    .export({ format: 'der', type: 'spki' });
  const digest = crypto.createHash('sha256').update(canonicalDer).digest();
  let derivedId = '';
  for (let index = 0; index < 16; index += 1) {
    derivedId += String.fromCharCode(97 + (digest[index] >> 4));
    derivedId += String.fromCharCode(97 + (digest[index] & 15));
  }
  assert.strictEqual(derivedId, config.EXTENSION_ID);

  const background = fs.readFileSync(path.resolve(__dirname, '../../chrome-extension/background.js'), 'utf8');
  assert.ok(background.includes(config.TOKEN));

  console.log('bridge-server tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
