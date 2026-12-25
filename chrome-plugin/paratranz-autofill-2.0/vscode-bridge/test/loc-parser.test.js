'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseLocalisation } = require('../src/loc-parser');

test('parses quoted values verbatim and reports duplicate keys and malformed lines', () => {
  const sample = [
    '\uFEFFl_simp_chinese:',
    ' # a comment with fake:0 "not a value"',
    ' sample.key:0 "第一行\\n第二行"',
    ' sample.quoted:0 "A \\"quoted\\" word and a backslash\\\\end"',
    ' sample.key:0 "duplicate is kept separately"',
    ' malformed:0 "missing closing quote',
    ''
  ].join('\n');
  const parsed = parseLocalisation(sample);
  assert.equal(parsed.entries.size, 2);
  assert.deepEqual(parsed.entries.get('sample.key:0'), { value: '第一行\\n第二行', line: 3 });
  assert.equal(parsed.entries.get('sample.quoted:0').value, 'A \\"quoted\\" word and a backslash\\\\end');
  assert.deepEqual(parsed.duplicates, [{ key: 'sample.key:0', lines: [3, 5] }]);
  assert.deepEqual(parsed.malformed, [{ line: 6, reason: 'missing_closing_quote' }]);
  assert.equal(parsed.entries.has('l_simp_chinese:'), false);
  assert.equal(parseLocalisation('').entries.size, 0);
});

test('parses self-contained Paradox localisation fixture with colour codes, CRLF, and escapes', () => {
  const fixture = [
    '\uFEFFl_simp_chinese:',
    ' # Header comment',
    ' // Slash comment',
    ' demo.focus.hint:0 "在首都颁布§Y太空探索计划§!决议。"',
    ' demo.event.desc:0 "第一段\\n\\n第二段包含 \\"引号\\" 与路径\\\\标记。"',
    ' - demo.list.item:0 "列表项译文"',
    ' demo.empty:0 ""',
    ''
  ].join('\r\n');
  const parsed = parseLocalisation(fixture);
  assert.equal(parsed.entries.size, 4);
  assert.equal(parsed.duplicates.length, 0);
  assert.equal(parsed.malformed.length, 0);
  assert.deepEqual(parsed.entries.get('demo.focus.hint:0'), {
    value: '在首都颁布§Y太空探索计划§!决议。',
    line: 4
  });
  assert.ok(parsed.entries.get('demo.event.desc:0').value.includes('\\n\\n'));
  assert.deepEqual(parsed.entries.get('demo.list.item:0'), {
    value: '列表项译文',
    line: 6
  });
  assert.deepEqual(parsed.entries.get('demo.empty:0'), {
    value: '',
    line: 7
  });
});
