#!/usr/bin/env node
// 有道插件改动前备份。用法（在 DLA 仓库根目录，使用已安装的 Node）：
//   node .\dsh-plugin\有道-API路径\history\backup.mjs
// 脚本从自身位置定位插件，不依赖当前工作目录或盘符。
//
// 将当前插件（排除 history/ 自身、node_modules/、.git/）与已有快照比较；
// 若还没有内容完全一致的快照，就在 history/ 下新建一份完整快照。

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const historyDir = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(historyDir, '..')
const SKIP_TOP_LEVEL = new Set(['history'])
const SKIP_ANYWHERE = new Set(['node_modules', '.git'])

function collectFiles(dir, base = '') {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const rel = base ? `${base}/${entry.name}` : entry.name
    if (!base && SKIP_TOP_LEVEL.has(entry.name)) continue
    if (entry.isDirectory()) {
      if (SKIP_ANYWHERE.has(entry.name)) continue
      files.push(...collectFiles(path.join(dir, entry.name), rel))
    } else if (entry.isFile()) {
      files.push(rel)
    }
  }
  return files
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function signature(dir, files) {
  return files.map((rel) => `${rel}\0${sha256(path.join(dir, rel))}`).join('\n')
}

const pkg = JSON.parse(readFileSync(path.join(pluginDir, 'package.json'), 'utf8'))
if (typeof pkg.version !== 'string' || pkg.version.trim() === '') {
  throw new Error('package.json 缺少 version，无法命名快照')
}
const version = pkg.version.trim()

const currentFiles = collectFiles(pluginDir)
const currentSignature = signature(pluginDir, currentFiles)

const snapshots = readdirSync(historyDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
  .filter((name) => existsSync(path.join(historyDir, name, 'package.json')))

for (const name of snapshots) {
  const dir = path.join(historyDir, name)
  const files = collectFiles(dir)
  if (signature(dir, files) === currentSignature) {
    console.log(`已存在内容完全一致的快照，无需重复备份：${path.relative(pluginDir, dir)}`)
    process.exit(0)
  }
}

let destName = version
let dest = path.join(historyDir, destName)
if (existsSync(dest)) {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
  destName = `${version}-${stamp}`
  dest = path.join(historyDir, destName)
  for (let n = 2; existsSync(dest); n += 1) {
    destName = `${version}-${stamp}-${n}`
    dest = path.join(historyDir, destName)
  }
}

for (const rel of currentFiles) {
  const target = path.join(dest, rel)
  mkdirSync(path.dirname(target), { recursive: true })
  copyFileSync(path.join(pluginDir, rel), target)
}

console.log(`已备份改动前的 ${version}：${path.relative(pluginDir, dest)}（${currentFiles.length} 个文件）`)
