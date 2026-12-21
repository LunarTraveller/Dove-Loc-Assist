'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseLocalisation } = require('../src/loc-parser');

const sample = [
  '\uFEFFl_simp_chinese:',
  ' # a comment with fake:0 "not a value"',
  ' sample.key:0 "第一行\\n第二行"',
  ' sample.quoted:0 "A \\"quoted\\" word and a backslash\\\\end"',
  ' sample.key:0 "duplicate is ignored"',
  ' malformed:0 "missing closing quote',
  ''
].join('\n');

const parsed = parseLocalisation(sample);
assert.strictEqual(parsed.size, 2);
assert.deepStrictEqual(parsed.get('sample.key:0'), { value: '第一行\\n第二行', line: 3 });
assert.strictEqual(parsed.get('sample.quoted:0').value, 'A \\"quoted\\" word and a backslash\\\\end');
assert.strictEqual(parsed.get('sample.key:0').value, '第一行\\n第二行');
assert.strictEqual(parsed.has('l_simp_chinese:'), false);
assert.strictEqual(parseLocalisation('').size, 0);

const repoRoot = path.resolve(__dirname, '../../../..');
const currentFile = path.join(repoRoot, 'dsh-plugin', '有道-API路径', '批量文本测试', '结果', 'adastra_l_simp_chinese.yml');
if (!fs.existsSync(currentFile)) throw new Error(`Missing current translation file: ${currentFile}`);
const real = parseLocalisation(fs.readFileSync(currentFile, 'utf8'));
assert.strictEqual(real.size, 720);
assert.deepStrictEqual(real.get('adastra_focus_130.hint:0'), {
  value: '在首都颁布§Y太空探索计划§!决议。',
  line: 123
});
assert.ok(real.get('adastra.80.desc:0').value.includes('\\n\\n'));
assert.ok(real.get('adastra.80.desc:0').value.startsWith('我们世界的各个时代已成过往。'));

console.log('loc-parser tests passed');
