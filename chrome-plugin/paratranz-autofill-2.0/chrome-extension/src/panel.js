(function attachPanel(root) {
  'use strict';

  function createPanel(callbacks = {}) {
    const documentLike = root.document;
    if (!documentLike || !documentLike.documentElement) return null;
    const host = documentLike.createElement('div');
    host.id = 'paratranz-autofill-2-host';
    host.setAttribute('data-paratranz-autofill-2', 'host');
    documentLike.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const style = documentLike.createElement('style');
    style.textContent = `
      :host { all: initial; }
      [hidden] { display: none !important; }
      .panel {
        box-sizing: border-box; width: 330px; max-width: calc(100vw - 24px);
        padding: 10px 12px 9px; border: 1px solid rgba(125, 145, 180, .32);
        border-radius: 11px; background: #191c22; color: #e6e9ef;
        box-shadow: 0 8px 28px rgba(0, 0, 0, .38);
        font: 12px/1.45 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
        user-select: none; text-rendering: optimizeLegibility;
      }
      .row { display: flex; align-items: center; gap: 7px; }
      .brand-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: #64748b;
        transition: background .18s, box-shadow .18s; }
      .panel[data-state="success"] .brand-dot { background: #39c37d; box-shadow: 0 0 7px rgba(57,195,125,.55); }
      .panel[data-state="checking"] .brand-dot { background: #e2b93b; animation: pulse 1s ease-in-out infinite; }
      .panel[data-state="error"] .brand-dot { background: #e56767; }
      .panel[data-state="missing"] .brand-dot,
      .panel[data-state="warning"] .brand-dot { background: #e2a93b; }
      .panel[data-state="already"] .brand-dot { background: #58a6ff; }
      .title { flex: 1; font-weight: 650; letter-spacing: .1px; white-space: nowrap; }
      .version { color: #6f7f96; font-size: 10.5px; }
      .switch { all: unset; display: flex; align-items: center; gap: 6px; cursor: pointer;
        border-radius: 999px; padding: 2px 1px 2px 3px; }
      .switch:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid #58a6ff; outline-offset: 2px; }
      .track { width: 32px; height: 17px; border-radius: 999px; background: #475569; position: relative; transition: background .18s; }
      .thumb { position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%;
        background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.4); transition: transform .18s; }
      .switch[aria-checked="true"] .track { background: #2f8fef; }
      .switch[aria-checked="true"] .thumb { transform: translateX(15px); }
      .switch-label { min-width: 1em; color: #94a3b8; font-weight: 650; }
      .switch[aria-checked="true"] .switch-label { color: #6cb6ff; }
      .switch[disabled] { cursor: wait; opacity: .65; }
      .chooser { margin-top: 9px; padding-top: 8px; border-top: 1px solid rgba(125,145,180,.2); }
      .chooser-title { margin-bottom: 7px; color: #c5cfdf; font-weight: 600; }
      .mode-buttons { display: grid; gap: 6px; }
      .mode-button { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%;
        padding: 7px 9px; border: 1px solid #3c4b63; border-radius: 8px; background: #222832;
        color: #e6e9ef; font: inherit; text-align: left; cursor: pointer; }
      .mode-button:hover:not([disabled]) { border-color: #58a6ff; background: #26354c; }
      .mode-button[disabled] { cursor: not-allowed; opacity: .5; }
      .mode-name { font-weight: 650; }
      .mode-desc { color: #93a1b5; font-size: 11px; }
      .active-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 7px; }
      .active-mode { color: #b8c6da; font-size: 11.5px; }
      .link-button { all: unset; color: #6cb6ff; cursor: pointer; font-size: 11.5px; }
      .link-button:hover { text-decoration: underline; }
      .options { margin-top: 7px; display: grid; gap: 4px; }
      .option { display: flex; align-items: flex-start; gap: 6px; color: #bcc7d8; font-size: 11.5px; cursor: pointer; }
      .option input { margin: 2px 0 0; accent-color: #2f8fef; }
      .warning { margin-top: 8px; padding: 7px 8px; border: 1px solid rgba(226,185,59,.44); border-radius: 8px;
        background: #302a19; color: #f0d98d; overflow-wrap: anywhere; }
      .warning-text { display: block; white-space: pre-wrap; }
      .warning-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
      .action-button { padding: 3px 8px; border: 1px solid rgba(240,217,141,.45); border-radius: 6px;
        background: #453a1e; color: #f7e6a9; font: inherit; cursor: pointer; }
      .action-button:hover { background: #554923; }
      .status-line { display: flex; align-items: flex-start; gap: 7px; margin-top: 7px; }
      .status-dot { width: 6px; height: 6px; flex: none; margin-top: 5px; border-radius: 50%; background: #64748b; }
      .status { color: #9da9ba; font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; white-space: pre-wrap; }
      .panel[data-state="success"] .status { color: #a7e3c3; }
      .panel[data-state="checking"] .status { color: #e7d393; }
      .panel[data-state="error"] .status { color: #f2aaaa; }
      .panel[data-state="missing"] .status,
      .panel[data-state="warning"] .status { color: #edcf91; }
      .panel[data-state="already"] .status { color: #9bc6f4; }
      @keyframes pulse { 50% { opacity: .35; } }
    `;

    function element(tag, className, text) {
      const node = documentLike.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    const panel = element('section', 'panel');
    panel.dataset.state = 'off';
    panel.setAttribute('aria-label', 'ParaTranz-autofill-2.0');
    const row = element('div', 'row');
    const brandDot = element('span', 'brand-dot');
    const title = element('span', 'title', 'ParaTranz 自动填入');
    const version = element('span', 'version', '2.0');
    const toggle = element('button', 'switch');
    toggle.type = 'button';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', 'false');
    toggle.setAttribute('aria-label', '自动填入开关');
    toggle.title = '手动开启或关闭自动填入';
    const track = element('span', 'track');
    track.appendChild(element('span', 'thumb'));
    const switchLabel = element('span', 'switch-label', '关');
    toggle.append(track, switchLabel);
    row.append(brandDot, title, version, toggle);

    const chooser = element('div', 'chooser');
    chooser.appendChild(element('div', 'chooser-title', '选择翻译模式'));
    const modeButtons = element('div', 'mode-buttons');
    const choices = [
      ['api', 'API 模式', '有道初译 → 默认由 DSH 校对 → 填入'],
      ['document', '文档模式', '从指定目录打开本地译文并填入'],
      ['small', '小模型模式', '待部署混元（MT3）的设备启用']
    ];
    for (const [mode, name, description] of choices) {
      const button = element('button', 'mode-button');
      button.type = 'button';
      button.dataset.mode = mode;
      button.append(element('span', 'mode-name', name), element('span', 'mode-desc', description));
      if (mode === 'small') {
        button.disabled = true;
        button.title = '本机尚未部署混元（MT3）小模型，待另一台设备完成接入后启用。';
      } else {
        button.addEventListener('click', () => callbacks.onChooseMode?.(mode));
      }
      modeButtons.appendChild(button);
    }
    chooser.appendChild(modeButtons);

    const activeRow = element('div', 'active-row');
    activeRow.hidden = true;
    const activeMode = element('span', 'active-mode', '');
    const switchMode = element('button', 'link-button', '切换模式');
    switchMode.type = 'button';
    switchMode.addEventListener('click', () => callbacks.onSwitchMode?.());
    activeRow.append(activeMode, switchMode);

    const options = element('div', 'options');
    options.hidden = true;
    const skipOption = element('label', 'option');
    const skipCheckbox = element('input');
    skipCheckbox.type = 'checkbox';
    skipCheckbox.name = 'skipProofread';
    skipCheckbox.addEventListener('change', () => callbacks.onSkipProofread?.(skipCheckbox.checked));
    skipOption.append(skipCheckbox, element('span', '', '跳过校对，只填有道初稿（未校对）'));
    const autoOption = element('label', 'option');
    const autoCheckbox = element('input');
    autoCheckbox.type = 'checkbox';
    autoCheckbox.name = 'autoSave';
    autoCheckbox.addEventListener('change', () => callbacks.onAutoSave?.(autoCheckbox.checked));
    autoOption.append(autoCheckbox, element('span', '', '自动保存 ParaTranz 词条'));
    autoOption.title = '默认关闭。只在经校对且无待确认警告时，点击一次 ParaTranz 的保存按钮并核对页面提示。';
    options.append(skipOption, autoOption);

    const warning = element('div', 'warning');
    warning.setAttribute('role', 'alert');
    warning.hidden = true;
    const warningText = element('span', 'warning-text', '');
    const warningActions = element('div', 'warning-actions');
    warning.append(warningText, warningActions);

    const statusLine = element('div', 'status-line');
    statusLine.append(element('span', 'status-dot'));
    const statusText = element('span', 'status', '已关闭');
    statusText.setAttribute('role', 'status');
    statusText.setAttribute('aria-live', 'polite');
    statusLine.appendChild(statusText);
    panel.append(row, chooser, activeRow, options, warning, statusLine);
    shadow.append(style, panel);
    host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: block;';

    let state = { enabled: false, mode: null, autoSave: false, skipProofread: false };
    toggle.addEventListener('click', () => callbacks.onToggle?.(!state.enabled));

    function setSession(next) {
      state = { ...state, ...next };
      toggle.setAttribute('aria-checked', state.enabled ? 'true' : 'false');
      switchLabel.textContent = state.enabled ? '开' : '关';
      const hasMode = Boolean(state.mode);
      chooser.hidden = hasMode;
      activeRow.hidden = !hasMode;
      options.hidden = !hasMode;
      activeMode.textContent = hasMode ? `当前模式：${{ api: 'API 模式', document: '文档模式', small: '小模型模式' }[state.mode] || state.mode}` : '';
      skipOption.hidden = state.mode !== 'api';
      autoCheckbox.checked = Boolean(state.autoSave);
      skipCheckbox.checked = Boolean(state.skipProofread);
    }

    function setStatus(nextState, text, tooltip = text) {
      panel.dataset.state = nextState;
      statusText.textContent = text;
      statusText.title = tooltip || text;
    }

    function setWarning(next) {
      warningActions.replaceChildren();
      if (!next) {
        warning.hidden = true;
        warningText.textContent = '';
        warningText.title = '';
        return;
      }
      warning.hidden = false;
      warningText.textContent = next.text;
      warningText.title = next.details || next.text;
      for (const action of next.actions || []) {
        const button = element('button', 'action-button', action.label);
        button.type = 'button';
        button.title = action.title || action.label;
        button.addEventListener('click', () => callbacks.onAction?.(action.kind));
        warningActions.appendChild(button);
      }
    }

    return { host, panel, setSession, setStatus, setWarning };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createPanel };
  if (root) {
    root.PTA2 = root.PTA2 || {};
    root.PTA2.panel = { createPanel };
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
