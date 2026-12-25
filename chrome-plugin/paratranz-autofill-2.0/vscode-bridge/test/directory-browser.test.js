'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { listDirectory, buildShortcuts, listDrives } = require('../src/directory-browser');

async function fixture(t) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pta2-browser-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  return root;
}

test('root mode returns shortcuts and drives without exposing files', async () => {
  const shortcut = { name: '工作区', path: os.homedir() };
  const listing = await listDirectory('', { shortcuts: [shortcut] });
  assert.equal(listing.path, '');
  assert.equal(listing.parent, null);
  assert.deepEqual(listing.entries, []);
  assert.deepEqual(listing.shortcuts, [shortcut]);
  assert.ok(Array.isArray(listing.drives));
  if (process.platform === 'win32') {
    assert.ok(listing.drives.some(drive => /^[A-Z]:\\$/.test(drive.path)));
  } else {
    assert.deepEqual(listing.drives, [{ name: '/', path: '/' }]);
    assert.deepEqual(await listDrives(), [{ name: '/', path: '/' }]);
  }
});

test('lists only child directories, sorted, with absolute paths and a parent link', async t => {
  const root = await fixture(t);
  for (const name of ['zebra', 'Alpha', '中文目录', '$RECYCLE.BIN']) {
    await fs.promises.mkdir(path.join(root, name));
  }
  await fs.promises.writeFile(path.join(root, 'not-a-folder.yml'), 'k:0 "value"');
  const listing = await listDirectory(root, { shortcuts: [] });
  const names = listing.entries.map(entry => entry.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' })));
  assert.equal(names.includes('not-a-folder.yml'), false);
  assert.equal(names.includes('$RECYCLE.BIN'), false);
  assert.ok(names.includes('Alpha'));
  assert.ok(names.includes('中文目录'));
  assert.equal(listing.parent, path.dirname(root));
  assert.equal(listing.path, path.resolve(root));
  assert.ok(listing.entries.every(entry => path.isAbsolute(entry.path)));
  assert.equal(listing.truncated, false);
});

test('reports missing paths and non-directories as browser errors with HTTP status codes', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'a.txt');
  await fs.promises.writeFile(file, 'x');
  await assert.rejects(
    () => listDirectory(path.join(root, 'missing'), { shortcuts: [] }),
    error => error.code === 'directory_not_found' && error.status === 404
  );
  await assert.rejects(
    () => listDirectory(file, { shortcuts: [] }),
    error => error.code === 'not_a_directory' && error.status === 422
  );
  await assert.rejects(
    () => listDirectory('bad\u0000path', { shortcuts: [] }),
    error => error.code === 'invalid_directory' && error.status === 400
  );
});

test('shortcuts include only existing directories and deduplicate by path', async t => {
  const root = await fixture(t);
  const shortcuts = buildShortcuts({ home: root, configuredRoot: root, workspaceRoots: [] });
  assert.deepEqual(shortcuts, [{ name: '主目录', path: path.resolve(root) }]);
});
