(function attachPageAdapter(root) {
  'use strict';

  const ROOT_SELECTOR = '.string-editor';
  const TEXTAREA_SELECTOR = 'textarea.translation.form-control, textarea.translation, textarea[name="translation"]';
  const KEY_SELECTOR = '.context-tab td.notranslate.text-monospace, .context-tab .text-monospace';
  const SOURCE_SELECTORS = [
    'textarea.original', 'textarea.source', 'textarea[name="original"]', 'textarea[name="source"]',
    '[contenteditable="true"].original', '[contenteditable="true"].source',
    '[data-field="original"]', '[data-field="source"]', '.original-text', '.source-text',
    '.original-content', '.source-content', '.source', '.original'
  ];
  const LABELS = { api: 'API 模式', document: '文档模式', small: '小模型模式' };

  function isElement(value) {
    return Boolean(value && value.nodeType === 1);
  }

  function isVisible(element) {
    if (!isElement(element)) return false;
    if (element.hidden) return false;
    if (element.getAttribute && element.getAttribute('aria-hidden') === 'true') return false;
    if (element.disabled) return false;
    if (typeof element.getClientRects === 'function') {
      try { if (element.getClientRects().length === 0) return false; } catch {}
    }
    if (typeof root.getComputedStyle === 'function') {
      try {
        const style = root.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      } catch {}
    }
    return true;
  }

  function activeRoot(documentLike) {
    const roots = Array.from(documentLike.querySelectorAll(ROOT_SELECTOR));
    return roots.find(isVisible) || roots[0] || null;
  }

  function controlValue(element) {
    if (!isElement(element)) return '';
    if (element.matches('textarea, input')) return typeof element.value === 'string' ? element.value : '';
    if (element.hasAttribute('data-original')) return element.getAttribute('data-original') || '';
    if (element.hasAttribute('data-source')) return element.getAttribute('data-source') || '';
    return typeof element.textContent === 'string' ? element.textContent.trim() : '';
  }

  function readVueRow(editorRoot) {
    let vm = editorRoot && editorRoot.__vue__;
    for (let depth = 0; vm && depth < 8; depth += 1) {
      // ParaTranz's stringEditor exposes the selected StringItem as `item`
      // (older builds used `value`). The other names are conservative fallbacks.
      for (const property of ['item', 'value', 'row', 'stringItem', 'string', 'current', 'editorRow']) {
        let value;
        try { value = vm[property]; } catch { continue; }
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          try {
            if (typeof value.original === 'string' || typeof value.source === 'string' ||
                typeof value.translation === 'string' || typeof value.key === 'string') return value;
          } catch {}
        }
      }
      try { vm = vm.$parent; } catch { break; }
    }
    return null;
  }

  function fileFromValue(value) {
    if (!value) return '';
    if (typeof value === 'string') return /\.ya?ml$/i.test(value) ? value : '';
    if (typeof value !== 'object') return '';
    for (const property of ['relative_path', 'relativePath', 'path', 'filePath', 'file_path', 'filename', 'name', 'fullPath']) {
      try {
        const candidate = value[property];
        if (typeof candidate === 'string' && /\.ya?ml$/i.test(candidate)) return candidate;
      } catch {}
    }
    return '';
  }

  function readFromVue(editorRoot) {
    const row = readVueRow(editorRoot);
    if (!row) return {};
    const result = {};
    try {
      if (typeof row.key === 'string' && row.key) result.key = row.key.trim();
      if (typeof row.original === 'string') result.source = row.original;
      else if (typeof row.source === 'string') result.source = row.source;
      for (const property of ['file', 'fileInfo', 'currentFile']) {
        const found = fileFromValue(row[property]);
        if (found) { result.filePath = found; break; }
      }
      if (!result.filePath) {
        for (const property of ['__file', 'relative_path', 'relativePath', 'filePath', 'file_path', 'path']) {
          const found = fileFromValue(row[property]);
          if (found) { result.filePath = found; break; }
        }
      }
    } catch {}
    return result;
  }

  function readDomSource(editorRoot) {
    let textarea;
    try { textarea = editorRoot.querySelector(TEXTAREA_SELECTOR); } catch {}
    if (textarea) {
      for (const property of ['data-original', 'data-source']) {
        const value = textarea.getAttribute && textarea.getAttribute(property);
        if (typeof value === 'string' && value.trim()) return value;
      }
    }
    for (const selector of SOURCE_SELECTORS) {
      let candidate;
      try { candidate = editorRoot.querySelector(selector); } catch { continue; }
      if (!candidate || candidate.matches(TEXTAREA_SELECTOR)) continue;
      if (typeof candidate.closest === 'function' && candidate.closest('.context-tab')) continue;
      const value = controlValue(candidate);
      if (typeof value === 'string' && value.trim()) return value;
    }
    for (const property of ['data-original', 'data-source']) {
      const value = editorRoot.getAttribute && editorRoot.getAttribute(property);
      if (typeof value === 'string' && value.trim()) return value;
    }
    return '';
  }

  function readDomFile(scope) {
    if (!scope) return '';
    const candidates = [];
    for (const element of scope.querySelectorAll('a, td, .text-monospace, span')) {
      if (!isVisible(element)) continue;
      const text = (element.textContent || '').trim();
      if (!text || text.length > 2048 || /[\r\n]/.test(text)) continue;
      if (/\.ya?ml$/i.test(text)) candidates.push(text);
    }
    candidates.sort((left, right) => Number(right.includes('/')) - Number(left.includes('/')) || left.length - right.length);
    return candidates[0] || '';
  }

  function readDomKey(editorRoot) {
    let element;
    try { element = editorRoot.querySelector(KEY_SELECTOR); } catch {}
    if (element) return (element.textContent || '').trim();
    return '';
  }

  /**
   * Snapshot the currently edited ParaTranz entry. Missing source/file are
   * reported as empty fields so each mode can state exactly what it needs.
   */
  function readCurrentEntry(documentLike, locationLike) {
    const doc = documentLike || root.document;
    const editorRoot = activeRoot(doc);
    if (!editorRoot) return null;
    let textarea;
    try { textarea = editorRoot.querySelector(TEXTAREA_SELECTOR); } catch {}
    if (!textarea) return null;
    const vue = readFromVue(editorRoot);
    const key = readDomKey(editorRoot) || vue.key || '';
    const contextScope = editorRoot.querySelector('.context-tab') || doc.querySelector('.context-tab');
    const filePath = vue.filePath || readDomFile(contextScope) || readDomFile(editorRoot) || '';
    let source = '';
    try { source = readDomSource(editorRoot); } catch {}
    if (!source && typeof vue.source === 'string') source = vue.source;
    if (typeof source === 'string') source = source.trim();
    return {
      root: editorRoot,
      textarea,
      key,
      source,
      filePath,
      projectId: (() => {
        try { return new URL(locationLike && locationLike.href || root.location.href).pathname.split('/')[2] || ''; } catch { return ''; }
      })()
    };
  }

  function signatureOf(entry) {
    return [entry.key || '', entry.filePath || '', entry.source || ''].join('\u001f');
  }

  function applyTranslation(textarea, value) {
    if (!textarea || !textarea.isConnected || textarea.disabled || textarea.readOnly) return 'unavailable';
    if ((textarea.value || '').trim().length > 0) return 'changed';
    const descriptor = Object.getOwnPropertyDescriptor(root.HTMLTextAreaElement.prototype, 'value');
    descriptor.set.call(textarea, value);
    textarea.dispatchEvent(new root.Event('input', { bubbles: true, composed: true }));
    return textarea.value === value ? 'filled' : 'failed';
  }

  function findSaveButton(editorRoot, documentLike) {
    if (!editorRoot) return null;
    const scopes = [editorRoot];
    if (editorRoot.parentElement) scopes.push(editorRoot.parentElement);
    const doc = documentLike || root.document;
    for (const scope of scopes) {
      const matches = [];
      for (const element of scope.querySelectorAll('button, [role="button"], a.btn')) {
        if (!isVisible(element) || element.disabled || element.getAttribute('aria-disabled') === 'true') continue;
        if (scope === doc && editorRoot.contains(element)) continue;
        const text = (element.textContent || '').replace(/\s+/g, '');
        if (text === '保存') matches.push(element);
      }
      if (matches.length > 0) return matches[0];
    }
    return null;
  }

  function occurrences(text, pattern) {
    const matches = text.match(pattern);
    return matches ? matches.length : 0;
  }

  /**
   * Click the page's own Save button once and wait for a fresh visible
   * success/error message. Without a recognizable message the result stays
   * "unconfirmed"; it is never reported as saved based only on the click.
   */
  function clickAndAwaitSave(button, options = {}) {
    const timeoutMs = options.timeoutMs || 8000;
    const intervalMs = options.intervalMs || 200;
    const doc = options.document || root.document;
    const successPattern = /保存成功|保存完成|已保存|译文已保存|成功保存/g;
    const errorPattern = /保存失败|保存出错|保存未成功|网络错误|请求失败/g;
    const readText = () => {
      try { return doc.body && (doc.body.innerText || doc.body.textContent) || ''; } catch { return ''; }
    };
    return new Promise(resolve => {
      const initial = readText();
      const successBefore = occurrences(initial, successPattern);
      const errorBefore = occurrences(initial, errorPattern);
      let settled = false;
      let timer;
      let interval;
      const finish = (outcome, detail) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(interval);
        resolve({ outcome, detail });
      };
      const check = () => {
        const now = readText();
        if (occurrences(now, errorPattern) > errorBefore) {
          finish('failed', '页面报告保存失败');
          return;
        }
        if (occurrences(now, successPattern) > successBefore) {
          finish('confirmed', '页面显示保存成功');
        }
      };
      try {
        button.click();
      } catch {
        finish('failed', '点击保存按钮时发生异常');
        return;
      }
      timer = setTimeout(() => finish('unconfirmed', '没有观察到明确的保存成功提示'), timeoutMs);
      interval = setInterval(check, intervalMs);
      check();
    });
  }

  const api = {
    ROOT_SELECTOR,
    TEXTAREA_SELECTOR,
    KEY_SELECTOR,
    LABELS,
    readCurrentEntry,
    signatureOf,
    applyTranslation,
    findSaveButton,
    clickAndAwaitSave
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) {
    root.PTA2 = root.PTA2 || {};
    root.PTA2.page = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
