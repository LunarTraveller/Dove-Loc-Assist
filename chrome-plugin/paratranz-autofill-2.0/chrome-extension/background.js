'use strict';

importScripts('src/config.js');
const RUNTIME_CONFIG = globalThis.PTA2.config;
const CHANNEL = 'paratranz-autofill-2';
const TAB_SESSION_PREFIX = 'pta2-tab-session:';

function tabSessionKey(sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  return Number.isInteger(tabId) ? TAB_SESSION_PREFIX + tabId : null;
}

function baseFor(target) {
  if (target === 'vscode') return RUNTIME_CONFIG.vscode;
  if (target === 'dsh') return RUNTIME_CONFIG.dsh;
  return null;
}

async function performRequest(message) {
  const target = baseFor(message.target);
  if (!target) return { ok: false, error: 'invalid_target' };
  if (message.method !== 'GET' && message.method !== 'POST') return { ok: false, error: 'invalid_method' };
  if (typeof message.path !== 'string' || !message.path.startsWith('/') || message.path.includes('://')) {
    return { ok: false, error: 'invalid_path' };
  }
  const timeoutMs = Math.max(1000, Math.min(Number(message.timeoutMs) || 15000, 600000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = {
      method: message.method,
      headers: { 'X-PTA-Token': target.token },
      cache: 'no-store',
      signal: controller.signal
    };
    if (message.method === 'POST') {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(message.body || {});
    }
    const response = await fetch(target.base + message.path, init);
    let data;
    try {
      data = await response.json();
    } catch {
      return { ok: false, error: 'bad_response', httpStatus: response.status };
    }
    return { ...data, httpStatus: response.status };
  } catch (error) {
    return {
      ok: false,
      error: error && error.name === 'AbortError' ? 'timeout' : 'unreachable',
      detail: String(error && error.message || error)
    };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.channel !== CHANNEL || sender.id !== chrome.runtime.id) return false;
  if (message.type === 'request') {
    performRequest(message).then(sendResponse).catch(error => {
      sendResponse({ ok: false, error: 'bridge_unreachable', detail: String(error && error.message || error) });
    });
    return true;
  }
  if (message.type === 'open-settings') {
    const url = typeof message.url === 'string' ? message.url : '';
    if (!url.startsWith(RUNTIME_CONFIG.dsh.base + '/settings#token=')) {
      sendResponse({ ok: false, error: 'invalid_settings_url' });
      return false;
    }
    chrome.tabs.create({ url }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: 'open_tab_failed', detail: chrome.runtime.lastError.message });
      } else {
        sendResponse({ ok: true });
      }
    });
    return true;
  }
  if (message.type === 'session-get') {
    const defaults = message.defaults || {};
    const key = tabSessionKey(sender);
    if (!key) {
      sendResponse({ ...defaults });
      return false;
    }
    chrome.storage.session.get(key, result => {
      sendResponse({ ...defaults, ...(result && result[key] || {}) });
    });
    return true;
  }
  if (message.type === 'session-set') {
    const key = tabSessionKey(sender);
    if (!key) {
      sendResponse({ ok: false, error: 'tab_context_missing' });
      return false;
    }
    chrome.storage.session.set({ [key]: message.values || {} }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ ok: true });
      }
    });
    return true;
  }
  return false;
});

async function stopHunyuanAfterLastSmallTab() {
  try {
    await fetch(RUNTIME_CONFIG.dsh.base + '/v1/hunyuan/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PTA-Token': RUNTIME_CONFIG.dsh.token },
      body: '{}'
    });
  } catch { /* best-effort cleanup when the gateway is unavailable */ }
}

// One tab's mode/confirmation never becomes another tab's session. Closing a
// small-mode tab stops Hunyuan only when no other live tab still uses it.
chrome.tabs.onRemoved.addListener(tabId => {
  const key = TAB_SESSION_PREFIX + tabId;
  chrome.storage.session.get(key, record => {
    const removed = record && record[key];
    chrome.storage.session.remove(key, () => {
      void chrome.runtime.lastError;
      if (!removed || removed.mode !== 'small') return;
      chrome.storage.session.get(null, all => {
        const anotherSmallTab = Object.entries(all || {}).some(([name, value]) =>
          name.startsWith(TAB_SESSION_PREFIX) && value && value.mode === 'small');
        if (!anotherSmallTab) void stopHunyuanAfterLastSmallTab();
      });
    });
  });
});
