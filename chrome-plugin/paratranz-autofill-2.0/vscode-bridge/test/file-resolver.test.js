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
  assert.deepEqual(mapWebFilePath('集中汉化/Example Mod/sample_l_english.yml'), {
    webBase: 'sample_l_english.yml',
    localBase: 'sample_l_simp_chinese.yml',
    webDirectorySegments: ['集中汉化', 'Example Mod'],
    normalizedWebPath: '集中汉化/Example Mod/sample_l_english.yml'
  });
  assert.throws(() => mapWebFilePath('foo/bar_l_simp_chinese.yml'), error => error.code === 'unsupported_filename' && error.status === 422);
  assert.throws(() => mapWebFilePath('foo/_english.yml'), error => error.code === 'unsupported_filename' && error.status === 422);
  assert.throws(() => mapWebFilePath('  '), error => error.code === 'invalid_file_path' && error.status === 400);
});

test('finds a translated file below a deeper directory and uses suffix agreement to disambiguate', async t => {
  const root = await fixture(t);
  const desired = path.join(root, '整理后', '集中汉化', 'Example Mod', 'sample_l_simp_chinese.yml');
  const other = path.join(root, '别处', 'Example Mod', 'sample_l_simp_chinese.yml');
  const unrelated = path.join(root, 'other_module', 'sample_l_simp_chinese.yml');
  const english = path.join(root, '集中汉化', 'Example Mod', 'sample_l_english.yml');
  await Promise.all([desired, other, unrelated, english].map(async file => {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, 'k:0 "值"', 'utf8');
  }));
  const files = await scanLocalisationFiles(root);
  const chosen = chooseLocalFile(root, '集中汉化/Example Mod/sample_l_english.yml', files);
  assert.equal(chosen.relativePath, '整理后/集中汉化/Example Mod/sample_l_simp_chinese.yml');
  assert.equal(chosen.mappedBase, 'sample_l_simp_chinese.yml');
  assert.equal(chosen.directoryScore, 2);
});

test('matches filenames and directory suffixes case-insensitively on Windows and macOS', () => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const files = [
    {
      absolutePath: '/mock/root/mod_pack/example_mod/SAMPLE_l_simp_chinese.yml',
      relativePath: 'mod_pack/example_mod/SAMPLE_l_simp_chinese.yml',
      name: 'SAMPLE_l_simp_chinese.yml'
    },
    {
      absolutePath: '/mock/root/other/sample_l_simp_chinese.yml',
      relativePath: 'other/sample_l_simp_chinese.yml',
      name: 'sample_l_simp_chinese.yml'
    }
  ];
  const chosen = chooseLocalFile('/mock/root', 'Mod_Pack/Example_Mod/sample_l_english.yml', files);
  assert.equal(chosen.relativePath, 'mod_pack/example_mod/SAMPLE_l_simp_chinese.yml');
  assert.equal(chosen.directoryScore, 2);
});

test('reports ambiguity, missing files, and invalid roots with explicit HTTP status codes', async t => {
  const root = await fixture(t);
  const a = path.join(root, 'one', 'aa_l_simp_chinese.yml');
  const b = path.join(root, 'two', 'aa_l_simp_chinese.yml');
  for (const file of [a, b]) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, 'k:0 "值"', 'utf8');
  }
  await assert.rejects(
    resolveWebFile(root, 'mod/aa_l_english.yml'),
    error => error.code === 'ambiguous_file' && error.status === 409 && error.details.candidates.length === 2
  );
  await assert.rejects(
    resolveWebFile(root, 'mod/missing_l_english.yml'),
    error => error.code === 'file_not_found' && error.status === 404 && error.details.expectedFile === 'missing_l_simp_chinese.yml'
  );
  await assert.rejects(
    scanLocalisationFiles(path.join(root, 'does-not-exist')),
    error => error.code === 'root_not_found' && error.status === 404
  );
  await assert.rejects(
    scanLocalisationFiles(a),
    error => error.code === 'root_not_directory' && error.status === 422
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
});
