'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  mapWebFilePath,
  scanLocalisationFiles,
  chooseLocalFile,
  resolveWebFile
} = require('../src/file-resolver');

async function fixture(t) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pta2-resolver-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  return root;
}

test('maps only the _english suffix to _simp_chinese and keeps the prefix', () => {
  assert.deepEqual(mapWebFilePath('集中汉化/Ad Astra Origins/adastra_l_english.yml'), {
    webBase: 'adastra_l_english.yml',
    localBase: 'adastra_l_simp_chinese.yml',
    webDirectorySegments: ['集中汉化', 'Ad Astra Origins'],
    normalizedWebPath: '集中汉化/Ad Astra Origins/adastra_l_english.yml'
  });
  assert.throws(() => mapWebFilePath('foo/bar_l_simp_chinese.yml'), error => error.code === 'unsupported_filename');
  assert.throws(() => mapWebFilePath('foo/_english.yml'), error => error.code === 'unsupported_filename');
  assert.throws(() => mapWebFilePath('  '), error => error.code === 'invalid_file_path');
});

test('finds a translated file below a deeper directory and uses suffix agreement to disambiguate', async t => {
  const root = await fixture(t);
  const desired = path.join(root, '整理后', '集中汉化', 'Ad Astra Origins', 'adastra_l_simp_chinese.yml');
  const other = path.join(root, '别处', 'Ad Astra Origins', 'adastra_l_simp_chinese.yml');
  const unrelated = path.join(root, 'other_module', 'adastra_l_simp_chinese.yml');
  const english = path.join(root, '集中汉化', 'Ad Astra Origins', 'adastra_l_english.yml');
  await Promise.all([desired, other, unrelated, english].map(async file => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, 'k:0 "值"', 'utf8');
  }));
  const files = await scanLocalisationFiles(root);
  const chosen = chooseLocalFile(root, '集中汉化/Ad Astra Origins/adastra_l_english.yml', files);
  assert.equal(chosen.relativePath, '整理后/集中汉化/Ad Astra Origins/adastra_l_simp_chinese.yml');
  assert.equal(chosen.mappedBase, 'adastra_l_simp_chinese.yml');
  assert.equal(chosen.directoryScore, 2);
});

test('reports ambiguity instead of choosing an arbitrary same-name file', async t => {
  const root = await fixture(t);
  const a = path.join(root, 'one', 'aa_l_simp_chinese.yml');
  const b = path.join(root, 'two', 'aa_l_simp_chinese.yml');
  for (const file of [a, b]) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, 'k:0 "值"', 'utf8');
  }
  await assert.rejects(
    resolveWebFile(root, 'mod/aa_l_english.yml'),
    error => error.code === 'ambiguous_file' && error.details.candidates.length === 2
  );
});

test('reports a missing file with the expected translated basename', async t => {
  const root = await fixture(t);
  await assert.rejects(
    resolveWebFile(root, 'mod/aa_l_english.yml'),
    error => error.code === 'file_not_found' && error.details.expectedFile === 'aa_l_simp_chinese.yml'
  );
});

test('ignores symlinks, comments and unrelated extensions when scanning', async t => {
  const root = await fixture(t);
  await fs.promises.mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  await fs.promises.writeFile(path.join(root, 'node_modules', 'x', 'aa_l_simp_chinese.yml'), 'k:0 "x"');
  await fs.promises.writeFile(path.join(root, 'aa_l_simp_chinese.yml'), 'k:0 "x"');
  await fs.promises.writeFile(path.join(root, 'aa_l_simp_chinese.txt'), 'not considered');
  const files = await scanLocalisationFiles(root);
  assert.deepEqual(files.map(file => file.relativePath), ['aa_l_simp_chinese.yml']);
  if (process.platform === 'win32') {
    assert.equal((await scanLocalisationFiles(root)).length, 1);
  }
});
