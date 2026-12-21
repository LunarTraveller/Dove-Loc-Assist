'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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

test('still parses the confirmed 720-entry localisation without duplicates', () => {
  const repoRoot = path.resolve(__dirname, '../../../..');
  const currentFile = path.join(repoRoot, 'dsh-plugin', '有道-API路径', '批量文本测试', '结果', 'adastra_l_simp_chinese.yml');
  const parsed = parseLocalisation(fs.readFileSync(currentFile, 'utf8'));
  assert.equal(parsed.entries.size, 720);
  assert.equal(parsed.duplicates.length, 0);
  assert.equal(parsed.malformed.length, 0);
  assert.deepEqual(parsed.entries.get('adastra_focus_130.hint:0'), {
    value: '在首都颁布§Y太空探索计划§!决议。',
    line: 123
  });
  assert.ok(parsed.entries.get('adastra.80.desc:0').value.includes('\\n\\n'));
});
