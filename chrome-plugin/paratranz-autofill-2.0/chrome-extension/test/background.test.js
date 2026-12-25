'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadBackground(options = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  const sessionStored = { ...(options.sessionStored || {}) };
  const localStored = { ...(options.localStored || {}) };
  const messageListeners = [];
  const removedListeners = [];
  const fetchCalls = [];
  const openedTabs = [];
  const chrome = {
    runtime: {
      id: 'test-extension-id',
      lastError: null,
      onMessage: { addListener(listener) { messageListeners.push(listener); } }
    },
    storage: {
      session: {
        get(key, callback) {
          if (typeof key === 'string') {
            const result = {};
            if (Object.prototype.hasOwnProperty.call(sessionStored, key)) result[key] = sessionStored[key];
            callback(result);
          } else {
            callback({ ...sessionStored });
          }
        },
        set(values, callback) {
          Object.assign(sessionStored, values);
          callback?.();
        },
        remove(key, callback) {
          delete sessionStored[key];
          callback?.();
        }
      },
      local: {
        get(key, callback) {
          if (typeof key === 'string') {
            const result = {};
            if (Object.prototype.hasOwnProperty.call(localStored, key)) result[key] = localStored[key];
            callback(result);
          } else {
            callback({ ...localStored });
          }
        },
        set(values, callback) {
          Object.assign(localStored, values);
          callback?.();
        },
        remove(key, callback) {
          delete localStored[key];
          callback?.();
        }
      }
    },
    tabs: {
      onRemoved: { addListener(listener) { removedListeners.push(listener); } },
      create(createOpts, callback) {
        openedTabs.push(createOpts);
        callback?.();
      }
    }
  };
  const context = {
    chrome,
    console,
    URL,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (options.fetch) return options.fetch(url, init);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true })
      };
    },
    importScripts(scriptPath) {
      if (scriptPath === 'src/config.js') {
        context.PTA2 = {
          config: {
            productName: 'ParaTranz-autofill-2.0',
            version: '2.1.0',
            protocolVersion: 2,
            minProtocolVersion: 2,
            dsh: { base: 'http://127.0.0.1:17655', token: options.defaultDshToken ?? '' },
            vscode: { base: 'http://127.0.0.1:17654', token: options.defaultVscodeToken ?? '' }
          }
        };
      } else if (scriptPath === 'src/config.local.js') {
        if (options.fileLocalConfig) {
          context.PTA2_LOCAL_CONFIG = options.fileLocalConfig;
        } else {
          throw new Error('config.local.js not found');
        }
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'background.js' });
  assert.equal(messageListeners.length, 1);

  function send(message, tabId = 1) {
    let response;
    const keepOpen = messageListeners[0]({ channel: 'paratranz-autofill-2', ...message }, {
      id: chrome.runtime.id,
      tab: tabId === null ? undefined : { id: tabId }
    }, value => { response = value; });
    return { response, keepOpen };
  }

  async function sendAsync(message, tabId = 1) {
    return new Promise(resolve => {
      const keepOpen = messageListeners[0]({ channel: 'paratranz-autofill-2', ...message }, {
        id: chrome.runtime.id,
        tab: tabId === null ? undefined : { id: tabId }
      }, value => resolve(value));
      if (!keepOpen) {
        // Handler responded synchronously or ignored.
      }
    });
  }

  return { stored: sessionStored, localStored, send, sendAsync, removedListeners, fetchCalls, openedTabs };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('background tab sessions are isolated so a new tab cannot inherit or clear another tab small-mode consent', () => {
  const background = loadBackground({
    fileLocalConfig: {
      vscode: { base: 'http://127.0.0.1:17654', token: 'file-vscode-token-123456' },
      dsh: { base: 'http://127.0.0.1:17655', token: 'file-dsh-token-123456' }
    }
  });
  assert.deepEqual(plain(background.send({ type: 'session-get', defaults: { mode: null, skipProofread: false } }, 1).response), {
    mode: null, skipProofread: false
  });
  const saved = background.send({ type: 'session-set', values: { mode: 'small', skipProofread: false } }, 1);
  assert.equal(saved.keepOpen, true);
  assert.equal(saved.response.ok, true);
  assert.equal(background.stored['pta2-tab-session:1'].mode, 'small');
  assert.equal(Object.prototype.hasOwnProperty.call(background.stored, 'mode'), false);

  assert.deepEqual(plain(background.send({ type: 'session-get', defaults: { mode: null, skipProofread: false } }, 2).response), {
    mode: null, skipProofread: false
  });
  assert.deepEqual(plain(background.send({ type: 'session-get', defaults: { mode: null, skipProofread: false } }, 1).response), {
    mode: 'small', skipProofread: false
  });

  background.send({ type: 'session-set', values: { mode: 'api', skipProofread: false } }, 2);
  assert.equal(background.stored['pta2-tab-session:1'].mode, 'small');
  assert.equal(background.stored['pta2-tab-session:2'].mode, 'api');
});

test('closing a small-mode tab stops Hunyuan only after the last other small-mode tab is gone', async () => {
  const background = loadBackground({
    fileLocalConfig: {
      dsh: { base: 'http://127.0.0.1:17655', token: 'test-gateway-token' },
      vscode: { base: 'http://127.0.0.1:17654', token: 'test-vscode-token' }
    }
  });
  background.send({ type: 'session-set', values: { mode: 'small', skipProofread: false } }, 11);
  background.send({ type: 'session-set', values: { mode: 'api', skipProofread: false } }, 12);
  background.send({ type: 'session-set', values: { mode: 'small', skipProofread: false } }, 13);
  assert.equal(background.removedListeners.length, 1);
  background.removedListeners[0](11);
  assert.equal(background.stored['pta2-tab-session:11'], undefined);
  assert.equal(background.stored['pta2-tab-session:12'].mode, 'api');
  assert.equal(background.stored['pta2-tab-session:13'].mode, 'small');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(background.fetchCalls.length, 0, 'another live small-mode tab still uses the model');

  background.removedListeners[0](13);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(background.fetchCalls.length, 1);
  assert.equal(background.fetchCalls[0].url, 'http://127.0.0.1:17655/v1/hunyuan/stop');
  assert.equal(background.fetchCalls[0].init.method, 'POST');
  assert.equal(background.fetchCalls[0].init.headers['X-PTA-Token'], 'test-gateway-token');
  assert.equal(background.fetchCalls[0].init.headers['X-PTA-Protocol'], '2');
  assert.equal(background.fetchCalls[0].init.headers['X-PTA-Client-Version'], '2.1.0');

  const noTab = background.send({ type: 'session-get', defaults: { mode: null } }, null);
  assert.deepEqual(plain(noTab.response), { mode: null });
  const noSet = background.send({ type: 'session-set', values: { mode: 'small' } }, null);
  assert.equal(noSet.response.ok, false);
  assert.equal(noSet.response.error, 'tab_context_missing');
  assert.deepEqual(Object.keys(background.stored), ['pta2-tab-session:12']);
  background.removedListeners[0](12);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(background.fetchCalls.length, 1, 'closing an API-mode tab must not stop Hunyuan');
});

test('missing token fails fast with token_not_configured before any network fetch', async () => {
  const background = loadBackground();
  const res = await background.sendAsync({ type: 'request', target: 'dsh', method: 'GET', path: '/health' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'token_not_configured');
  assert.match(res.message, /配对/);
  assert.equal(background.fetchCalls.length, 0);

  const info = await background.sendAsync({ type: 'get-local-config' });
  assert.equal(info.ok, true);
  assert.equal(info.vscode.configured, false);
  assert.equal(info.vscode.source, 'none');
  assert.equal(info.dsh.configured, false);
  assert.equal(info.dsh.source, 'none');
});

test('config priority prefers chrome.storage.local over config.local.js over defaults and sends protocol headers', async () => {
  const background = loadBackground({
    fileLocalConfig: {
      vscode: { base: 'http://127.0.0.1:17654', token: 'file-vscode-11111111' },
      dsh: { base: 'http://127.0.0.1:17655', token: 'file-dsh-22222222' }
    }
  });

  // Uses file config first.
  await background.sendAsync({ type: 'request', target: 'dsh', method: 'GET', path: '/health' });
  assert.equal(background.fetchCalls[0].url, 'http://127.0.0.1:17655/health');
  assert.equal(background.fetchCalls[0].init.headers['X-PTA-Token'], 'file-dsh-22222222');
  assert.equal(background.fetchCalls[0].init.headers['X-PTA-Protocol'], '2');
  assert.equal(background.fetchCalls[0].init.headers['X-PTA-Client-Version'], '2.1.0');

  // Override via flat pairing payload in storage.local.
  const savedFlat = await background.sendAsync({
    type: 'set-local-config',
    payload: JSON.stringify({
      vscodeToken: 'flat-vscode-99999999',
      dshToken: 'flat-dsh-88888888',
      dshBase: 'http://127.0.0.1:27655'
    })
  });
  assert.equal(savedFlat.ok, true);
  assert.equal(savedFlat.hasStorageOverride, true);
  assert.equal(savedFlat.vscode.source, 'storage');
  assert.equal(savedFlat.dsh.source, 'storage');
  assert.equal(savedFlat.dsh.base, 'http://127.0.0.1:27655');
  assert.equal(savedFlat.dsh.tokenPreview, 'flat…8888');
  assert.equal(JSON.stringify(savedFlat).includes('flat-dsh-88888888'), false, 'must not return raw token');

  await background.sendAsync({ type: 'request', target: 'dsh', method: 'GET', path: '/health' });
  assert.equal(background.fetchCalls[1].url, 'http://127.0.0.1:27655/health');
  assert.equal(background.fetchCalls[1].init.headers['X-PTA-Token'], 'flat-dsh-88888888');

  // open-settings validates against the resolved dsh.base.
  const badSettings = await background.sendAsync({ type: 'open-settings', url: 'http://127.0.0.1:17655/settings#token=x' });
  assert.equal(badSettings.ok, false);
  assert.equal(badSettings.error, 'invalid_settings_url');
  const okSettings = await background.sendAsync({ type: 'open-settings', url: 'http://127.0.0.1:27655/settings#token=x' });
  assert.equal(okSettings.ok, true);
  assert.equal(background.openedTabs.length, 1);

  // Override via raw local-config.json shape.
  const savedRaw = await background.sendAsync({
    type: 'set-local-config',
    payload: {
      schemaVersion: 1,
      vscodeBridge: { host: '127.0.0.1', port: 18654, token: 'raw-vscode-abcdef12' },
      dshGateway: { host: '127.0.0.1', port: 18655, token: 'raw-dsh-12345678' }
    }
  });
  assert.equal(savedRaw.ok, true);
  assert.equal(savedRaw.vscode.base, 'http://127.0.0.1:18654');
  assert.equal(savedRaw.dsh.base, 'http://127.0.0.1:18655');

  await background.sendAsync({ type: 'request', target: 'vscode', method: 'GET', path: '/health' });
  assert.equal(background.fetchCalls[2].url, 'http://127.0.0.1:18654/health');
  assert.equal(background.fetchCalls[2].init.headers['X-PTA-Token'], 'raw-vscode-abcdef12');

  // Clearing storage override falls back cleanly to config.local.js.
  const cleared = await background.sendAsync({ type: 'clear-local-config' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.hasStorageOverride, false);
  assert.equal(cleared.dsh.source, 'file');
  assert.equal(cleared.dsh.base, 'http://127.0.0.1:17655');
});

test('set-local-config rejects malformed JSON, empty objects, and non-loopback URLs', async () => {
  const background = loadBackground();
  for (const payload of [
    '',
    '{not-json',
    '{}',
    { dshBase: 'https://evil.example.com:17655', dshToken: 'tok' },
    { vscodeBase: 'http://127.0.0.1:17654/extra', vscodeToken: 'tok' }
  ]) {
    const res = await background.sendAsync({ type: 'set-local-config', payload });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'invalid_pairing_config');
  }
});
