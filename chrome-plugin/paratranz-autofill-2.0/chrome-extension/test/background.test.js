'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadBackground() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  const stored = {};
  const messageListeners = [];
  const removedListeners = [];
  const fetchCalls = [];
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
            if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key];
            callback(result);
          } else {
            callback({ ...stored });
          }
        },
        set(values, callback) {
          Object.assign(stored, values);
          callback?.();
        },
        remove(key, callback) {
          delete stored[key];
          callback?.();
        }
      }
    },
    tabs: {
      onRemoved: { addListener(listener) { removedListeners.push(listener); } },
      create(options, callback) { callback?.(); }
    }
  };
  const context = {
    chrome,
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return { ok: true };
    },
    importScripts() {
      context.PTA2 = {
        config: {
          dsh: { base: 'http://127.0.0.1:17655', token: 'test-gateway-token' },
          vscode: { base: 'http://127.0.0.1:17654', token: 'test-vscode-token' }
        }
      };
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
  return { stored, send, removedListeners, fetchCalls };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('background tab sessions are isolated so a new tab cannot inherit or clear another tab small-mode consent', () => {
  const background = loadBackground();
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
  const background = loadBackground();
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
