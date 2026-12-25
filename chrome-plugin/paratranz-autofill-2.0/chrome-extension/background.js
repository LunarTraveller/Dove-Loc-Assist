'use strict';

importScripts('src/config.js');
try {
  importScripts('src/config.local.js');
} catch {
  // Optional gitignored file written by pta-cli setup.
}

const RUNTIME_CONFIG = globalThis.PTA2.config;
const FILE_LOCAL_CONFIG = globalThis.PTA2_LOCAL_CONFIG || null;
const CHANNEL = 'paratranz-autofill-2';
const TAB_SESSION_PREFIX = 'pta2-tab-session:';
const LOCAL_CONFIG_KEY = 'ptaLocalConfig';
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function tabSessionKey(sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  return Number.isInteger(tabId) ? TAB_SESSION_PREFIX + tabId : null;
}

function normalizeBase(raw, fieldName) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`${fieldName} 不是有效的 URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldName} 仅支持 http/https 本机地址`);
  }
  if (!ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`${fieldName} 仅允许本机回环地址（127.0.0.1 / localhost / ::1）`);
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error(`${fieldName} 不应包含路径`);
  }
  return parsed.origin;
}

function buildBaseFromHostPort(host, port, fallbackBase, fieldName) {
  if ((host === undefined || host === null || host === '') &&
      (port === undefined || port === null || port === '')) {
    return null;
  }
  let parsedFallback;
  try {
    parsedFallback = new URL(fallbackBase);
  } catch {
    parsedFallback = new URL('http://127.0.0.1');
  }
  const resolvedHost = typeof host === 'string' && host.trim() ? host.trim() : parsedFallback.hostname;
  const formattedHost = resolvedHost.includes(':') && !resolvedHost.startsWith('[')
    ? `[${resolvedHost}]`
    : resolvedHost;
  const resolvedPort = port !== undefined && port !== null && port !== '' ? Number(port) : Number(parsedFallback.port);
  if (!Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535) {
    throw new Error(`${fieldName} 端口无效`);
  }
  return normalizeBase(`${parsedFallback.protocol}//${formattedHost}:${resolvedPort}`, fieldName);
}

function normalizeToken(raw, fieldName) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error(`${fieldName} 必须是字符串`);
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Accepts either:
 *   1) Flat pairing shape: { vscodeToken, dshToken, vscodeBase?, dshBase? }
 *   2) local-config.json shape: { vscodeBridge: { token, host?, port? }, dshGateway: { token, host?, port? } }
 *   3) Nested client shape: { vscode: { token, base? }, dsh: { token, base? } }
 */
function normalizePairingPayload(input) {
  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) throw new Error('配对配置不能为空');
    try {
      obj = JSON.parse(trimmed);
    } catch {
      throw new Error('配对配置不是有效的 JSON');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('配对配置必须是 JSON 对象');
  }

  const vscodeBridge = obj.vscodeBridge && typeof obj.vscodeBridge === 'object' ? obj.vscodeBridge : null;
  const dshGateway = obj.dshGateway && typeof obj.dshGateway === 'object' ? obj.dshGateway : null;
  const vscodeNested = obj.vscode && typeof obj.vscode === 'object' ? obj.vscode : null;
  const dshNested = obj.dsh && typeof obj.dsh === 'object' ? obj.dsh : null;

  const vscodeBase =
    normalizeBase(obj.vscodeBase, 'vscodeBase') ||
    normalizeBase(vscodeNested && vscodeNested.base, 'vscode.base') ||
    (vscodeBridge ? buildBaseFromHostPort(vscodeBridge.host, vscodeBridge.port, RUNTIME_CONFIG.vscode.base, 'vscodeBridge') : null);
  const dshBase =
    normalizeBase(obj.dshBase, 'dshBase') ||
    normalizeBase(dshNested && dshNested.base, 'dsh.base') ||
    (dshGateway ? buildBaseFromHostPort(dshGateway.host, dshGateway.port, RUNTIME_CONFIG.dsh.base, 'dshGateway') : null);

  const vscodeToken =
    normalizeToken(obj.vscodeToken, 'vscodeToken') ||
    normalizeToken(vscodeNested && vscodeNested.token, 'vscode.token') ||
    normalizeToken(vscodeBridge && vscodeBridge.token, 'vscodeBridge.token');
  const dshToken =
    normalizeToken(obj.dshToken, 'dshToken') ||
    normalizeToken(dshNested && dshNested.token, 'dsh.token') ||
    normalizeToken(dshGateway && dshGateway.token, 'dshGateway.token');

  if (!vscodeToken && !dshToken && !vscodeBase && !dshBase) {
    throw new Error('未在配对配置中找到有效的令牌或本机地址');
  }

  const result = {};
  if (vscodeBase || vscodeToken) {
    result.vscode = {};
    if (vscodeBase) result.vscode.base = vscodeBase;
    if (vscodeToken) result.vscode.token = vscodeToken;
  }
  if (dshBase || dshToken) {
    result.dsh = {};
    if (dshBase) result.dsh.base = dshBase;
    if (dshToken) result.dsh.token = dshToken;
  }
  return result;
}

function safeNormalizeLayer(layer) {
  if (!layer || typeof layer !== 'object') return null;
  try {
    return normalizePairingPayload(layer);
  } catch {
    return null;
  }
}

function readStoredLocalConfig() {
  return new Promise(resolve => {
    if (!chrome.storage || !chrome.storage.local || typeof chrome.storage.local.get !== 'function') {
      resolve(null);
      return;
    }
    chrome.storage.local.get(LOCAL_CONFIG_KEY, result => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(result && result[LOCAL_CONFIG_KEY] || null);
    });
  });
}

function writeStoredLocalConfig(value) {
  return new Promise((resolve, reject) => {
    if (!chrome.storage || !chrome.storage.local || typeof chrome.storage.local.set !== 'function') {
      reject(new Error('storage_unavailable'));
      return;
    }
    chrome.storage.local.set({ [LOCAL_CONFIG_KEY]: value }, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function clearStoredLocalConfig() {
  return new Promise((resolve, reject) => {
    if (!chrome.storage || !chrome.storage.local || typeof chrome.storage.local.remove !== 'function') {
      reject(new Error('storage_unavailable'));
      return;
    }
    chrome.storage.local.remove(LOCAL_CONFIG_KEY, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function resolveTarget(name, storageLayer, fileLayer) {
  const baseDefault = RUNTIME_CONFIG[name];
  const fileTarget = fileLayer && fileLayer[name] || {};
  const storageTarget = storageLayer && storageLayer[name] || {};

  const base = storageTarget.base || fileTarget.base || baseDefault.base;
  let token = '';
  let source = 'none';
  if (storageTarget.token) {
    token = storageTarget.token;
    source = 'storage';
  } else if (fileTarget.token) {
    token = fileTarget.token;
    source = 'file';
  } else if (baseDefault.token) {
    token = baseDefault.token;
    source = 'default';
  }
  return { base, token, source };
}

async function resolveRuntimeConfig() {
  const storedRaw = await readStoredLocalConfig();
  const storageLayer = safeNormalizeLayer(storedRaw);
  const fileLayer = safeNormalizeLayer(globalThis.PTA2_LOCAL_CONFIG || FILE_LOCAL_CONFIG);
  return {
    version: RUNTIME_CONFIG.version,
    protocolVersion: RUNTIME_CONFIG.protocolVersion,
    minProtocolVersion: RUNTIME_CONFIG.minProtocolVersion,
    vscode: resolveTarget('vscode', storageLayer, fileLayer),
    dsh: resolveTarget('dsh', storageLayer, fileLayer),
    hasStorageOverride: Boolean(storageLayer)
  };
}

function maskToken(token) {
  if (!token) return '';
  if (token.length <= 8) return '••••';
  return token.slice(0, 4) + '…' + token.slice(-4);
}

function toPublicConfigStatus(resolved) {
  return {
    ok: true,
    version: resolved.version,
    protocolVersion: resolved.protocolVersion,
    hasStorageOverride: resolved.hasStorageOverride,
    vscode: {
      base: resolved.vscode.base,
      configured: Boolean(resolved.vscode.token),
      source: resolved.vscode.source,
      tokenPreview: maskToken(resolved.vscode.token)
    },
    dsh: {
      base: resolved.dsh.base,
      configured: Boolean(resolved.dsh.token),
      source: resolved.dsh.source,
      tokenPreview: maskToken(resolved.dsh.token)
    }
  };
}

function protocolHeaders(resolved, token) {
  return {
    'X-PTA-Token': token,
    'X-PTA-Protocol': String(resolved.protocolVersion),
    'X-PTA-Client-Version': String(resolved.version)
  };
}

async function performRequest(message) {
  const resolved = await resolveRuntimeConfig();
  const target = message.target === 'vscode' ? resolved.vscode : (message.target === 'dsh' ? resolved.dsh : null);
  if (!target) return { ok: false, error: 'invalid_target' };
  if (message.method !== 'GET' && message.method !== 'POST') return { ok: false, error: 'invalid_method' };
  if (typeof message.path !== 'string' || !message.path.startsWith('/') || message.path.includes('://')) {
    return { ok: false, error: 'invalid_path' };
  }
  if (!target.token) {
    return {
      ok: false,
      error: 'token_not_configured',
      message: '本机配对令牌尚未配置，请运行 pta-cli setup 或在面板“连接配对”中粘贴配对配置。'
    };
  }
  const timeoutMs = Math.max(1000, Math.min(Number(message.timeoutMs) || 15000, 600000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = {
      method: message.method,
      headers: protocolHeaders(resolved, target.token),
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
  if (message.type === 'get-local-config') {
    resolveRuntimeConfig().then(resolved => sendResponse(toPublicConfigStatus(resolved))).catch(error => {
      sendResponse({ ok: false, error: 'config_read_failed', message: String(error && error.message || error) });
    });
    return true;
  }
  if (message.type === 'set-local-config') {
    (async () => {
      let normalized;
      try {
        normalized = normalizePairingPayload(message.payload);
      } catch (error) {
        return { ok: false, error: 'invalid_pairing_config', message: String(error && error.message || error) };
      }
      await writeStoredLocalConfig(normalized);
      const resolved = await resolveRuntimeConfig();
      return toPublicConfigStatus(resolved);
    })().then(sendResponse).catch(error => {
      sendResponse({ ok: false, error: 'config_write_failed', message: String(error && error.message || error) });
    });
    return true;
  }
  if (message.type === 'clear-local-config') {
    (async () => {
      await clearStoredLocalConfig();
      const resolved = await resolveRuntimeConfig();
      return toPublicConfigStatus(resolved);
    })().then(sendResponse).catch(error => {
      sendResponse({ ok: false, error: 'config_clear_failed', message: String(error && error.message || error) });
    });
    return true;
  }
  if (message.type === 'open-settings') {
    const url = typeof message.url === 'string' ? message.url : '';
    resolveRuntimeConfig().then(resolved => {
      if (!url.startsWith(resolved.dsh.base + '/settings#token=')) {
        sendResponse({ ok: false, error: 'invalid_settings_url' });
        return;
      }
      chrome.tabs.create({ url }, () => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: 'open_tab_failed', detail: chrome.runtime.lastError.message });
        } else {
          sendResponse({ ok: true });
        }
      });
    }).catch(error => {
      sendResponse({ ok: false, error: 'open_tab_failed', detail: String(error && error.message || error) });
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
    const resolved = await resolveRuntimeConfig();
    if (!resolved.dsh.token) return;
    await fetch(resolved.dsh.base + '/v1/hunyuan/stop', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...protocolHeaders(resolved, resolved.dsh.token)
      },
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
