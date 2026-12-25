'use strict';

const fs = require('fs');
const path = require('path');

const SKIP_DIRECTORIES = new Set(['.git', 'node_modules', '.pnpm-store', '.hg', '.svn']);
const DEFAULT_MAX_DEPTH = 24;
const DEFAULT_MAX_FILES = 50000;
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';

class ResolverError extends Error {
  constructor(code, message, details = {}, status = 409) {
    super(message);
    this.name = 'ResolverError';
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

function slashes(value) {
  return String(value).replace(/\\/g, '/');
}

function normalizedSegments(value) {
  return slashes(value).split('/').filter(segment => segment && segment !== '.');
}

/**
 * Map the filename shown by ParaTranz to the local translation filename.
 * Only the final _english -> _simp_chinese suffix changes; the prefix is kept.
 */
function mapWebFilePath(webFilePath) {
  if (typeof webFilePath !== 'string' || !webFilePath.trim()) {
    throw new ResolverError('invalid_file_path', '网页文件路径为空', {}, 400);
  }
  const segments = normalizedSegments(webFilePath.trim());
  const webBase = segments[segments.length - 1];
  if (!webBase) throw new ResolverError('invalid_file_path', '网页文件路径为空', {}, 400);

  const match = /^(.*)_english\.yml$/i.exec(webBase);
  if (!match || !match[1]) {
    throw new ResolverError(
      'unsupported_filename',
      `文件名不符合 “前缀_english.yml” 规则：${webBase}`,
      { webBase },
      422
    );
  }
  const localBase = match[1] + '_simp_chinese.yml';
  return {
    webBase,
    localBase,
    webDirectorySegments: segments.slice(0, -1),
    normalizedWebPath: segments.join('/')
  };
}

async function scanLocalisationFiles(root, options = {}) {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const resolvedRoot = path.resolve(root);
  let rootStat;
  try {
    rootStat = await fs.promises.stat(resolvedRoot);
  } catch {
    throw new ResolverError('root_not_found', '选择的译文根目录不存在或不可读', {}, 404);
  }
  if (!rootStat.isDirectory()) {
    throw new ResolverError('root_not_directory', '选择的译文根目录不是文件夹', {}, 422);
  }

  const files = [];
  let visitedFiles = 0;
  async function walk(directory, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (depth === 0) {
        const status = error && (error.code === 'EACCES' || error.code === 'EPERM') ? 403 : 500;
        throw new ResolverError('root_unreadable', '读取译文根目录失败：' + (error.code || error.message), {}, status);
      }
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        await walk(absolute, depth + 1);
      } else if (entry.isFile()) {
        if (!/\.ya?ml$/i.test(entry.name)) continue;
        visitedFiles += 1;
        if (visitedFiles > maxFiles) {
          throw new ResolverError('too_many_files', `译文目录超过 ${maxFiles} 个 YAML 文件的扫描上限`, {}, 422);
        }
        files.push({
          absolutePath: absolute,
          relativePath: slashes(path.relative(resolvedRoot, absolute)),
          name: entry.name
        });
      }
    }
  }
  await walk(resolvedRoot, 0);
  return files;
}

function sameName(left, right) {
  if (CASE_INSENSITIVE_FS) return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

function commonDirectorySuffix(webDirectorySegments, relativePath) {
  const parts = normalizedSegments(relativePath).slice(0, -1);
  let score = 0;
  for (let offset = 1; offset <= Math.min(parts.length, webDirectorySegments.length); offset += 1) {
    const localSegment = parts[parts.length - offset];
    const webSegment = webDirectorySegments[webDirectorySegments.length - offset];
    if (!sameName(localSegment, webSegment)) break;
    score += 1;
  }
  return score;
}

/**
 * Resolve one web file to exactly one local file. Ambiguity is reported, not guessed.
 */
function chooseLocalFile(root, webFilePath, files) {
  const mapping = mapWebFilePath(webFilePath);
  const candidates = files.filter(file => sameName(file.name, mapping.localBase));
  if (candidates.length === 0) {
    throw new ResolverError(
      'file_not_found',
      `未在译文目录中找到 ${mapping.localBase}`,
      { expectedFile: mapping.localBase, webFilePath },
      404
    );
  }

  const scored = candidates.map(file => ({
    ...file,
    directoryScore: commonDirectorySuffix(mapping.webDirectorySegments, file.relativePath)
  }));
  const highest = Math.max(...scored.map(file => file.directoryScore));
  const best = scored.filter(file => file.directoryScore === highest);
  if (best.length === 1 && (highest > 0 || scored.length === 1)) {
    const winner = best[0];
    return {
      absolutePath: winner.absolutePath,
      relativePath: winner.relativePath,
      webFilePath: mapping.normalizedWebPath,
      webBase: mapping.webBase,
      mappedBase: mapping.localBase,
      directoryScore: highest
    };
  }

  throw new ResolverError(
    'ambiguous_file',
    `译文目录中有 ${scored.length} 个 ${mapping.localBase} 候选，无法唯一确定`,
    {
      expectedFile: mapping.localBase,
      candidates: scored
        .sort((left, right) => right.directoryScore - left.directoryScore || left.relativePath.localeCompare(right.relativePath))
        .map(file => ({ relativePath: file.relativePath, directoryScore: file.directoryScore }))
    },
    409
  );
}

async function resolveWebFile(root, webFilePath) {
  const files = await scanLocalisationFiles(root);
  return chooseLocalFile(root, webFilePath, files);
}

module.exports = {
  ResolverError,
  mapWebFilePath,
  scanLocalisationFiles,
  chooseLocalFile,
  resolveWebFile
};
