'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ResolverError } = require('./file-resolver');

const MAX_ENTRIES = 500;

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function addShortcut(list, label, candidate) {
  if (!candidate || typeof candidate !== 'string') return;
  const resolved = path.resolve(candidate);
  try {
    if (!fs.statSync(resolved).isDirectory()) return;
  } catch {
    return;
  }
  if (list.some(item => samePath(item.path, resolved))) return;
  list.push({ name: label, path: resolved });
}

function buildShortcuts(options = {}) {
  const home = options.home || os.homedir();
  const list = [];
  addShortcut(list, '主目录', home);
  addShortcut(list, '桌面', path.join(home, 'Desktop'));
  addShortcut(list, '文档', path.join(home, 'Documents'));
  addShortcut(list, '下载', path.join(home, 'Downloads'));
  if (options.configuredRoot) addShortcut(list, '当前译文目录', options.configuredRoot);
  for (const workspace of options.workspaceRoots || []) {
    const label = workspace.name ? `工作区：${workspace.name}` : '当前工作区';
    addShortcut(list, label, workspace.path);
  }
  if (options.workspacePath) addShortcut(list, '当前工作区', options.workspacePath);
  return list;
}

async function listDrives() {
  if (process.platform !== 'win32') return [{ name: '/', path: '/' }];
  const drives = [];
  await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async letter => {
    const root = letter + ':\\';
    try {
      const info = await fs.promises.stat(root);
      if (info.isDirectory()) drives.push({ name: letter + ':', path: root });
    } catch {}
  }));
  drives.sort((left, right) => left.name.localeCompare(right.name));
  return drives;
}

/**
 * List subdirectories for the Chrome-side directory picker. The browser never
 * receives files, only names and absolute folder paths; the user still chooses
 * the translation root explicitly.
 */
async function listDirectory(requestedPath, options = {}) {
  const shortcuts = options.shortcuts || buildShortcuts(options);
  const drives = await listDrives();
  if (requestedPath === undefined || requestedPath === null || requestedPath === '') {
    return { path: '', parent: null, entries: [], shortcuts, drives, truncated: false };
  }
  if (typeof requestedPath !== 'string' || requestedPath.length > 4096 || requestedPath.includes('\0')) {
    throw new ResolverError('invalid_directory', '目录路径无效', {}, 400);
  }
  const resolved = path.resolve(requestedPath);
  let stat;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    throw new ResolverError('directory_not_found', '目录不存在或不可访问', {}, 404);
  }
  if (!stat.isDirectory()) throw new ResolverError('not_a_directory', '该路径不是文件夹', {}, 422);
  let rawEntries;
  try {
    rawEntries = await fs.promises.readdir(resolved, { withFileTypes: true });
  } catch (error) {
    const status = error && (error.code === 'EACCES' || error.code === 'EPERM') ? 403 : 500;
    throw new ResolverError('directory_unreadable', '无法读取该目录：' + (error.code || error.message), {}, status);
  }
  const directories = rawEntries
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('$'))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  const parentPath = path.dirname(resolved);
  return {
    path: resolved,
    parent: samePath(parentPath, resolved) ? null : parentPath,
    entries: directories.slice(0, MAX_ENTRIES).map(entry => ({
      name: entry.name,
      path: path.join(resolved, entry.name)
    })),
    shortcuts,
    drives,
    truncated: directories.length > MAX_ENTRIES
  };
}

module.exports = { listDirectory, buildShortcuts, listDrives, MAX_ENTRIES };
