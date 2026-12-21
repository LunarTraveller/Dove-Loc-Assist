'use strict';

// Runs as the extension's MV3 service worker. Keeping the loopback request here
// gives it the extension's host permission, independent of the page's CSP.
const BRIDGE_BASE = 'http://127.0.0.1:17653';
const BRIDGE_TOKEN = 'dfe6016e6214d70c533a2268d0afbd68d206da35728052be';
const TIMEOUT_MS = 3000;

async function lookupInVSCode(key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${BRIDGE_BASE}/lookup?key=${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: { 'X-Paratranz-Token': BRIDGE_TOKEN },
      cache: 'no-store',
      signal: controller.signal
    });
    let data;
    try {
      data = await response.json();
    } catch {
      return { ok: false, error: 'bridge_bad_response', httpStatus: response.status };
    }
    return { ...data, httpStatus: response.status };
  } catch (error) {
    return {
      ok: false,
      error: 'bridge_unreachable',
      detail: error && error.name === 'AbortError' ? 'timeout' : String(error?.message || error)
    };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.channel !== 'paratranz-autofill' || message.type !== 'lookup') {
    return false;
  }
  if (sender.id !== chrome.runtime.id || typeof message.key !== 'string' || !message.key) {
    sendResponse({ ok: false, error: 'invalid_request' });
    return false;
  }
  lookupInVSCode(message.key).then(sendResponse).catch((error) => {
    sendResponse({ ok: false, error: 'bridge_unreachable', detail: String(error?.message || error) });
  });
  return true;
});
