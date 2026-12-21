'use strict';

(() => {
  const STORAGE_KEY = 'paratranzAutofillEnabled';
  const CHANNEL = 'paratranz-autofill';
  const POLL_MS = 300;
  const RETRY_MS = 1800;
  const ROOT_SELECTOR = '.string-editor';
  const TEXTAREA_SELECTOR = 'textarea.translation.form-control, textarea.translation';
  const KEY_SELECTOR = '.context-tab td.notranslate.text-monospace, .context-tab .text-monospace';

  let enabled = false;
  let loaded = false;
  let enabledGeneration = 0;
  let nextRequestId = 0;
  let inFlight = null;
  let lastSeenKey = null;
  let handledKey = null;
  let handledValue = null;
  let lastFailure = null;
  let widget = null;

  function createWidget() {
    if (widget || !document.documentElement) return;

    const host = document.createElement('div');
    host.id = 'paratranz-autofill-host';
    host.setAttribute('data-paratranz-autofill', 'host');
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .panel {
        box-sizing: border-box;
        width: 306px;
        max-width: calc(100vw - 24px);
        padding: 9px 11px 8px;
        border: 1px solid rgba(125, 145, 180, .32);
        border-radius: 10px;
        background: #191c22;
        color: #e6e9ef;
        box-shadow: 0 8px 28px rgba(0, 0, 0, .38);
        font: 12px/1.4 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
        user-select: none;
        text-rendering: optimizeLegibility;
      }
      .row { display: flex; align-items: center; gap: 7px; }
      .brand-dot {
        width: 7px; height: 7px; flex: none; border-radius: 50%;
        background: #64748b; transition: background .18s, box-shadow .18s;
      }
      .panel[data-state="success"] .brand-dot { background: #39c37d; box-shadow: 0 0 7px rgba(57,195,125,.55); }
      .panel[data-state="checking"] .brand-dot { background: #e2b93b; animation: pulse 1s ease-in-out infinite; }
      .panel[data-state="error"] .brand-dot { background: #e56767; }
      .panel[data-state="missing"] .brand-dot { background: #e2a93b; }
      .title { flex: 1; font-weight: 650; letter-spacing: .1px; white-space: nowrap; }
      .switch {
        all: unset; display: flex; align-items: center; gap: 6px;
        cursor: pointer; border-radius: 999px; padding: 2px 1px 2px 3px;
      }
      .switch:focus-visible { outline: 2px solid #58a6ff; outline-offset: 3px; }
      .track {
        width: 32px; height: 17px; border-radius: 999px; background: #475569;
        position: relative; transition: background .18s;
      }
      .thumb {
        position: absolute; top: 2px; left: 2px; width: 13px; height: 13px;
        border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.4);
        transition: transform .18s;
      }
      .switch[aria-checked="true"] .track { background: #2f8fef; }
      .switch[aria-checked="true"] .thumb { transform: translateX(15px); }
      .switch-label { min-width: 1em; color: #94a3b8; font-weight: 650; }
      .switch[aria-checked="true"] .switch-label { color: #6cb6ff; }
      .switch[disabled] { cursor: wait; opacity: .65; }
      .status-line { display: flex; align-items: flex-start; gap: 7px; margin-top: 6px; }
      .status-dot { width: 6px; height: 6px; flex: none; margin-top: 5px; border-radius: 50%; background: #64748b; }
      .status { color: #9da9ba; font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; }
      .panel[data-state="success"] .status { color: #a7e3c3; }
      .panel[data-state="checking"] .status { color: #e7d393; }
      .panel[data-state="error"] .status { color: #f2aaaa; }
      .panel[data-state="missing"] .status { color: #edcf91; }
      @keyframes pulse { 50% { opacity: .35; } }
    `;

    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.dataset.state = 'off';
    panel.setAttribute('aria-label', 'ParaTranz 本地译文自动填入');

    const row = document.createElement('div');
    row.className = 'row';
    const brandDot = document.createElement('span');
    brandDot.className = 'brand-dot';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = 'ParaTranz 自动填入';
    const toggle = document.createElement('button');
    toggle.className = 'switch';
    toggle.type = 'button';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', 'false');
    toggle.setAttribute('aria-label', '自动填入开关');
    toggle.title = '手动开启或关闭自动填入';
    const track = document.createElement('span');
    track.className = 'track';
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    track.appendChild(thumb);
    const switchLabel = document.createElement('span');
    switchLabel.className = 'switch-label';
    switchLabel.textContent = '关';
    toggle.append(track, switchLabel);
    row.append(brandDot, title, toggle);

    const statusLine = document.createElement('div');
    statusLine.className = 'status-line';
    const statusDot = document.createElement('span');
    statusDot.className = 'status-dot';
    const statusText = document.createElement('span');
    statusText.className = 'status';
    statusText.setAttribute('role', 'status');
    statusText.setAttribute('aria-live', 'polite');
    statusLine.append(statusDot, statusText);
    panel.append(row, statusLine);
    shadow.append(style, panel);

    widget = { host, panel, toggle, switchLabel, statusText };
    widget.host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: block;';
    toggle.addEventListener('click', () => {
      const next = !enabled;
      applyEnabled(next);
      widget.toggle.disabled = true;
      chrome.storage.local.set({ [STORAGE_KEY]: next }, () => {
        if (chrome.runtime.lastError) {
          applyEnabled(!next);
          setStatus('error', `保存开关状态失败：${chrome.runtime.lastError.message}`);
        }
        if (widget) widget.toggle.disabled = false;
      });
    });
    setStatus(enabled ? 'checking' : 'off', enabled ? '已开启，正在查找…' : '已关闭');
  }

  function setStatus(state, text, tooltip = text) {
    if (!widget) return;
    if (widget.panel.dataset.state === state && widget.statusText.textContent === text) return;
    widget.panel.dataset.state = state;
    widget.statusText.textContent = text;
    widget.statusText.title = tooltip;
  }

  function updateToggleVisual() {
    if (!widget) return;
    widget.toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
    widget.switchLabel.textContent = enabled ? '开' : '关';
  }

  function resetTracking() {
    inFlight = null;
    lastSeenKey = null;
    handledKey = null;
    handledValue = null;
    lastFailure = null;
  }

  function applyEnabled(next) {
    next = Boolean(next);
    if (next === enabled && loaded) {
      updateToggleVisual();
      return;
    }
    enabled = next;
    loaded = true;
    enabledGeneration += 1;
    resetTracking();
    updateToggleVisual();
    if (enabled) {
      setStatus('checking', '已开启，正在查找…');
      void tick();
    } else {
      setStatus('off', '已关闭');
    }
  }

  function readActiveEditor() {
    const root = document.querySelector(ROOT_SELECTOR);
    if (!root) return null;
    const textarea = root.querySelector(TEXTAREA_SELECTOR);
    const keyElement = root.querySelector(KEY_SELECTOR);
    if (!textarea || !keyElement) return null;
    const key = (keyElement.textContent || '').trim();
    if (!key) return null;
    return { key, textarea };
  }

  function applyTranslation(textarea, value) {
    if (!textarea.isConnected || textarea.disabled || textarea.readOnly) return 'unavailable';
    if ((textarea.value || '').trim().length > 0) return 'changed';

    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
    descriptor.set.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true, composed: true }));

    // Read back synchronously to make sure the DOM accepted the value.
    return textarea.value === value ? 'filled' : 'failed';
  }

  function describeFailure(result, key) {
    const error = result && result.error;
    const documentName = result && result.document && result.document.fileName;
    const dirtyNote = result && result.document && result.document.isDirty ? '（含未保存修改）' : '';
    switch (error) {
      case 'bridge_unreachable':
        return ['error', '未连接 VS Code 桥接', `无法访问本机只读桥接。请确认 VS Code 正在运行并已启用“ParaTranz 自动填入桥接”扩展。${result.detail ? `\n${result.detail}` : ''}`];
      case 'unauthorized':
        return ['error', '桥接鉴权失败，请重新安装配套组件'];
      case 'no_active_document':
        return ['error', 'VS Code 没有活动的文件编辑器'];
      case 'cannot_read_document':
        return ['error', '读取 VS Code 当前文件失败'];
      case 'key_not_found':
        return ['missing', `当前文件未找到此键${documentName ? ` · ${documentName}` : ''}`, `键 ${key} 不在 VS Code 当前编辑的文件中。${documentName ? `\n文件：${documentName}${dirtyNote}` : ''}`];
      case 'invalid_key':
        return ['error', '键名无效，未查询'];
      case 'bridge_bad_response':
        return ['error', 'VS Code 桥接返回了异常响应'];
      case 'invalid_request':
        return ['error', '内部请求无效'];
      default:
        return ['error', `查询失败：${error || '未知错误'}`];
    }
  }

  async function tick() {
    if (!loaded) return;
    if (!enabled) {
      setStatus('off', '已关闭');
      return;
    }

    const active = readActiveEditor();
    if (!active) {
      lastSeenKey = null;
      handledKey = null;
      lastFailure = null;
      setStatus('checking', '等待词条编辑器…');
      return;
    }

    const { key, textarea } = active;
    if (key !== lastSeenKey) {
      lastSeenKey = key;
      handledKey = null;
      lastFailure = null;
    }

    if (handledKey === key) {
      const currentValue = textarea.value || '';
      if (currentValue.trim().length === 0) {
        setStatus('checking', '已清空，不再自动回填；切换词条或重开开关可重试');
      } else if (handledValue !== null && currentValue !== handledValue) {
        setStatus('already', '已手动修改，不再自动覆盖');
      }
      return;
    }

    if (textarea.disabled || textarea.readOnly) {
      setStatus('checking', '当前词条不可编辑，已跳过');
      return;
    }

    if ((textarea.value || '').trim().length > 0) {
      handledKey = key;
      handledValue = textarea.value;
      setStatus('already', '译文框已有内容，未改动');
      return;
    }

    if (inFlight && inFlight.key === key) return;
    if (lastFailure && lastFailure.key === key && Date.now() - lastFailure.at < RETRY_MS) return;

    const requestId = ++nextRequestId;
    const generation = enabledGeneration;
    inFlight = { key, requestId };
    setStatus('checking', '正在查找本地译文…');

    let result;
    try {
      result = await chrome.runtime.sendMessage({ channel: CHANNEL, type: 'lookup', key });
    } catch (error) {
      result = { ok: false, error: 'bridge_unreachable', detail: String(error?.message || error) };
    }
    if (inFlight && inFlight.requestId === requestId) inFlight = null;

    // Ignore a response if the switch, active entry, or editable field changed
    // while it was in flight. Never overwrite text the user has entered.
    if (!enabled || generation !== enabledGeneration) return;
    const fresh = readActiveEditor();
    if (!fresh || fresh.key !== key) {
      // The newer entry's poll/request owns the status display. Do not let a
      // late response for the previous entry overwrite it.
      return;
    }
    if (fresh.textarea.disabled || fresh.textarea.readOnly) {
      setStatus('checking', '当前词条不可编辑，已跳过');
      return;
    }
    if ((fresh.textarea.value || '').trim().length > 0) {
      handledKey = key;
      handledValue = fresh.textarea.value;
      setStatus('already', '译文框已有内容，未改动');
      return;
    }

    if (!result || !result.ok) {
      const [state, text, tooltip] = describeFailure(result || {}, key);
      lastFailure = { key, at: Date.now() };
      setStatus(state, text, tooltip);
      return;
    }

    if (typeof result.value !== 'string') {
      lastFailure = { key, at: Date.now() };
      setStatus('error', '桥接返回的数据格式不正确');
      return;
    }
    if (result.value.length === 0) {
      lastFailure = { key, at: Date.now() };
      setStatus('missing', '本地文件中的引号内容为空，未填入');
      return;
    }

    const outcome = applyTranslation(fresh.textarea, result.value);
    if (outcome === 'filled') {
      handledKey = key;
      handledValue = result.value;
      const documentInfo = result.document || {};
      const fileName = documentInfo.fileName || '当前文件';
      const savedNote = documentInfo.isDirty ? '（未保存）' : '';
      const text = `已填入第 ${result.line} 行 · ${fileName}${savedNote}`;
      const tooltip = `已从 VS Code 当前编辑器缓冲区填入 ${key}，取自 ${fileName} 第 ${result.line} 行${savedNote ? '（包含尚未保存的修改）' : ''}。\n只填入了草稿，没有点击保存。请检查后手动保存。`;
      setStatus('success', text, tooltip);
    } else if (outcome === 'changed') {
      handledKey = key;
      handledValue = fresh.textarea.value;
      setStatus('already', '译文框已有内容，未改动');
    } else {
      lastFailure = { key, at: Date.now() };
      setStatus('error', '填入失败：译文框状态已变化');
    }
  }

  createWidget();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !Object.prototype.hasOwnProperty.call(changes, STORAGE_KEY)) return;
    applyEnabled(Boolean(changes[STORAGE_KEY].newValue));
  });

  chrome.storage.local.get({ [STORAGE_KEY]: false }, (items) => {
    if (loaded) return;
    if (chrome.runtime.lastError) {
      loaded = true;
      setStatus('error', `读取开关状态失败：${chrome.runtime.lastError.message}`);
      return;
    }
    const stored = Boolean(items[STORAGE_KEY]);
    enabled = stored;
    loaded = true;
    updateToggleVisual();
    setStatus(stored ? 'checking' : 'off', stored ? '已开启，正在查找…' : '已关闭');
    if (stored) void tick();
  });

  window.setInterval(() => { void tick(); }, POLL_MS);
})();
