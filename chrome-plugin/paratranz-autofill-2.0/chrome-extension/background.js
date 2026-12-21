'use strict';

importScripts('src/config.js');
const RUNTIME_CONFIG = globalThis.PTA2.config;
const CHANNEL = 'paratranz-autofill-2';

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
    chrome.storage.session.get(message.defaults || {}, result => sendResponse(result));
    return true;
  }
  if (message.type === 'session-set') {
    chrome.storage.session.set(message.values || {}, () => {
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
