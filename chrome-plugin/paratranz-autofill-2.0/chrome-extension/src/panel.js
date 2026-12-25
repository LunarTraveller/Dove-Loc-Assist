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
      .proofread-settings { margin-top: 8px; padding-top: 8px; border-top: 1px solid rgba(125,145,180,.2); }
      .proofread-toggle { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 6px; width: 100%;
        padding: 5px 7px; border: 1px solid #3c4b63; border-radius: 8px; background: #1b2029; color: #dce4ef;
        font: inherit; cursor: pointer; }
      .proofread-toggle:hover { border-color: #58a6ff; background: #26354c; }
      .proofread-toggle:focus-visible { outline: 2px solid #58a6ff; outline-offset: 2px; }
      .proofread-toggle-label { flex: none; font-weight: 600; white-space: nowrap; }
      .proofread-summary { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        color: #93a1b5; font-size: 10.5px; text-align: right; }
      .proofread-chevron { flex: none; color: #6cb6ff; font-size: 10px; transition: transform .15s; }
      .proofread-toggle[aria-expanded="true"] .proofread-chevron { transform: rotate(90deg); }
      .proofread-panel { display: grid; gap: 6px; margin-top: 7px; padding: 8px; border: 1px solid #303b4d;
        border-radius: 8px; background: #13161c; }
      .proofread-field { display: grid; grid-template-columns: 64px minmax(0, 1fr); align-items: center; gap: 6px;
        color: #bcc7d8; font-size: 11.5px; }
      .proofread-select { box-sizing: border-box; width: 100%; padding: 4px 6px; border: 1px solid #40506a; border-radius: 6px;
        background: #202733; color: #e6e9ef; font-family: inherit; font-size: 11.5px; line-height: 1.4; }
      .proofread-select:focus { outline: 2px solid #58a6ff; outline-offset: 1px; }
      .proofread-select:disabled { opacity: .65; cursor: wait; }
      .proofread-help { color: #8795aa; font-size: 10.5px; line-height: 1.45; }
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
      .pairing-settings { margin-top: 8px; padding-top: 7px; border-top: 1px solid rgba(125,145,180,.2); }
      .pairing-panel { display: grid; gap: 6px; margin-top: 7px; padding: 8px; border: 1px solid #303b4d;
        border-radius: 8px; background: #13161c; }
      .pairing-versions { display: grid; gap: 3px; font-size: 11px; color: #b8c6da; }
      .pairing-kv { display: flex; justify-content: space-between; gap: 8px; }
      .pairing-k { color: #8795aa; flex: none; }
      .pairing-v { text-align: right; overflow-wrap: anywhere; }
      .pairing-v.ok { color: #a7e3c3; }
      .pairing-v.warn { color: #f0d98d; }
      .pairing-v.err { color: #f2aaaa; }
      .pairing-textarea { box-sizing: border-box; width: 100%; min-height: 62px; resize: vertical; padding: 5px 6px;
        border: 1px solid #40506a; border-radius: 6px; background: #202733; color: #e6e9ef;
        font: 11px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; user-select: text; }
      .pairing-textarea:focus { outline: 2px solid #58a6ff; outline-offset: 1px; }
      .pairing-actions { display: flex; flex-wrap: wrap; gap: 5px; }
      .pairing-btn { padding: 3px 8px; border: 1px solid #42516a; border-radius: 6px; background: #242b37;
        color: #dce4ef; font: inherit; font-size: 11px; cursor: pointer; }
      .pairing-btn:hover { background: #2d3a4d; border-color: #58a6ff; }
      .pairing-btn.primary { border-color: #2f8fef; background: #2f8fef; color: #fff; font-weight: 600; }
      .pairing-btn.primary:hover { background: #43a0f5; }
      .pairing-msg { font-size: 10.5px; line-height: 1.4; color: #9da9ba; overflow-wrap: anywhere; }
      .pairing-msg.error { color: #f2aaaa; }
      .status-line { display: flex; align-items: flex-start; gap: 7px; margin-top: 7px; }
      .status-dot { width: 6px; height: 6px; flex: none; margin-top: 5px; border-radius: 50%; background: #64748b; }
      .status { color: #9da9ba; font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; white-space: pre-wrap; }
      .panel[data-state="success"] .status { color: #a7e3c3; }
      .panel[data-state="checking"] .status { color: #e7d393; }
      .panel[data-state="error"] .status { color: #f2aaaa; }
      .panel[data-state="missing"] .status,
      .panel[data-state="warning"] .status { color: #edcf91; }
      .panel[data-state="already"] .status { color: #9bc6f4; }
      .directory-backdrop { position: fixed; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center;
        padding: 20px; background: rgba(6, 9, 14, .72); backdrop-filter: blur(2px); }
      .directory-dialog { box-sizing: border-box; width: min(590px, calc(100vw - 32px)); max-height: min(740px, calc(100vh - 32px));
        display: flex; flex-direction: column; gap: 9px; padding: 16px; border: 1px solid rgba(125, 145, 180, .42);
        border-radius: 14px; background: #191c22; color: #e6e9ef; box-shadow: 0 18px 55px rgba(0, 0, 0, .55);
        font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; text-align: left; }
      .directory-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .directory-title { margin: 0; font-size: 16px; font-weight: 650; }
      .directory-close { all: unset; padding: 2px 7px; border-radius: 6px; color: #9da9ba; font-size: 21px; line-height: 1.2; cursor: pointer; }
      .directory-close:hover { background: #2a3140; color: #e6e9ef; }
      .directory-help { color: #9da9ba; font-size: 12px; }
      .directory-path-row { display: flex; gap: 6px; }
      .directory-path-input { box-sizing: border-box; flex: 1; min-width: 0; padding: 6px 8px; border: 1px solid #40506a; border-radius: 7px;
        background: #11141a; color: #e6e9ef; font: 12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; user-select: text; }
      .directory-path-input:focus { outline: 2px solid #58a6ff; outline-offset: 1px; }
      .directory-button { padding: 5px 11px; border: 1px solid #42516a; border-radius: 7px; background: #242b37; color: #dce4ef;
        font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; }
      .directory-button:hover:not(:disabled) { background: #2d3a4d; border-color: #58a6ff; }
      .directory-button:disabled { opacity: .42; cursor: not-allowed; }
      .directory-button.primary { border-color: #2f8fef; background: #2f8fef; color: #fff; font-weight: 650; }
      .directory-button.primary:hover:not(:disabled) { background: #43a0f5; }
      .directory-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .directory-hint-label { margin-top: 1px; color: #8795aa; font-size: 11px; }
      .directory-quick { display: flex; flex-wrap: wrap; gap: 5px; }
      .directory-chip { max-width: 100%; overflow: hidden; text-overflow: ellipsis; padding: 3px 8px; border: 1px solid #3c4b63; border-radius: 999px;
        background: #202733; color: #b8c9df; font: inherit; font-size: 11.5px; cursor: pointer; }
      .directory-chip:hover { border-color: #58a6ff; color: #e6e9ef; }
      .directory-chip.drive { min-width: 38px; text-align: center; }
      .directory-list { flex: 1; min-height: 155px; max-height: 40vh; overflow: auto; padding: 4px; border: 1px solid #303b4d; border-radius: 8px; background: #13161c; }
      .directory-entry { display: flex; align-items: center; gap: 7px; box-sizing: border-box; width: 100%; padding: 6px 8px; border: 0; border-radius: 6px;
        background: transparent; color: #dbe4ef; font: inherit; text-align: left; cursor: pointer; }
      .directory-entry:hover, .directory-entry:focus-visible { background: #253348; outline: none; }
      .directory-entry::before { content: "▸"; flex: none; color: #6cb6ff; font-size: 11px; }
      .directory-empty { padding: 15px 10px; color: #8795aa; text-align: center; font-size: 12px; }
      .directory-status { min-height: 18px; color: #a8b5c8; font-size: 12px; overflow-wrap: anywhere; }
      .directory-status.error { color: #f2aaaa; }
      .directory-footer { display: flex; justify-content: flex-end; gap: 8px; padding-top: 2px; }
      .theme-toggle { all: unset; box-sizing: border-box; flex: none; padding: 1px 5px; border: 1px solid #3c4b63; border-radius: 6px;
        color: #94a3b8; font-size: 10.5px; line-height: 1.55; cursor: pointer; white-space: nowrap; }
      .theme-toggle:hover { color: #e6e9ef; border-color: #6cb6ff; background: #262d38; }
      .theme-toggle:focus-visible { outline: 2px solid #58a6ff; outline-offset: 2px; }

      /* 浅色：白底、浅蓝面板边界和蓝色主突出色，近似 ParaTranz 白天界面。 */
      :host([data-theme="light"]) .panel {
        border-color: #c8d8ea; background: #ffffff; color: #1f2937; box-shadow: 0 8px 26px rgba(31, 56, 88, .22);
      }
      :host([data-theme="light"]) .brand-dot { background: #8397ae; }
      :host([data-theme="light"]) .panel[data-state="success"] .brand-dot { background: #18935f; box-shadow: 0 0 6px rgba(24,147,95,.24); }
      :host([data-theme="light"]) .panel[data-state="checking"] .brand-dot { background: #bd8611; }
      :host([data-theme="light"]) .panel[data-state="error"] .brand-dot { background: #d34c4c; }
      :host([data-theme="light"]) .panel[data-state="missing"] .brand-dot,
      :host([data-theme="light"]) .panel[data-state="warning"] .brand-dot { background: #bd8611; }
      :host([data-theme="light"]) .panel[data-state="already"] .brand-dot { background: #1677ff; }
      :host([data-theme="light"]) .version { color: #6b7c93; }
      :host([data-theme="light"]) .switch:focus-visible,
      :host([data-theme="light"]) button:focus-visible,
      :host([data-theme="light"]) input:focus-visible { outline-color: #1677ff; }
      :host([data-theme="light"]) .track { background: #cbd5e1; }
      :host([data-theme="light"]) .thumb { box-shadow: 0 1px 2px rgba(30, 64, 108, .25); }
      :host([data-theme="light"]) .switch[aria-checked="true"] .track { background: #1677ff; }
      :host([data-theme="light"]) .switch-label { color: #64748b; }
      :host([data-theme="light"]) .switch[aria-checked="true"] .switch-label { color: #0b63ce; }
      :host([data-theme="light"]) .theme-toggle { color: #365c80; border-color: #c5d7e9; }
      :host([data-theme="light"]) .theme-toggle:hover { color: #0b5fc4; border-color: #1677ff; background: #eef6ff; }
      :host([data-theme="light"]) .chooser { border-top-color: #e1eaf4; }
      :host([data-theme="light"]) .chooser-title { color: #334155; }
      :host([data-theme="light"]) .mode-button { border-color: #cedbea; background: #f8fbff; color: #172b4d; }
      :host([data-theme="light"]) .mode-button:hover:not([disabled]) { border-color: #1677ff; background: #ecf5ff; }
      :host([data-theme="light"]) .mode-desc { color: #5b6d83; }
      :host([data-theme="light"]) .proofread-settings { border-top-color: #e1eaf4; }
      :host([data-theme="light"]) .proofread-toggle { border-color: #cedbea; background: #f8fbff; color: #172b4d; }
      :host([data-theme="light"]) .proofread-toggle:hover { border-color: #1677ff; background: #ecf5ff; }
      :host([data-theme="light"]) .proofread-summary { color: #5b6d83; }
      :host([data-theme="light"]) .proofread-chevron { color: #1677ff; }
      :host([data-theme="light"]) .proofread-panel { border-color: #d7e2ef; background: #f8fbff; }
      :host([data-theme="light"]) .proofread-field { color: #334155; }
      :host([data-theme="light"]) .proofread-select { border-color: #cbd5e1; background: #ffffff; color: #0f172a; }
      :host([data-theme="light"]) .proofread-help { color: #64748b; }
      :host([data-theme="light"]) .active-mode { color: #44546a; }
      :host([data-theme="light"]) .link-button { color: #0b63ce; }
      :host([data-theme="light"]) .option { color: #334155; }
      :host([data-theme="light"]) .option input { accent-color: #1677ff; }
      :host([data-theme="light"]) .warning { border-color: #e6c56e; background: #fff8e1; color: #7a5200; }
      :host([data-theme="light"]) .action-button { border-color: #d8b24e; background: #ffedb8; color: #6f4a00; }
      :host([data-theme="light"]) .action-button:hover { background: #ffe39a; }
      :host([data-theme="light"]) .pairing-settings { border-top-color: #e1eaf4; }
      :host([data-theme="light"]) .pairing-panel { border-color: #d7e2ef; background: #f8fbff; }
      :host([data-theme="light"]) .pairing-versions { color: #334155; }
      :host([data-theme="light"]) .pairing-k { color: #64748b; }
      :host([data-theme="light"]) .pairing-v.ok { color: #166534; }
      :host([data-theme="light"]) .pairing-v.warn { color: #a16207; }
      :host([data-theme="light"]) .pairing-v.err { color: #b91c1c; }
      :host([data-theme="light"]) .pairing-textarea { border-color: #cbd5e1; background: #ffffff; color: #0f172a; }
      :host([data-theme="light"]) .pairing-btn { border-color: #cbd5e1; background: #f8fbff; color: #334155; }
      :host([data-theme="light"]) .pairing-btn:hover { background: #eaf3ff; border-color: #1677ff; }
      :host([data-theme="light"]) .pairing-btn.primary { border-color: #1677ff; background: #1677ff; color: #ffffff; }
      :host([data-theme="light"]) .pairing-msg { color: #475569; }
      :host([data-theme="light"]) .pairing-msg.error { color: #b91c1c; }
      :host([data-theme="light"]) .status { color: #66758b; }
      :host([data-theme="light"]) .panel[data-state="success"] .status { color: #166534; }
      :host([data-theme="light"]) .panel[data-state="checking"] .status { color: #a16207; }
      :host([data-theme="light"]) .panel[data-state="error"] .status { color: #b91c1c; }
      :host([data-theme="light"]) .panel[data-state="missing"] .status,
      :host([data-theme="light"]) .panel[data-state="warning"] .status { color: #a16207; }
      :host([data-theme="light"]) .panel[data-state="already"] .status { color: #0b63ce; }
      :host([data-theme="light"]) .directory-backdrop { background: rgba(15, 23, 42, .38); }
      :host([data-theme="light"]) .directory-dialog {
        border-color: #cbd5e1; background: #ffffff; color: #1f2937; box-shadow: 0 18px 55px rgba(31, 56, 88, .28);
      }
      :host([data-theme="light"]) .directory-close { color: #64748b; }
      :host([data-theme="light"]) .directory-close:hover { background: #eff6ff; color: #111827; }
      :host([data-theme="light"]) .directory-help { color: #64748b; }
      :host([data-theme="light"]) .directory-path-input { border-color: #cbd5e1; background: #f8fbff; color: #0f172a; }
      :host([data-theme="light"]) .directory-path-input:focus { outline-color: #1677ff; }
      :host([data-theme="light"]) .directory-button { border-color: #cbd5e1; background: #f8fbff; color: #334155; }
      :host([data-theme="light"]) .directory-button:hover:not(:disabled) { background: #eaf3ff; border-color: #1677ff; }
      :host([data-theme="light"]) .directory-button.primary { border-color: #1677ff; background: #1677ff; color: #ffffff; }
      :host([data-theme="light"]) .directory-button.primary:hover:not(:disabled) { border-color: #0e64d2; background: #0e64d2; }
      :host([data-theme="light"]) .directory-hint-label { color: #6b7c93; }
      :host([data-theme="light"]) .directory-chip { border-color: #cbd5e1; background: #f2f8ff; color: #23486d; }
      :host([data-theme="light"]) .directory-chip:hover { border-color: #1677ff; color: #0b4a8f; }
      :host([data-theme="light"]) .directory-list { border-color: #d7e2ef; background: #f8fbff; }
      :host([data-theme="light"]) .directory-entry { color: #1f2937; }
      :host([data-theme="light"]) .directory-entry:hover,
      :host([data-theme="light"]) .directory-entry:focus-visible { background: #eaf3ff; }
      :host([data-theme="light"]) .directory-entry::before { color: #1677ff; }
      :host([data-theme="light"]) .directory-empty { color: #6b7c93; }
      :host([data-theme="light"]) .directory-status { color: #475569; }
      :host([data-theme="light"]) .directory-status.error { color: #b91c1c; }
      .confirm-backdrop { position: fixed; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center;
        padding: 16px; background: rgba(6, 9, 14, .72); backdrop-filter: blur(2px); }
      .confirm-dialog { box-sizing: border-box; width: min(420px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow-y: auto;
        overscroll-behavior: contain; display: flex; flex-direction: column; gap: 10px; padding: 16px;
        border: 1px solid rgba(125, 145, 180, .42); border-radius: 14px; background: #191c22; color: #e6e9ef;
        box-shadow: 0 18px 55px rgba(0, 0, 0, .55); font: 13px/1.5 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
        text-align: left; overflow-wrap: anywhere; }
      .confirm-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .confirm-title { flex: 1; min-width: 0; margin: 0; font-size: 16px; font-weight: 650; line-height: 1.4; overflow-wrap: anywhere; }
      .confirm-close { all: unset; flex: none; padding: 2px 7px; border-radius: 6px; color: #9da9ba; font-size: 21px; line-height: 1.2;
        cursor: pointer; }
      .confirm-close:hover { background: #2a3140; color: #e6e9ef; }
      .confirm-message { color: #c5cfdf; font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
      .confirm-message:empty { display: none; }
      .confirm-details { margin: 0; padding: 8px 10px 8px 26px; display: grid; gap: 4px; border: 1px solid #303b4d; border-radius: 8px;
        background: #13161c; color: #b8c6da; font-size: 12px; line-height: 1.5; }
      .confirm-detail { overflow-wrap: anywhere; }
      .confirm-detail::marker { color: #6cb6ff; }
      .confirm-footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding-top: 2px; }
      .confirm-button { max-width: 100%; padding: 6px 13px; border: 1px solid #42516a; border-radius: 7px;
        background: #242b37; color: #dce4ef; font: inherit; font-size: 12.5px; line-height: 1.4; cursor: pointer;
        white-space: normal; overflow-wrap: anywhere; text-align: center; }
      .confirm-button:hover { background: #2d3a4d; border-color: #58a6ff; }
      .confirm-button.primary { border-color: #2f8fef; background: #2f8fef; color: #fff; font-weight: 650; }
      .confirm-button.primary:hover { background: #43a0f5; border-color: #58a6ff; }
      .confirm-dialog[data-kind="stop-hunyuan"] .confirm-button.primary { border-color: #c2832f; background: #a96b22; color: #fff; }
      .confirm-dialog[data-kind="stop-hunyuan"] .confirm-button.primary:hover { background: #c07b29; border-color: #e0a04c; }
      :host([data-theme="light"]) .confirm-backdrop { background: rgba(15, 23, 42, .38); }
      :host([data-theme="light"]) .confirm-dialog {
        border-color: #cbd5e1; background: #ffffff; color: #1f2937; box-shadow: 0 18px 55px rgba(31, 56, 88, .28);
      }
      :host([data-theme="light"]) .confirm-close { color: #64748b; }
      :host([data-theme="light"]) .confirm-close:hover { background: #eff6ff; color: #111827; }
      :host([data-theme="light"]) .confirm-message { color: #475569; }
      :host([data-theme="light"]) .confirm-details { border-color: #d7e2ef; background: #f8fbff; color: #334155; }
      :host([data-theme="light"]) .confirm-detail::marker { color: #1677ff; }
      :host([data-theme="light"]) .confirm-button { border-color: #cbd5e1; background: #f8fbff; color: #334155; }
      :host([data-theme="light"]) .confirm-button:hover { background: #eaf3ff; border-color: #1677ff; }
      :host([data-theme="light"]) .confirm-button.primary { border-color: #1677ff; background: #1677ff; color: #ffffff; }
      :host([data-theme="light"]) .confirm-button.primary:hover { border-color: #0e64d2; background: #0e64d2; }
      :host([data-theme="light"]) .confirm-dialog[data-kind="stop-hunyuan"] .confirm-button.primary {
        border-color: #b45309; background: #b45309; color: #ffffff;
      }
      :host([data-theme="light"]) .confirm-dialog[data-kind="stop-hunyuan"] .confirm-button.primary:hover {
        border-color: #92400e; background: #92400e;
      }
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
    const title = element('span', 'title', 'ParaTranz自动装弹机');
    const clientVersion = (root.PTA2 && root.PTA2.config && root.PTA2.config.version) || '2.1.0';
    const version = element('span', 'version', clientVersion);
    const themeToggle = element('button', 'theme-toggle', '浅色');
    themeToggle.type = 'button';
    themeToggle.addEventListener('click', () => callbacks.onToggleTheme?.());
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
    row.append(brandDot, title, version, themeToggle, toggle);

    const chooser = element('div', 'chooser');
    chooser.appendChild(element('div', 'chooser-title', '选择翻译模式'));
    const modeButtons = element('div', 'mode-buttons');
    const choices = [
      ['api', 'API 模式', '有道初译 → 默认由 DSH 校对 → 填入'],
      ['app', 'APP 模式', '经有道翻译软件取初稿 → DSH 校对 → 填入'],
      ['document', '文档模式', '从指定目录打开本地译文并填入'],
      ['small', '小模型模式', '混元（MT3）初译 → DSH 校对 → 填入（点击后确认）']
    ];
    for (const [mode, name, description] of choices) {
      const button = element('button', 'mode-button');
      button.type = 'button';
      button.dataset.mode = mode;
      button.append(element('span', 'mode-name', name), element('span', 'mode-desc', description));
      if (mode === 'small') {
        button.title = '点击后确认是否启动本机混元（MT3）并处理当前词条。';
      }
      button.addEventListener('click', () => callbacks.onChooseMode?.(mode));
      modeButtons.appendChild(button);
    }
    chooser.appendChild(modeButtons);
    const proofreadSettings = element('div', 'proofread-settings');
    const proofreadToggle = element('button', 'proofread-toggle');
    proofreadToggle.type = 'button';
    proofreadToggle.setAttribute('aria-expanded', 'false');
    proofreadToggle.title = '展开 DSH 校对模型与思考强度设置';
    const proofreadToggleLabel = element('span', 'proofread-toggle-label', '模型与思考强度');
    const proofreadSummary = element('span', 'proofread-summary', '默认');
    const proofreadChevron = element('span', 'proofread-chevron', '▸');
    proofreadToggle.append(proofreadToggleLabel, proofreadSummary, proofreadChevron);
    const proofreadPanel = element('div', 'proofread-panel');
    proofreadPanel.hidden = true;
    const proofreadModelField = element('label', 'proofread-field');
    proofreadModelField.append(element('span', '', '校对模型'));
    const proofreadModelSelect = element('select', 'proofread-select');
    proofreadModelSelect.name = 'proofreadModel';
    proofreadModelSelect.setAttribute('aria-label', 'DSH 校对模型');
    proofreadModelField.appendChild(proofreadModelSelect);
    const proofreadEffortField = element('label', 'proofread-field');
    proofreadEffortField.append(element('span', '', '思考强度'));
    const proofreadEffortSelect = element('select', 'proofread-select');
    proofreadEffortSelect.name = 'proofreadEffort';
    proofreadEffortSelect.setAttribute('aria-label', 'DSH 校对思考强度');
    proofreadEffortField.appendChild(proofreadEffortSelect);
    const proofreadHelp = element('div', 'proofread-help', '仅影响 DSH 校对；跳过校对时不调用模型。');
    proofreadPanel.append(proofreadModelField, proofreadEffortField, proofreadHelp);
    proofreadSettings.append(proofreadToggle, proofreadPanel);
    chooser.appendChild(proofreadSettings);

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

    const pairingSettings = element('div', 'pairing-settings');
    const pairingToggle = element('button', 'proofread-toggle');
    pairingToggle.type = 'button';
    pairingToggle.setAttribute('aria-expanded', 'false');
    pairingToggle.title = '展开版本信息与本机配对令牌配置';
    const pairingToggleLabel = element('span', 'proofread-toggle-label', '连接配对 / 版本');
    const pairingSummary = element('span', 'proofread-summary', `v${clientVersion}`);
    const pairingChevron = element('span', 'proofread-chevron', '▸');
    pairingToggle.append(pairingToggleLabel, pairingSummary, pairingChevron);
    const pairingPanel = element('div', 'pairing-panel');
    pairingPanel.hidden = true;
    const pairingVersions = element('div', 'pairing-versions');
    const pairingTextarea = element('textarea', 'pairing-textarea');
    pairingTextarea.spellcheck = false;
    pairingTextarea.placeholder = '粘贴 local-config.json 或 {"vscodeToken":"...","dshToken":"..."}';
    pairingTextarea.setAttribute('aria-label', '本机配对配置 JSON');
    const pairingActions = element('div', 'pairing-actions');
    const pairingSaveBtn = element('button', 'pairing-btn primary', '保存配对');
    const pairingCheckBtn = element('button', 'pairing-btn', '检测连接');
    const pairingClearBtn = element('button', 'pairing-btn', '清除覆盖');
    for (const btn of [pairingSaveBtn, pairingCheckBtn, pairingClearBtn]) btn.type = 'button';
    pairingActions.append(pairingSaveBtn, pairingCheckBtn, pairingClearBtn);
    const pairingMsg = element('div', 'pairing-msg', '');
    pairingPanel.append(pairingVersions, pairingTextarea, pairingActions, pairingMsg);
    pairingSettings.append(pairingToggle, pairingPanel);

    panel.append(row, chooser, activeRow, options, warning, statusLine, pairingSettings);
    const directoryBackdrop = element('div', 'directory-backdrop');
    directoryBackdrop.hidden = true;
    const directoryDialog = element('section', 'directory-dialog');
    directoryDialog.setAttribute('role', 'dialog');
    directoryDialog.setAttribute('aria-modal', 'true');
    directoryDialog.setAttribute('aria-label', '选择译文根目录');
    const directoryHeader = element('div', 'directory-header');
    const directoryTitle = element('h2', 'directory-title', '选择译文根目录');
    const directoryClose = element('button', 'directory-close', '×');
    directoryClose.type = 'button';
    directoryClose.setAttribute('aria-label', '关闭目录选择器');
    directoryHeader.append(directoryTitle, directoryClose);
    const directoryHelp = element('div', 'directory-help', '点击文件夹逐层进入；找到包含本地化译文的根目录后，点击“选择当前目录”。目录由 VS Code 桥接读取，Chrome 不会读取或修改文件。');
    const directoryPathRow = element('div', 'directory-path-row');
    const directoryPathInput = element('input', 'directory-path-input');
    directoryPathInput.type = 'text';
    directoryPathInput.spellcheck = false;
    directoryPathInput.placeholder = '输入本地译文根目录的绝对路径…';
    directoryPathInput.setAttribute('aria-label', '当前目录路径');
    const directoryGo = element('button', 'directory-button', '转到');
    directoryGo.type = 'button';
    directoryPathRow.append(directoryPathInput, directoryGo);
    const directoryNav = element('div', 'directory-nav');
    const directoryUp = element('button', 'directory-button', '上一级');
    const directoryHome = element('button', 'directory-button', '快捷位置');
    const directoryRefresh = element('button', 'directory-button', '刷新');
    for (const button of [directoryUp, directoryHome, directoryRefresh]) button.type = 'button';
    directoryNav.append(directoryUp, directoryHome, directoryRefresh);
    const directoryQuickLabel = element('div', 'directory-hint-label', '快捷位置与目录');
    const directoryQuick = element('div', 'directory-quick');
    const directoryList = element('div', 'directory-list');
    directoryList.setAttribute('role', 'list');
    const directoryStatus = element('div', 'directory-status');
    directoryStatus.setAttribute('role', 'status');
    directoryStatus.setAttribute('aria-live', 'polite');
    const directoryFooter = element('div', 'directory-footer');
    const directoryCancel = element('button', 'directory-button', '取消');
    const directoryChoose = element('button', 'directory-button primary', '选择当前目录');
    directoryCancel.type = 'button';
    directoryChoose.type = 'button';
    directoryFooter.append(directoryCancel, directoryChoose);
    directoryDialog.append(
      directoryHeader, directoryHelp, directoryPathRow, directoryNav,
      directoryQuickLabel, directoryQuick, directoryList, directoryStatus, directoryFooter
    );
    directoryBackdrop.appendChild(directoryDialog);
    const confirmBackdrop = element('div', 'confirm-backdrop');
    confirmBackdrop.hidden = true;
    confirmBackdrop.dataset.kind = 'default';
    const confirmDialog = element('section', 'confirm-dialog');
    confirmDialog.setAttribute('role', 'dialog');
    confirmDialog.setAttribute('aria-modal', 'true');
    confirmDialog.setAttribute('aria-labelledby', 'paratranz-autofill-2-confirm-title');
    confirmDialog.setAttribute('aria-describedby', 'paratranz-autofill-2-confirm-message');
    confirmDialog.dataset.kind = 'default';
    const confirmHeader = element('div', 'confirm-header');
    const confirmTitle = element('h2', 'confirm-title', '请确认操作');
    confirmTitle.id = 'paratranz-autofill-2-confirm-title';
    const confirmClose = element('button', 'confirm-close', '×');
    confirmClose.type = 'button';
    confirmClose.setAttribute('aria-label', '关闭确认弹窗');
    confirmHeader.append(confirmTitle, confirmClose);
    const confirmMessage = element('div', 'confirm-message');
    confirmMessage.id = 'paratranz-autofill-2-confirm-message';
    const confirmDetails = element('ul', 'confirm-details');
    confirmDetails.hidden = true;
    const confirmFooter = element('div', 'confirm-footer');
    const confirmCancel = element('button', 'confirm-button', '取消');
    confirmCancel.type = 'button';
    const confirmConfirm = element('button', 'confirm-button primary', '确认');
    confirmConfirm.type = 'button';
    confirmFooter.append(confirmCancel, confirmConfirm);
    confirmDialog.append(confirmHeader, confirmMessage, confirmDetails, confirmFooter);
    confirmBackdrop.appendChild(confirmDialog);
    shadow.append(style, panel, directoryBackdrop, confirmBackdrop);
    host.style.cssText = 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: block;';

    let state = {
      enabled: false, mode: null, autoSave: false, skipProofread: false, theme: 'dark',
      proofreadTarget: null, proofreadOptions: null, proofreadCatalogStatus: 'idle',
      bridgeStatus: null, gatewayStatus: null, pairingInfo: null, pairingStatus: 'idle', pairingMessage: '',
      clientVersion, protocolVersion: (root.PTA2 && root.PTA2.config && root.PTA2.config.protocolVersion) || 2
    };
    host.setAttribute('data-theme', 'dark');
    let proofreadOpen = false;
    let pairingOpen = false;
    let browserOpen = false;
    let browserBusy = false;
    let browserRequest = 0;
    let currentDirectory = '';
    let parentDirectory = null;
    let lastDirectory = '';
    let confirmResolver = null;
    let confirmReturnFocus = null;
    toggle.addEventListener('click', () => callbacks.onToggle?.(!state.enabled));
    proofreadModelSelect.addEventListener('change', () => callbacks.onProofreadModelChange?.(proofreadModelSelect.value));
    proofreadEffortSelect.addEventListener('change', () => callbacks.onProofreadEffortChange?.(proofreadEffortSelect.value));
    proofreadToggle.addEventListener('click', () => {
      proofreadOpen = !proofreadOpen;
      proofreadToggle.setAttribute('aria-expanded', proofreadOpen ? 'true' : 'false');
      proofreadToggle.title = proofreadOpen ? '收起 DSH 校对模型与思考强度设置' : '展开 DSH 校对模型与思考强度设置';
      proofreadPanel.hidden = !proofreadOpen;
      if (proofreadOpen) callbacks.onLoadProofreadOptions?.();
    });

    function setPairingExpanded(expanded) {
      pairingOpen = Boolean(expanded);
      pairingToggle.setAttribute('aria-expanded', pairingOpen ? 'true' : 'false');
      pairingPanel.hidden = !pairingOpen;
      if (pairingOpen) callbacks.onLoadPairing?.();
    }

    function openPairingPanel() {
      setPairingExpanded(true);
      try { pairingTextarea.focus(); } catch {}
    }

    pairingToggle.addEventListener('click', () => setPairingExpanded(!pairingOpen));
    pairingSaveBtn.addEventListener('click', () => {
      void callbacks.onSavePairing?.(pairingTextarea.value);
    });
    pairingCheckBtn.addEventListener('click', () => {
      void callbacks.onCheckVersions?.();
    });
    pairingClearBtn.addEventListener('click', () => {
      void callbacks.onClearPairing?.();
    });

    function formatServiceVersion(status, expectedProtocol) {
      if (!status) return { text: '未检测', cls: '' };
      if (!status.ok) {
        if (status.error === 'token_not_configured') return { text: '未配对', cls: 'warn' };
        if (status.error === 'unauthorized') return { text: '鉴权失败', cls: 'err' };
        if (status.error === 'protocol_mismatch') return { text: '协议不匹配', cls: 'err' };
        return { text: '未连接', cls: 'warn' };
      }
      const ver = status.version || '未知';
      const proto = status.protocolVersion;
      if (proto !== expectedProtocol) {
        return { text: `${ver}（协议 ${proto === undefined ? '旧版' : 'v' + proto}）`, cls: 'err' };
      }
      return { text: `${ver}（协议 v${proto}）`, cls: 'ok' };
    }

    function formatSourceLabel(info) {
      if (!info || !info.configured) return '未配置';
      if (info.source === 'storage') return '已配对（面板）';
      if (info.source === 'file') return '已配对（本地文件）';
      return '已配对';
    }

    function renderPairingSettings() {
      const expectedProto = state.protocolVersion || 2;
      const extVer = state.clientVersion || clientVersion;
      const bridgeFmt = formatServiceVersion(state.bridgeStatus, expectedProto);
      const gatewayFmt = formatServiceVersion(state.gatewayStatus, expectedProto);
      const info = state.pairingInfo;
      const dataStatus = state.gatewayStatus && state.gatewayStatus.dataStatus;
      const dataVersion = state.gatewayStatus && state.gatewayStatus.dataVersion;
      const dataText = !state.gatewayStatus || !state.gatewayStatus.ok
        ? '未获取'
        : `${dataVersion || '无清单'}${dataStatus ? ` (${dataStatus})` : ''}`;
      const dataCls = !state.gatewayStatus || !state.gatewayStatus.ok
        ? ''
        : (dataStatus === 'ready' ? 'ok' : (dataStatus === 'missing_config' ? 'warn' : 'err'));

      const unconfigured = info && (!info.vscode?.configured || !info.dsh?.configured);
      const mismatch = bridgeFmt.cls === 'err' || gatewayFmt.cls === 'err';
      if (mismatch) pairingSummary.textContent = '版本/鉴权异常';
      else if (unconfigured) pairingSummary.textContent = '待配对';
      else if (dataVersion) pairingSummary.textContent = `v${extVer} · 资料 ${dataVersion}`;
      else pairingSummary.textContent = `v${extVer}`;

      const rows = [
        ['Chrome 扩展', `${extVer}（协议 v${expectedProto}）`, 'ok'],
        ['VS Code 桥接', bridgeFmt.text, bridgeFmt.cls],
        ['DSH 网关', gatewayFmt.text, gatewayFmt.cls],
        ['资料版本', dataText, dataCls],
        ['VS Code 配对', formatSourceLabel(info && info.vscode), info && info.vscode?.configured ? 'ok' : 'warn'],
        ['DSH 配对', formatSourceLabel(info && info.dsh), info && info.dsh?.configured ? 'ok' : 'warn']
      ];
      pairingVersions.replaceChildren(...rows.map(([k, v, cls]) => {
        const line = element('div', 'pairing-kv');
        line.append(element('span', 'pairing-k', k), element('span', cls ? `pairing-v ${cls}` : 'pairing-v', v));
        return line;
      }));
      pairingMsg.textContent = state.pairingMessage || '';
      pairingMsg.className = 'pairing-msg' + (state.pairingStatus === 'error' ? ' error' : '');
      if (state.pairingInfo && state.pairingStatus === 'ready' && state.pairingMessage && state.pairingMessage.startsWith('已保存')) {
        pairingTextarea.value = '';
      }
    }

    function browserErrorMessage(result) {
      if (!result || !result.ok) {
        const code = result && result.error;
        if (!result || ['unreachable', 'timeout', 'channel_error', 'bridge_unreachable', 'bad_response'].includes(code)) {
          return '无法连接 VS Code 桥接。请确认 VS Code 正在运行并已启用 ParaTranz自动装弹机 2.0 桥接扩展。';
        }
        if (code === 'token_not_configured') return '本机配对令牌尚未配置，请先运行 pta-cli setup 或在“连接配对 / 版本”中粘贴配对配置。';
        if (code === 'protocol_mismatch') return (result && result.message) || 'VS Code 桥接协议版本不匹配，请统一更新扩展与 VSIX。';
        if (code === 'workspace_untrusted') return 'VS Code 当前工作区尚未受信任。请先在 VS Code 中信任工作区，再回来重试。';
        if (code === 'unauthorized') return 'VS Code 桥接鉴权失败，请检查本机配对令牌是否一致。';
        return (result && result.message) || `目录操作失败（${code || '未知错误'}）`;
      }
      return '';
    }

    function setDirectoryStatus(text, isError = false) {
      directoryStatus.textContent = text;
      directoryStatus.className = 'directory-status' + (isError ? ' error' : '');
    }

    function updateDirectoryControls() {
      directoryUp.disabled = browserBusy || !currentDirectory || !parentDirectory;
      directoryRefresh.disabled = browserBusy;
      directoryGo.disabled = browserBusy;
      directoryChoose.disabled = browserBusy || !currentDirectory;
      directoryHome.disabled = browserBusy;
      for (const chip of directoryQuick.querySelectorAll('button')) chip.disabled = browserBusy;
    }

    function renderQuickPlaces(result) {
      directoryQuick.replaceChildren();
      for (const shortcut of result.shortcuts || []) {
        const chip = element('button', 'directory-chip', shortcut.name);
        chip.type = 'button';
        chip.title = shortcut.path;
        chip.addEventListener('click', () => { void loadDirectory(shortcut.path); });
        directoryQuick.appendChild(chip);
      }
      for (const drive of result.drives || []) {
        if ((result.shortcuts || []).some(item => item.path === drive.path)) continue;
        const chip = element('button', 'directory-chip drive', drive.name);
        chip.type = 'button';
        chip.title = drive.path;
        chip.addEventListener('click', () => { void loadDirectory(drive.path); });
        directoryQuick.appendChild(chip);
      }
    }

    async function loadDirectory(targetPath) {
      if (browserBusy || !browserOpen) return;
      const requestId = ++browserRequest;
      browserBusy = true;
      updateDirectoryControls();
      directoryList.replaceChildren(element('div', 'directory-empty', '正在读取目录…'));
      setDirectoryStatus('正在读取文件夹列表…');
      let result;
      try {
        result = await callbacks.onListDirectory?.(targetPath || '');
      } catch (error) {
        result = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
      }
      if (requestId !== browserRequest || !browserOpen) return;
      browserBusy = false;
      if (!result || !result.ok) {
        updateDirectoryControls();
        directoryChoose.disabled = true;
        setDirectoryStatus(browserErrorMessage(result), true);
        return;
      }
      currentDirectory = result.path || '';
      parentDirectory = result.parent || null;
      lastDirectory = currentDirectory;
      directoryPathInput.value = currentDirectory;
      renderQuickPlaces(result);
      directoryList.replaceChildren();
      directoryStatus.className = 'directory-status';
      if (!currentDirectory) {
        directoryChoose.disabled = true;
        directoryUp.disabled = true;
        directoryList.appendChild(element('div', 'directory-empty', '从上方快捷位置或磁盘开始，也可以在上方输入目录的绝对路径后点“转到”。'));
        setDirectoryStatus('尚未进入文件夹。请选择位置。');
      } else if (!Array.isArray(result.entries) || result.entries.length === 0) {
        directoryList.appendChild(element('div', 'directory-empty', '此目录没有子文件夹。如果它就是译文根目录，请点击“选择当前目录”。'));
        setDirectoryStatus('此目录没有子文件夹。');
      } else {
        for (const entry of result.entries) {
          const rowButton = element('button', 'directory-entry', entry.name);
          rowButton.type = 'button';
          rowButton.title = entry.path;
          rowButton.addEventListener('click', () => { void loadDirectory(entry.path); });
          directoryList.appendChild(rowButton);
        }
        setDirectoryStatus(`已找到 ${result.entries.length} 个子文件夹` + (result.truncated ? '（列表只显示前 500 个）' : '') + '。');
      }
      updateDirectoryControls();
    }

    function closeDirectoryBrowser() {
      browserOpen = false;
      browserBusy = false;
      browserRequest += 1;
      directoryBackdrop.hidden = true;
      try { toggle.focus(); } catch {}
    }

    async function openDirectoryBrowser() {
      browserOpen = true;
      browserRequest += 1;
      browserBusy = false;
      currentDirectory = '';
      parentDirectory = null;
      directoryPathInput.value = lastDirectory || '';
      directoryBackdrop.hidden = false;
      try { directoryClose.focus(); } catch {}
      await loadDirectory(lastDirectory || '');
    }

    directoryClose.addEventListener('click', closeDirectoryBrowser);
    directoryCancel.addEventListener('click', closeDirectoryBrowser);
    directoryHome.addEventListener('click', () => { void loadDirectory(''); });
    directoryRefresh.addEventListener('click', () => { void loadDirectory(currentDirectory || ''); });
    directoryUp.addEventListener('click', () => { if (parentDirectory) void loadDirectory(parentDirectory); });
    directoryGo.addEventListener('click', () => { void loadDirectory(directoryPathInput.value.trim()); });
    directoryPathInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); void loadDirectory(directoryPathInput.value.trim()); }
    });
    directoryChoose.addEventListener('click', async () => {
      if (browserBusy || !currentDirectory) return;
      browserBusy = true;
      updateDirectoryControls();
      setDirectoryStatus('正在检查目录并保存为译文根目录…');
      let result;
      try {
        result = await callbacks.onChooseDirectory?.(currentDirectory);
      } catch (error) {
        result = { ok: false, error: 'channel_error', detail: String(error && error.message || error) };
      }
      if (!browserOpen) return;
      if (result && result.ok) {
        closeDirectoryBrowser();
      } else {
        browserBusy = false;
        updateDirectoryControls();
        setDirectoryStatus(browserErrorMessage(result), true);
      }
    });
    directoryDialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeDirectoryBrowser(); }
    });

    function confirmString(value, fallback) {
      return typeof value === 'string' && value.trim() ? value : fallback;
    }

    function settleConfirm(value) {
      if (!confirmResolver) return false;
      const resolve = confirmResolver;
      const restoreTarget = confirmReturnFocus;
      confirmResolver = null;
      confirmReturnFocus = null;
      confirmBackdrop.hidden = true;
      try { resolve(Boolean(value)); } catch {}
      if (restoreTarget && restoreTarget !== documentLike.body && restoreTarget.isConnected !== false &&
          typeof restoreTarget.focus === 'function') {
        try { restoreTarget.focus(); } catch {}
      }
      return true;
    }

    function confirmAction(options = {}) {
      const opts = options && typeof options === 'object' ? options : {};
      if (confirmResolver) settleConfirm(false);
      confirmReturnFocus = shadow.activeElement || documentLike.activeElement || null;
      const kind = typeof opts.kind === 'string' ? opts.kind.trim() : '';
      const defaultTitle = kind === 'start-hunyuan'
        ? '开始运行混元（MT3）？'
        : kind === 'stop-hunyuan'
          ? '停止运行混元（MT3）？'
          : '请确认操作';
      const defaultConfirmLabel = kind === 'start-hunyuan'
        ? '确认并开始'
        : kind === 'stop-hunyuan'
          ? '确认停止'
          : '确认';
      const details = Array.isArray(opts.details)
        ? opts.details.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
        : [];
      confirmDialog.dataset.kind = kind || 'default';
      confirmBackdrop.dataset.kind = kind || 'default';
      confirmTitle.textContent = confirmString(opts.title, defaultTitle);
      confirmMessage.textContent = confirmString(opts.message, '请确认是否继续此操作。');
      confirmDetails.replaceChildren(...details.map(item => element('li', 'confirm-detail', item)));
      confirmDetails.hidden = details.length === 0;
      confirmConfirm.textContent = confirmString(opts.confirmLabel, defaultConfirmLabel);
      confirmCancel.textContent = confirmString(opts.cancelLabel, '取消');
      confirmBackdrop.hidden = false;
      return new Promise(resolve => {
        confirmResolver = resolve;
        try { (kind === 'stop-hunyuan' ? confirmCancel : confirmConfirm).focus(); } catch {}
      });
    }

    confirmConfirm.addEventListener('click', () => { settleConfirm(true); });
    confirmCancel.addEventListener('click', () => { settleConfirm(false); });
    confirmClose.addEventListener('click', () => { settleConfirm(false); });
    confirmBackdrop.addEventListener('click', event => {
      if (event.target === confirmBackdrop) settleConfirm(false);
    });
    documentLike.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !confirmResolver) return;
      event.preventDefault();
      event.stopPropagation();
      settleConfirm(false);
    }, true);

    function renderProofreadSettings() {
      const options = state.proofreadOptions;
      const helpText = state.mode === 'small'
        ? '仅影响 DSH 校对；小模型模式必须经过 DSH 校对，不能跳过。'
        : '仅影响 DSH 校对；跳过校对时不调用模型。';
      const defaultTarget = options && options.default ? options.default : null;
      const models = options && Array.isArray(options.models) ? options.models : [];
      const target = state.proofreadTarget || defaultTarget;
      const isDefault = Boolean(target && defaultTarget &&
        target.provider === defaultTarget.provider && target.model === defaultTarget.model &&
        (target.reasoningEffort || '') === (defaultTarget.reasoningEffort || ''));
      if (target) {
        const targetModel = models.find(item => item.provider === target.provider && item.model === target.model);
        const name = target.name || targetModel?.name || target.model;
        const effort = target.reasoningEffort ? ` · ${target.reasoningEffort}` : '';
        proofreadSummary.textContent = (isDefault ? '默认 · ' : '') + name + effort;
      } else {
        proofreadSummary.textContent = '默认';
      }

      if (!defaultTarget || models.length === 0) {
        const placeholder = state.proofreadCatalogStatus === 'loading'
          ? '正在读取模型列表…'
          : state.proofreadCatalogStatus === 'error'
            ? '读取失败，保留当前设置'
            : '默认';
        const emptyModel = element('option', '', placeholder);
        emptyModel.value = '';
        proofreadModelSelect.replaceChildren(emptyModel);
        const emptyEffort = element('option', '', state.proofreadCatalogStatus === 'loading' ? '…' : '默认');
        emptyEffort.value = '';
        proofreadEffortSelect.replaceChildren(emptyEffort);
        proofreadModelSelect.disabled = true;
        proofreadEffortSelect.disabled = true;
        proofreadHelp.textContent = state.proofreadCatalogStatus === 'error'
          ? '无法读取 DSH 模型列表；仍可使用当前设置，重新展开可重试。'
          : helpText;
        return;
      }

      const current = target || defaultTarget;
      const currentModel = models.find(model =>
        model.provider === current.provider && model.model === current.model) || models[0];
      proofreadModelSelect.replaceChildren();
      for (const model of models) {
        const modelIsDefault = model.provider === defaultTarget.provider && model.model === defaultTarget.model;
        const option = element('option', '', (model.name || model.model) + (modelIsDefault ? '（默认）' : ''));
        option.value = model.model;
        option.selected = model.provider === currentModel.provider && model.model === currentModel.model;
        proofreadModelSelect.appendChild(option);
      }
      proofreadModelSelect.disabled = false;

      const currentEffort = (current.model === currentModel.model && current.reasoningEffort) ||
        currentModel.defaultEffort || currentModel.efforts[0]?.id || '';
      proofreadEffortSelect.replaceChildren();
      for (const effort of currentModel.efforts) {
        const effortIsDefault = currentModel.provider === defaultTarget.provider &&
          currentModel.model === defaultTarget.model && effort.id === defaultTarget.reasoningEffort;
        const option = element('option', '', effort.id + (effortIsDefault ? '（默认）' : ''));
        option.value = effort.id;
        option.selected = effort.id === currentEffort;
        proofreadEffortSelect.appendChild(option);
      }
      proofreadEffortSelect.disabled = currentModel.efforts.length === 0;
      proofreadHelp.textContent = helpText;
    }

    function setSession(next) {
      state = { ...state, ...next };
      const theme = state.theme === 'light' ? 'light' : 'dark';
      host.setAttribute('data-theme', theme);
      themeToggle.textContent = theme === 'light' ? '深色' : '浅色';
      themeToggle.title = theme === 'light' ? '切换到深色色调' : '切换到浅色色调（近似 ParaTranz 白天模式）';
      themeToggle.setAttribute('aria-label', themeToggle.title);
      toggle.setAttribute('aria-checked', state.enabled ? 'true' : 'false');
      switchLabel.textContent = state.enabled ? '开' : '关';
      const hasMode = Boolean(state.mode);
      chooser.hidden = hasMode;
      activeRow.hidden = !hasMode;
      options.hidden = !hasMode;
      activeMode.textContent = hasMode ? `当前模式：${{ api: 'API 模式', app: 'APP 模式', document: '文档模式', small: '小模型模式' }[state.mode] || state.mode}` : '';
      skipOption.hidden = !['api', 'app'].includes(state.mode);
      autoCheckbox.checked = Boolean(state.autoSave);
      skipCheckbox.checked = Boolean(state.skipProofread);
      renderProofreadSettings();
      renderPairingSettings();
      if (state.mode !== 'document' && browserOpen) closeDirectoryBrowser();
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

    return { host, panel, setSession, setStatus, setWarning, openDirectoryBrowser, closeDirectoryBrowser, openPairingPanel, confirmAction };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { createPanel };
  if (root) {
    root.PTA2 = root.PTA2 || {};
    root.PTA2.panel = { createPanel };
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
