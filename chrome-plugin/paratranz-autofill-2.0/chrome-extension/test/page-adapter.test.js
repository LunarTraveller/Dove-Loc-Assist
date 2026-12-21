'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

class FakeTextarea {
  constructor(initial = '') { this._value = initial; this.isConnected = true; this.disabled = false; this.readOnly = false; this.events = []; }
  get value() { return this._value; }
  set value(next) { this._value = next; }
  matches(selector) { return /textarea/.test(selector); }
  getAttribute() { return null; }
  dispatchEvent(event) { this.events.push(event); return true; }
}
class FakeEvent {
  constructor(type, init) { this.type = type; this.bubbles = Boolean(init?.bubbles); this.composed = Boolean(init?.composed); }
}
globalThis.HTMLTextAreaElement = FakeTextarea;
globalThis.Event = FakeEvent;
globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });

const page = require('../src/page-adapter');

function fakeButton(text, disabled = false) {
  return {
    nodeType: 1, hidden: false, disabled, textContent: text, clicks: 0,
    getClientRects: () => [{}], getAttribute: name => name === 'aria-disabled' && disabled ? 'true' : null,
    click() { this.clicks += 1; }
  };
}

test('reads key, original and relative path from the native stringEditor Vue row', () => {
  const textarea = new FakeTextarea();
  const root = {
    nodeType: 1, hidden: false, parentElement: null,
    __vue__: {
      item: {
        key: 'adastra_focus_130.hint:0',
        original: 'Enact the §Y Space Exploration Program §! decision on your capital.',
        translation: '',
        relative_path: '集中汉化/Ad Astra Origins/adastra_l_english.yml'
      }
    },
    getClientRects: () => [{}], getAttribute: () => null,
    querySelector(selector) { return selector.includes('textarea.translation') ? textarea : null; },
    querySelectorAll() { return []; }
  };
  const documentLike = {
    querySelectorAll(selector) { return selector === '.string-editor' ? [root] : []; },
    querySelector() { return null; }
  };
  const entry = page.readCurrentEntry(documentLike, { href: 'https://paratranz.cn/projects/967/strings?file=1' });
  assert.equal(entry.key, 'adastra_focus_130.hint:0');
  assert.equal(entry.source, 'Enact the §Y Space Exploration Program §! decision on your capital.');
  assert.equal(entry.filePath, '集中汉化/Ad Astra Origins/adastra_l_english.yml');
  assert.equal(entry.projectId, '967');
  assert.equal(entry.textarea, textarea);
  assert.match(page.signatureOf(entry), /adastra_focus_130\.hint:0/);
});

test('falls back to DOM data-original, context-tab path and old key selector', () => {
  const textarea = new FakeTextarea();
  textarea.getAttribute = name => name === 'data-original' ? 'Hello $NAME$.\\nNext' : null;
  const keyElement = { textContent: ' sample.key:0 ' };
  const pathElement = { nodeType: 1, hidden: false, textContent: ' 集中汉化/Some Mod/sample_l_english.yml ', getClientRects: () => [{}] };
  const contextTab = { querySelectorAll: () => [pathElement] };
  const root = {
    nodeType: 1, hidden: false, parentElement: null,
    getClientRects: () => [{}], getAttribute: () => null,
    querySelector(selector) {
      if (selector.includes('textarea.translation')) return textarea;
      if (selector.includes('text-monospace')) return keyElement;
      if (selector === '.context-tab') return contextTab;
      return null;
    },
    querySelectorAll() { return []; }
  };
  const documentLike = {
    querySelectorAll(selector) { return selector === '.string-editor' ? [root] : []; },
    querySelector() { return null; }
  };
  const entry = page.readCurrentEntry(documentLike, { href: 'https://paratranz.cn/projects/1/strings' });
  assert.equal(entry.key, 'sample.key:0');
  assert.equal(entry.source, 'Hello $NAME$.\\nNext');
  assert.equal(entry.filePath, '集中汉化/Some Mod/sample_l_english.yml');
});

test('fills through the native textarea value setter and emits an input event without decoding escapes', () => {
  const textarea = new FakeTextarea('');
  const outcome = page.applyTranslation(textarea, '第一行\\n§G第二行§!');
  assert.equal(outcome, 'filled');
  assert.equal(textarea.value, '第一行\\n§G第二行§!');
  assert.equal(textarea.value.includes('\n'), false, 'literal backslash-n must remain two characters');
  assert.equal(textarea.events.length, 1);
  assert.equal(textarea.events[0].type, 'input');
  assert.equal(textarea.events[0].bubbles, true);
  assert.equal(page.applyTranslation(textarea, '另一个译文'), 'changed');
  assert.equal(textarea.value, '第一行\\n§G第二行§!');
  textarea.disabled = true;
  assert.equal(page.applyTranslation(textarea, '无法填入'), 'unavailable');
});

test('finds only the active enabled Save button with the exact label', () => {
  const cancel = fakeButton('取消');
  const disabled = fakeButton('保存', true);
  const save = fakeButton(' 保存 ');
  const root = {
    nodeType: 1, hidden: false, parentElement: null, getClientRects: () => [{}],
    querySelectorAll(selector) { return /button/.test(selector) ? [cancel, disabled, save] : []; }
  };
  assert.equal(page.findSaveButton(root, {}), save);
  save.disabled = true;
  assert.equal(page.findSaveButton(root, {}), null);
});
