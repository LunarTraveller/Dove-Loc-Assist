#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  buildPairingPayload,
  compareSemver,
  ensureLocalConfig,
  getLocalConfigPath,
  isValidToken,
  readLocalConfig,
  readSharedConfig,
  rotateTokens,
  updateLocalConfig,
  writeChromeLocalConfigJs,
} from '../shared/local-config.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(PROJECT_ROOT, '..', '..')
const GATEWAY_DIR = path.join(PROJECT_ROOT, 'dsh-gateway')
const GATEWAY_PKG_NAME = '@local/paratranz-autofill-gateway'
const GATEWAY_PLUGIN_ID = 'paratranz-autofill-gateway'
const DIST_DIR = path.join(PROJECT_ROOT, 'dist')
const CHROME_LOCAL_CONFIG_PATH = path.join(PROJECT_ROOT, 'chrome-extension', 'src', 'config.local.js')

const LEGACY_TOKEN_SHA256 = new Set([
  'e504f53c3982c53eafd56f3a9c8095739c582806f00247fd1bd07175c8cb5d51',
  '8ab2e7e30adf9853c2d6dbd3f6b78a306944f031b8ea3c6e69b1b77907b5cc5b',
  '1d8698965390141d1a9d65906790cfc8dff8a48f921359bfd333698bfcc6f83b',
])

const FORBIDDEN_PATH_TOKENS = [
  ['C:', '\\Users\\', 'ASUS'].join(''),
  ['C:', '/Users/', 'ASUS'].join(''),
  ['D:', '\\', '软件'].join(''),
  ['D:', '/', '软件'].join(''),
  ['E:', '\\', '群星汉化'].join(''),
  ['E:', '/', '群星汉化'].join(''),
  ['Lunar', 'Traveller', '/Dove-Loc-Assist'].join(''),
]

const CREDENTIAL_PATTERNS = [
  { name: 'github_classic_token', pattern: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { name: 'github_pat', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'api_sk_key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'aws_access_key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private_key_pem', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
]

function parseArgs(argv) {
  const positionals = []
  const flags = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    const eqIndex = arg.indexOf('=')
    if (eqIndex !== -1) {
      flags[arg.slice(2, eqIndex)] = arg.slice(eqIndex + 1)
      continue
    }
    const key = arg.slice(2)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next
      index += 1
    } else {
      flags[key] = true
    }
  }
  return { command: positionals[0] || 'help', rest: positionals.slice(1), flags }
}

function defaultDshProfile(flags) {
  if (typeof flags['dsh-profile'] === 'string') return path.resolve(flags['dsh-profile'])
  if (process.env.PTA_DSH_PROFILE) return path.resolve(process.env.PTA_DSH_PROFILE)
  const desktop = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  if (fs.existsSync(desktop)) return desktop
  return desktop
}

function quoteCmdToken(value) {
  const str = String(value)
  if (str.length === 0) return '""'
  if (!/[\s"&|<>^()]/.test(str)) return str
  return `"${str.replace(/"/g, '""')}"`
}

function isWinCmdShim(executable) {
  return /\.(cmd|bat)$/i.test(executable)
}

function spawnCommand(executable, args = [], options = {}) {
  if (process.platform === 'win32' && isWinCmdShim(executable)) {
    const comspec = process.env.ComSpec || 'cmd.exe'
    const cmdLine = [executable, ...args].map(quoteCmdToken).join(' ')
    return spawnSync(comspec, ['/d', '/s', '/c', `"${cmdLine}"`], {
      ...options,
      shell: false,
      windowsVerbatimArguments: true,
    })
  }
  return spawnSync(executable, args, { ...options, shell: false })
}

function resolveWindowsCandidates(cmd) {
  const where = spawnSync('where.exe', [cmd], { encoding: 'utf8', stdio: 'pipe', shell: false })
  if (where.error || where.status !== 0 || !where.stdout) return []
  return where.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

function findCommand(candidates) {
  for (const cmd of candidates) {
    const targets = process.platform === 'win32' ? resolveWindowsCandidates(cmd) : [cmd]
    for (const target of targets) {
      const check = spawnCommand(target, ['--version'], { encoding: 'utf8', stdio: 'pipe' })
      if (!check.error && check.status === 0) {
        return { command: target, version: (check.stdout || check.stderr || '').trim().split(/\r?\n/)[0] }
      }
    }
  }
  return null
}

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return null
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = `${filePath}.bak-${stamp}`
  fs.copyFileSync(filePath, backupPath)
  return backupPath
}

function yamlQuote(value) {
  return JSON.stringify(String(value))
}

function extractInlineConfigBlock(text, pluginId) {
  const lines = text.split(/\r?\n/)
  let start = -1
  let end = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (new RegExp(`^-\\s+id:\\s*${pluginId}\\s*$`).test(lines[i])) {
      start = i
      end = lines.length
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^-\s+/.test(lines[j])) {
          end = j
          break
        }
      }
      break
    }
  }
  return { lines, start, end }
}

function buildCordisBlock(pluginId, pluginName, configEntries) {
  const block = [
    `- id: ${pluginId}`,
    `  name: '${pluginName}'`,
  ]
  const keys = Object.keys(configEntries).filter(key => configEntries[key] !== undefined && configEntries[key] !== '')
  if (keys.length === 0) {
    block.push('  config: {}')
  } else {
    block.push('  config:')
    for (const key of keys) {
      block.push(`    ${key}: ${yamlQuote(configEntries[key])}`)
    }
  }
  return block
}

export function upsertCordisPatch(existingText, pluginId, pluginName, configPatch) {
  const normalized = existingText.replace(/\r\n/g, '\n')
  const { lines, start, end } = extractInlineConfigBlock(normalized, pluginId)
  const mergedConfig = {}

  if (start !== -1) {
    let inConfig = false
    for (let i = start + 1; i < end; i += 1) {
      const line = lines[i]
      if (/^\s{2}config:\s*\{\s*\}\s*$/.test(line)) {
        inConfig = false
        continue
      }
      if (/^\s{2}config:\s*$/.test(line)) {
        inConfig = true
        continue
      }
      if (/^\s{2}[A-Za-z0-9_-]+:/.test(line)) {
        inConfig = false
        continue
      }
      if (inConfig) {
        const kv = line.match(/^\s{4}([A-Za-z0-9_-]+):\s*(.*)$/)
        if (kv) {
          let val = kv[2].trim()
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            try {
              val = val.startsWith('"') ? JSON.parse(val) : val.slice(1, -1).replace(/''/g, "'")
            } catch { /* keep raw */ }
          }
          mergedConfig[kv[1]] = val
        }
      }
    }
  }

  for (const [key, value] of Object.entries(configPatch || {})) {
    if (value !== undefined && value !== '') mergedConfig[key] = value
  }

  const nextBlock = buildCordisBlock(pluginId, pluginName, mergedConfig)
  if (start === -1) {
    const trimmed = normalized.trimEnd()
    return (trimmed ? `${trimmed}\n` : '') + nextBlock.join('\n') + '\n'
  }
  const before = lines.slice(0, start)
  const after = lines.slice(end)
  return [...before, ...nextBlock, ...after].join('\n').replace(/\n*$/, '\n')
}

function inspectGatewayLink(profileDir, gatewaySrc = GATEWAY_DIR) {
  const pkgPath = path.join(profileDir, 'package.json')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const nmLinkPath = path.join(profileDir, 'node_modules', '@local', 'paratranz-autofill-gateway')
  const result = {
    profileDir,
    profileExists: fs.existsSync(profileDir),
    packageJsonExists: fs.existsSync(pkgPath),
    dependencyEntry: null,
    dependencyMatches: false,
    cordisPatchExists: fs.existsSync(patchPath),
    cordisEntryPresent: false,
    linkPath: nmLinkPath,
    linkState: 'missing', // 'linked' | 'stale_link' | 'copied_warning' | 'missing'
    resolvedTarget: null,
    expectedTarget: path.resolve(gatewaySrc),
    warnings: [],
  }

  if (!result.profileExists) {
    result.warnings.push(`DSH profile 目录不存在：${profileDir}`)
    return result
  }

  if (result.packageJsonExists) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const dep = pkg?.dependencies?.[GATEWAY_PKG_NAME] ?? null
      result.dependencyEntry = dep
      if (typeof dep === 'string' && dep.startsWith('link:')) {
        const depTarget = path.resolve(dep.slice('link:'.length))
        result.dependencyMatches = sameRealOrResolved(depTarget, result.expectedTarget)
        if (!result.dependencyMatches) {
          result.warnings.push(`package.json 的 link 目标指向旧目录：${depTarget}`)
        }
      } else if (dep) {
        result.warnings.push(`package.json 未使用 link: 挂载网关（当前为 ${dep}），可能导致相对配置与资料路径失效`)
      }
    } catch (error) {
      result.warnings.push(`无法解析 ${pkgPath}：${error.message}`)
    }
  }

  if (result.cordisPatchExists) {
    const patchText = fs.readFileSync(patchPath, 'utf8')
    result.cordisEntryPresent = new RegExp(`^-\\s+id:\\s*${GATEWAY_PLUGIN_ID}\\s*$`, 'm').test(patchText)
  }

  try {
    const stat = fs.lstatSync(nmLinkPath)
    if (stat.isSymbolicLink()) {
      const resolved = fs.realpathSync(nmLinkPath)
      result.resolvedTarget = resolved
      if (sameRealOrResolved(resolved, result.expectedTarget)) {
        result.linkState = 'linked'
      } else {
        result.linkState = 'stale_link'
        result.warnings.push(`node_modules 中的网关链接指向其他目录：${resolved}（期望：${result.expectedTarget}）`)
      }
    } else if (stat.isDirectory()) {
      result.linkState = 'copied_warning'
      result.warnings.push(`检测到 node_modules 中的网关是普通复制目录而非符号链接/联接：${nmLinkPath}。请勿复制安装，否则相对配置 shared/config.json 会失效。`)
    }
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      result.warnings.push(`检查网关链接失败：${error.message}`)
    }
  }

  return result
}

function sameRealOrResolved(a, b) {
  let left = path.resolve(a)
  let right = path.resolve(b)
  try { left = fs.realpathSync(left) } catch { /* keep resolved */ }
  try { right = fs.realpathSync(right) } catch { /* keep resolved */ }
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return left.toLowerCase() === right.toLowerCase()
  }
  return left === right
}

function runLinkGateway(options = {}) {
  const profileDir = options.profileDir
  const gatewaySrc = path.resolve(options.gatewaySrc || GATEWAY_DIR)
  const dryRun = Boolean(options.dryRun)
  const repair = Boolean(options.repair)
  const dataRepoPath = options.dataRepoPath || ''
  const hunyuanDir = options.hunyuanDir || ''

  const actions = []
  const warnings = []
  const before = inspectGatewayLink(profileDir, gatewaySrc)

  if (!before.profileExists) {
    return {
      ok: false,
      error: 'profile_not_found',
      message: `未找到 DSH profile 目录：${profileDir}`,
      actions,
      warnings: before.warnings,
      status: before,
    }
  }

  const pkgPath = path.join(profileDir, 'package.json')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const nmLocalDir = path.join(profileDir, 'node_modules', '@local')
  const nmLinkPath = path.join(nmLocalDir, 'paratranz-autofill-gateway')

  // Guard before mutating package.json / cordis.patch.yml or creating backups
  if (before.linkState === 'copied_warning') {
    const msg = `拒绝覆盖普通复制目录：${nmLinkPath}。请先手动移除该复制目录，再重新运行 link-gateway --repair。`
    warnings.push(msg)
    return {
      ok: false,
      error: 'copied_directory_conflict',
      message: msg,
      actions,
      warnings: [...new Set([...warnings, ...before.warnings])],
      status: before,
      dryRun,
    }
  }

  // 1. Update package.json dependencies with link:<abs-path>
  let pkg = { name: path.basename(profileDir), private: true, dependencies: {} }
  if (fs.existsSync(pkgPath)) {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  }
  pkg.dependencies = pkg.dependencies || {}
  const desiredDep = `link:${gatewaySrc}`
  if (pkg.dependencies[GATEWAY_PKG_NAME] !== desiredDep) {
    pkg.dependencies[GATEWAY_PKG_NAME] = desiredDep
    actions.push(`update ${pkgPath} -> "${GATEWAY_PKG_NAME}": "${desiredDep}"`)
    if (!dryRun) {
      if (fs.existsSync(pkgPath)) backupFile(pkgPath)
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    }
  }

  // 2. Update cordis.patch.yml with plugin config (only explicit non-empty fields)
  const configPatch = {}
  if (dataRepoPath) configPatch.workspaceRoot = path.resolve(dataRepoPath)
  if (hunyuanDir) configPatch.hunyuanDir = path.resolve(hunyuanDir)
  const prevPatch = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : ''
  const nextPatch = upsertCordisPatch(prevPatch, GATEWAY_PLUGIN_ID, GATEWAY_PKG_NAME, configPatch)
  if (nextPatch !== prevPatch) {
    actions.push(`update ${patchPath} (id: ${GATEWAY_PLUGIN_ID})`)
    if (!dryRun) {
      if (fs.existsSync(patchPath)) backupFile(patchPath)
      fs.writeFileSync(patchPath, nextPatch, 'utf8')
    }
  }

  // 3. Create or repair symlink / junction
  if (before.linkState === 'missing' || (before.linkState === 'stale_link' && repair)) {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    actions.push(`${before.linkState === 'stale_link' ? 'relink' : 'link'} ${nmLinkPath} -> ${gatewaySrc} (${linkType})`)
    if (!dryRun) {
      fs.mkdirSync(nmLocalDir, { recursive: true })
      if (before.linkState === 'stale_link') fs.unlinkSync(nmLinkPath)
      fs.symlinkSync(gatewaySrc, nmLinkPath, linkType)
    }
  } else if (before.linkState === 'stale_link' && !repair) {
    warnings.push(`链接指向旧目录 ${before.resolvedTarget}；请加 --repair 修复。`)
  }

  const after = dryRun ? before : inspectGatewayLink(profileDir, gatewaySrc)
  const allWarnings = [...new Set([...warnings, ...after.warnings])]
  const ok = dryRun ? before.linkState !== 'copied_warning' : after.linkState === 'linked' && after.dependencyMatches

  return { ok, actions, warnings: allWarnings, status: after, dryRun }
}

function inspectDataRepoDir(dataRepoPath, minDataVersion) {
  const result = {
    configured: Boolean(dataRepoPath),
    path: dataRepoPath || '',
    exists: false,
    manifest: null,
    dataVersion: null,
    minDataVersion: minDataVersion || '1.0.0',
    versionOk: null,
    isGitRepo: false,
    files: {
      rules: false,
      glossary: false,
      confirmedMemory: false,
      translationMemory: false,
      existingLoc: false,
      vanillaLoc: false,
      manifest: false,
    },
    warnings: [],
    errors: [],
  }
  if (!dataRepoPath) {
    result.warnings.push('尚未配置独立资料仓库路径（可通过 pta-cli setup --data-repo <路径> 设置）')
    return result
  }
  const abs = path.resolve(dataRepoPath)
  result.path = abs
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    result.errors.push(`资料仓库目录不存在或不可访问：${abs}`)
    return result
  }
  result.exists = true
  result.isGitRepo = fs.existsSync(path.join(abs, '.git'))

  const manifestPath = path.join(abs, 'data-manifest.json')
  result.files.manifest = fs.existsSync(manifestPath)
  result.files.rules = fs.existsSync(path.join(abs, '翻译规范.txt'))
  result.files.glossary = fs.existsSync(path.join(abs, '术语本.json'))
  result.files.confirmedMemory = fs.existsSync(path.join(abs, '翻译记忆', '已确认译法.jsonl'))
  result.files.translationMemory = fs.existsSync(path.join(abs, '翻译记忆', '翻译记忆.jsonl'))
  result.files.existingLoc = fs.existsSync(path.join(abs, '汉化参考', '已有汉化'))
  result.files.vanillaLoc = fs.existsSync(path.join(abs, '汉化参考', '原版汉化'))

  if (!result.files.rules) {
    result.errors.push(`缺少必需文件：${path.join(abs, '翻译规范.txt')}`)
  }
  if (!result.files.glossary) {
    result.warnings.push('未找到术语本.json（可选，但建议配置）')
  }
  if (result.files.manifest) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      result.manifest = manifest
      result.dataVersion = manifest.dataVersion || null
      if (result.dataVersion) {
        const cmp = compareSemver(result.dataVersion, result.minDataVersion)
        result.versionOk = cmp === null ? null : cmp >= 0
        if (cmp !== null && cmp < 0) {
          result.errors.push(`资料版本过旧：当前 ${result.dataVersion} < 最低要求 ${result.minDataVersion}`)
        }
      } else {
        result.warnings.push('data-manifest.json 缺少 dataVersion 字段')
      }
    } catch (error) {
      result.warnings.push(`data-manifest.json 解析失败：${error.message}`)
    }
  } else {
    result.warnings.push('缺少 data-manifest.json（建议添加以追踪资料版本）')
  }
  return result
}

function probeHealthHttp({ host, port, token, protocolVersion, clientVersion, timeoutMs = 1500 }) {
  return new Promise(resolve => {
    const req = http.request({
      host,
      port,
      path: '/health',
      method: 'GET',
      timeout: timeoutMs,
      headers: {
        ...(token ? { 'X-PTA-Token': token } : {}),
        'X-PTA-Protocol': String(protocolVersion),
        'X-PTA-Client-Version': String(clientVersion),
      },
    }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(body) } catch { /* leave null */ }
        resolve({
          reachable: true,
          httpStatus: res.statusCode,
          headerProtocol: res.headers['x-pta-protocol'] || null,
          headerVersion: res.headers['x-pta-version'] || null,
          body: json,
        })
      })
    })
    req.on('timeout', () => {
      req.destroy()
      resolve({ reachable: false, error: 'timeout' })
    })
    req.on('error', error => {
      resolve({ reachable: false, error: error.code || error.message })
    })
    req.end()
  })
}

function extractChromeLocalConfig(filePath = CHROME_LOCAL_CONFIG_PATH) {
  if (!fs.existsSync(filePath)) return null
  const text = fs.readFileSync(filePath, 'utf8')
  const match = text.match(/PTA2_LOCAL_CONFIG\s*=\s*(\{[\s\S]*\});/)
  if (!match) return { parseError: true }
  try {
    return JSON.parse(match[1])
  } catch {
    return { parseError: true }
  }
}

async function runDoctor(flags = {}) {
  const shared = readSharedConfig()
  const localConfigPath = getLocalConfigPath()
  const localConfig = readLocalConfig({ filePath: localConfigPath, sharedConfig: shared })
  const dataRepoPath = (typeof flags['data-repo'] === 'string' && flags['data-repo'])
    || process.env.PTA_DATA_REPO
    || localConfig?.dataRepoPath
    || ''
  const profileDir = defaultDshProfile(flags)
  const pythonInfo = findCommand(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])

  const report = {
    version: shared.version,
    protocolVersion: shared.protocolVersion,
    platform: process.platform,
    toolchain: {
      node: process.version,
      python: pythonInfo ? pythonInfo.version : null,
    },
    sharedConfig: {
      version: shared.version,
      protocolVersion: shared.protocolVersion,
      requiredDshEngine: shared.requiredDshEngine,
      gitTokensEmpty: !shared.vscodeBridge?.token && !shared.dshGateway?.token,
    },
    localConfig: {
      path: localConfigPath,
      exists: Boolean(localConfig),
      modeOctal: null,
      vscodeTokenValid: false,
      dshTokenValid: false,
      tokensDistinct: false,
      dataSync: localConfig?.dataSync || null,
    },
    chromeLocalConfig: {
      path: CHROME_LOCAL_CONFIG_PATH,
      exists: fs.existsSync(CHROME_LOCAL_CONFIG_PATH),
      parityOk: false,
    },
    dataRepo: inspectDataRepoDir(dataRepoPath, shared.minDataVersion),
    dshGatewayLink: inspectGatewayLink(profileDir),
    services: {
      vscodeBridge: null,
      dshGateway: null,
    },
    errors: [],
    warnings: [],
  }

  if (!report.sharedConfig.gitTokensEmpty) {
    report.errors.push('shared/config.json 仍包含非空静态令牌')
  }

  if (!localConfig) {
    report.errors.push(`本机配置文件缺失：${localConfigPath}（请运行 node scripts/pta-cli.mjs setup）`)
  } else {
    if (process.platform !== 'win32') {
      try {
        const mode = fs.statSync(localConfigPath).mode & 0o777
        report.localConfig.modeOctal = '0' + mode.toString(8)
        if ((mode & 0o077) !== 0) {
          report.warnings.push(`local-config.json 权限过宽（${report.localConfig.modeOctal}），建议 chmod 600`)
        }
      } catch { /* ignore */ }
    }
    report.localConfig.vscodeTokenValid = isValidToken(localConfig.vscodeBridge.token)
    report.localConfig.dshTokenValid = isValidToken(localConfig.dshGateway.token)
    report.localConfig.tokensDistinct = localConfig.vscodeBridge.token !== localConfig.dshGateway.token
    if (!report.localConfig.vscodeTokenValid || !report.localConfig.dshTokenValid || !report.localConfig.tokensDistinct) {
      report.errors.push('local-config.json 令牌缺失、格式无效或两端相同')
    }
    if (localConfig.dataSync?.lastPullStatus === 'failed') {
      report.warnings.push(`最近一次资料拉取失败：${localConfig.dataSync.lastPullError || '未知错误'}（${localConfig.dataSync.lastPullAt || '时间未知'}）`)
    }

    const chromeLocal = extractChromeLocalConfig()
    if (!chromeLocal) {
      report.warnings.push(`缺少 ${CHROME_LOCAL_CONFIG_PATH}（可运行 setup 生成，或在 Chrome 面板粘贴配对配置）`)
    } else if (chromeLocal.parseError) {
      report.errors.push(`无法解析 ${CHROME_LOCAL_CONFIG_PATH}`)
    } else {
      const ok = chromeLocal.vscode?.token === localConfig.vscodeBridge.token
        && chromeLocal.dsh?.token === localConfig.dshGateway.token
      report.chromeLocalConfig.parityOk = ok
      if (!ok) {
        report.errors.push('chrome-extension/src/config.local.js 与 local-config.json 令牌不一致（请重跑 setup）')
      }
    }

    if (flags['skip-probes']) {
      report.services.vscodeBridge = { skipped: true }
      report.services.dshGateway = { skipped: true }
    } else {
      const [vsProbe, dshProbe] = await Promise.all([
        probeHealthHttp({
          host: localConfig.vscodeBridge.host,
          port: localConfig.vscodeBridge.port,
          token: localConfig.vscodeBridge.token,
          protocolVersion: shared.protocolVersion,
          clientVersion: shared.version,
        }),
        probeHealthHttp({
          host: localConfig.dshGateway.host,
          port: localConfig.dshGateway.port,
          token: localConfig.dshGateway.token,
          protocolVersion: shared.protocolVersion,
          clientVersion: shared.version,
        }),
      ])
      report.services.vscodeBridge = vsProbe
      report.services.dshGateway = dshProbe

      if (!vsProbe.reachable) {
        report.warnings.push(`VS Code 桥接当前未连接（${localConfig.vscodeBridge.host}:${localConfig.vscodeBridge.port}：${vsProbe.error}）`)
      } else if (vsProbe.httpStatus === 426) {
        report.errors.push('VS Code 桥接协议版本不兼容（HTTP 426）')
      } else if (vsProbe.httpStatus !== 200) {
        report.errors.push(`VS Code 桥接 /health 返回 HTTP ${vsProbe.httpStatus}`)
      }

      if (!dshProbe.reachable) {
        report.warnings.push(`DSH 网关当前未连接（${localConfig.dshGateway.host}:${localConfig.dshGateway.port}：${dshProbe.error}）`)
      } else if (dshProbe.httpStatus === 426) {
        report.errors.push('DSH 网关协议版本不兼容（HTTP 426）')
      } else if (dshProbe.httpStatus !== 200) {
        report.errors.push(`DSH 网关 /health 返回 HTTP ${dshProbe.httpStatus}`)
      } else if (dshProbe.body) {
        if (dshProbe.body.dataStatus && dshProbe.body.dataStatus !== 'ready') {
          report.warnings.push(`DSH 网关报告资料状态非就绪：${dshProbe.body.dataStatus}`)
        }
        if (dshProbe.body.installMode === 'copied_warning') {
          report.warnings.push('DSH 网关报告当前为复制安装而非目录链接（installMode: copied_warning）')
        }
      }
    }
  }

  report.errors.push(...report.dataRepo.errors)
  report.warnings.push(...report.dataRepo.warnings)
  report.warnings.push(...report.dshGatewayLink.warnings)

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`=== ParaTranz-autofill-2.0 doctor (v${report.version}, protocol v${report.protocolVersion}, ${report.platform}) ===`)
    console.log(`Node: ${report.toolchain.node} | Python: ${report.toolchain.python || '未检测到'}`)
    console.log(`local-config.json: ${report.localConfig.exists ? 'OK' : 'MISSING'} (${report.localConfig.path})${report.localConfig.modeOctal ? ` mode=${report.localConfig.modeOctal}` : ''}`)
    console.log(`config.local.js: ${report.chromeLocalConfig.exists ? (report.chromeLocalConfig.parityOk ? 'OK (tokens match)' : 'MISMATCH') : 'MISSING'}`)
    console.log(`资料仓库: ${report.dataRepo.configured ? `${report.dataRepo.path} (version=${report.dataRepo.dataVersion || 'none'}, rules=${report.dataRepo.files.rules})` : '未配置'}`)
    console.log(`DSH 网关链接: ${report.dshGatewayLink.linkState} (${report.dshGatewayLink.profileDir})`)
    console.log(`VS Code 桥接探测: ${report.services.vscodeBridge?.skipped ? 'skipped' : (report.services.vscodeBridge?.reachable ? `HTTP ${report.services.vscodeBridge.httpStatus}` : `离线 (${report.services.vscodeBridge?.error})`)}`)
    console.log(`DSH 网关探测: ${report.services.dshGateway?.skipped ? 'skipped' : (report.services.dshGateway?.reachable ? `HTTP ${report.services.dshGateway.httpStatus}` : `离线 (${report.services.dshGateway?.error})`)}`)
    if (report.errors.length) {
      console.log('\n错误：')
      for (const err of report.errors) console.log(`  [ERR] ${err}`)
    }
    if (report.warnings.length) {
      console.log('\n提示/警告：')
      for (const warn of report.warnings) console.log(`  [WARN] ${warn}`)
    }
  }

  return report.errors.length === 0 ? 0 : 1
}

function runGitPull(cwd) {
  if (!fs.existsSync(path.join(cwd, '.git'))) {
    return { ok: false, error: `目录不是 Git 仓库：${cwd}` }
  }
  const res = spawnSync('git', ['-C', cwd, 'pull', '--ff-only'], { encoding: 'utf8', stdio: 'pipe' })
  if (res.error) return { ok: false, error: res.error.message }
  if (res.status !== 0) {
    return { ok: false, error: (res.stderr || res.stdout || `git exit ${res.status}`).trim() }
  }
  return { ok: true, output: (res.stdout || '').trim() }
}

function writeDistSha256Sums() {
  const shared = readSharedConfig()
  const targets = [
    `paratranz-autofill-bridge-${shared.version}.vsix`,
    'paratranz-autofill-2.0-chrome.zip',
  ]
  const lines = []
  for (const name of targets) {
    const filePath = path.join(DIST_DIR, name)
    if (!fs.existsSync(filePath)) continue
    const digest = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase()
    lines.push(`${digest}  ${name}`)
  }
  const outPath = path.join(DIST_DIR, 'SHA256SUMS.txt')
  fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8')
  return outPath
}

function installVsixIfAvailable(vsixPath, dryRun = false) {
  const codeCmd = findCommand(process.platform === 'win32' ? ['code.cmd', 'code'] : ['code'])
  if (!codeCmd) return { installed: false, reason: '未在 PATH 中找到 VS Code CLI (code)' }
  if (!fs.existsSync(vsixPath)) return { installed: false, reason: `未找到 VSIX：${vsixPath}` }
  if (dryRun) {
    return { installed: false, dryRun: true, command: `${codeCmd.command} --install-extension "${vsixPath}" --force` }
  }
  const res = spawnCommand(codeCmd.command, ['--install-extension', vsixPath, '--force'], {
    encoding: 'utf8',
    stdio: 'pipe',
  })
  if (res.error || res.status !== 0) {
    return { installed: false, reason: (res.stderr || res.stdout || res.error?.message || `exit ${res.status}`).trim() }
  }
  return { installed: true, output: (res.stdout || '').trim() }
}

function printHumanChecklist(step) {
  console.log(`\n[需人工完成的步骤 · ${step}]`)
  console.log('  1. Chrome 打开 chrome://extensions，开启“开发者模式”，首次加载或点击“重新加载” chrome-plugin/paratranz-autofill-2.0/chrome-extension/。')
  console.log('  2. 刷新已打开的 ParaTranz 词条标签页，确认面板版本与模式按钮正常。')
  console.log('  3. VS Code 重新加载窗口（Developer: Reload Window），信任工作区并在文档模式选择译文根目录。')
  console.log('  4. 在 DSH 中确认已启用 @local/paratranz-autofill-gateway；如需热更新，重载或重启 DSH。')
  console.log('  5. 若使用 API 模式，首次缺凭据时点击面板黄色提示链接，在本机设置页填写有道智云 appKey/appSecret。')
}

function shouldExcludeFromPublic(relPosix, includeDist) {
  const parts = relPosix.split('/')
  const base = parts[parts.length - 1]
  if (parts.includes('node_modules') || parts.includes('.tmp') || parts.includes('__pycache__') || parts.includes('验证截图')) {
    return true
  }
  if (base === '.DS_Store' || base === 'Thumbs.db' || base === 'Desktop.ini' || base === 'config.local.js' || base === 'local-config.json') {
    return true
  }
  if (base.endsWith('.log') || base.endsWith('.pyc') || base.endsWith('.pem') || base.endsWith('.key')) {
    return true
  }
  if (base === '.env' || base.startsWith('.env.') || base.startsWith('.credentials')) {
    return true
  }
  if (relPosix === 'chrome-plugin/paratranz-autofill-2.0/验证记录.md') {
    return true
  }
  if (!includeDist && parts[0] === 'chrome-plugin' && parts[1] === 'paratranz-autofill-2.0' && parts[2] === 'dist') {
    return true
  }
  return false
}

function collectPublicFiles(includeDist) {
  const files = []
  const licensePath = path.join(REPO_ROOT, 'LICENSE')
  if (fs.existsSync(licensePath)) {
    files.push({ src: licensePath, rel: 'LICENSE' })
  }

  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(REPO_ROOT, full).split(path.sep).join('/')
      if (shouldExcludeFromPublic(rel, includeDist)) continue
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        files.push({ src: full, rel })
      }
    }
  }
  walk(PROJECT_ROOT)
  files.sort((a, b) => a.rel.localeCompare(b.rel))
  return files
}

function scanTextForLeaks(relPath, text) {
  const findings = []
  const lower = text.toLowerCase()

  // 1. Check known forbidden personal paths / private repo URL
  for (const token of FORBIDDEN_PATH_TOKENS) {
    if (lower.includes(token.toLowerCase())) {
      findings.push(`${relPath}: 包含敏感路径或私有仓库引用 (${token})`)
    }
  }

  // 2. Check credential patterns
  for (const rule of CREDENTIAL_PATTERNS) {
    if (rule.pattern.test(text)) {
      findings.push(`${relPath}: 命中疑似凭据模式 (${rule.name})`)
    }
  }

  // 3. Check SHA-256 of any 48-hex literal against legacy static tokens
  const hexMatches = text.match(/\b[0-9a-f]{48}\b/gi) || []
  for (const candidate of new Set(hexMatches.map(m => m.toLowerCase()))) {
    const digest = crypto.createHash('sha256').update(candidate).digest('hex')
    if (LEGACY_TOKEN_SHA256.has(digest)) {
      findings.push(`${relPath}: 命中已废弃的静态本机令牌`)
    }
  }

  // 4. Enforce empty token fields in public shared/config.json and chrome-extension/src/config.js
  if (relPath.endsWith('shared/config.json')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed?.vscodeBridge?.token || parsed?.dshGateway?.token) {
        findings.push(`${relPath}: 公开 shared/config.json 中的 token 必须为空字符串`)
      }
    } catch {
      findings.push(`${relPath}: JSON 解析失败`)
    }
  }
  if (relPath.endsWith('chrome-extension/src/config.js')) {
    if (/token\s*:\s*['"][^'"]+['"]/.test(text)) {
      findings.push(`${relPath}: 公开 src/config.js 中的 token 必须为空字符串`)
    }
  }

  return findings
}

export function scanExportDirectory(targetDir) {
  const findings = []
  const textExts = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.yml', '.yaml', '.py', '.html', '.css', '.svg', '.xml'])
  const forbiddenNames = new Set(['config.local.js', 'local-config.json', 'youdao-file-job.json', '.env'])

  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(targetDir, full).split(path.sep).join('/')
      if (entry.name === '.git') continue
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (forbiddenNames.has(entry.name) || entry.name.startsWith('.env.') || entry.name.endsWith('.pyc') || entry.name.endsWith('.pem') || entry.name.endsWith('.key')) {
        findings.push(`${rel}: 发现禁止公开的文件`)
        continue
      }
      const ext = path.extname(entry.name).toLowerCase()
      if (ext === '.zip' || ext === '.vsix') {
        const py = findCommand(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])
        if (!py) {
          findings.push(`${rel}: 无法扫描压缩包（未找到 Python）`)
          continue
        }
        const script = [
          'import zipfile, sys, json',
          'out = []',
          'with zipfile.ZipFile(sys.argv[1]) as z:',
          '  for n in z.namelist():',
          '    if n.endswith("/"):',
          '      continue',
          '    data = z.read(n)',
          '    out.append((n, data.decode("utf-8", "ignore")))',
          'print(json.dumps(out))',
        ].join('\n')
        const res = spawnSync(py.command, ['-c', script, full], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 })
        if (res.status !== 0) {
          findings.push(`${rel}: 读取压缩包失败`)
          continue
        }
        for (const [member, content] of JSON.parse(res.stdout)) {
          if (member.endsWith('config.local.js') || member.endsWith('.pyc')) {
            findings.push(`${rel}!${member}: 压缩包内包含禁止公开的文件`)
          }
          findings.push(...scanTextForLeaks(`${rel}!${member}`, content))
        }
        continue
      }
      if (textExts.has(ext) || entry.name === 'LICENSE' || entry.name === '.gitignore' || entry.name === '.gitattributes') {
        const content = fs.readFileSync(full, 'utf8')
        findings.push(...scanTextForLeaks(rel, content))
      }
    }
  }
  walk(targetDir)
  return findings
}

function runExportPublic(flags) {
  const outArg = flags.out
  const dryRun = Boolean(flags['dry-run'])
  const includeDist = Boolean(flags['include-dist'])
  const initGit = Boolean(flags['init-git'])
  const files = collectPublicFiles(includeDist)

  // Always scan source files first even on dry-run
  const textExts = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.yml', '.yaml', '.py', '.html', '.css', '.svg', '.xml'])
  const preFindings = []
  for (const item of files) {
    const ext = path.extname(item.rel).toLowerCase()
    if (textExts.has(ext) || item.rel === 'LICENSE' || item.rel.endsWith('.gitignore')) {
      preFindings.push(...scanTextForLeaks(item.rel, fs.readFileSync(item.src, 'utf8')))
    }
  }

  if (dryRun) {
    console.log(`[dry-run] 计划导出 ${files.length} 个公开文件（includeDist=${includeDist}）`)
    for (const item of files) console.log(`  ${item.rel}`)
    if (preFindings.length) {
      console.error('\n隐私/密钥扫描失败：')
      for (const f of preFindings) console.error(`  [LEAK] ${f}`)
      return 1
    }
    console.log('[dry-run] 隐私/密钥扫描通过（0 命中）。')
    return 0
  }

  if (typeof outArg !== 'string' || !outArg.trim()) {
    console.error('缺少必需参数：--out <输出目录>')
    return 2
  }
  if (preFindings.length) {
    console.error('导出中止：源文件隐私/密钥扫描未通过：')
    for (const f of preFindings) console.error(`  [LEAK] ${f}`)
    return 1
  }

  const outDir = path.resolve(outArg)
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0 && !flags.force) {
    console.error(`输出目录非空：${outDir}（如需继续请使用空目录或加 --force）`)
    return 1
  }
  fs.mkdirSync(outDir, { recursive: true })
  for (const item of files) {
    const dest = path.join(outDir, item.rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(item.src, dest)
  }

  const postFindings = scanExportDirectory(outDir)
  if (postFindings.length) {
    console.error('导出后复扫失败：')
    for (const f of postFindings) console.error(`  [LEAK] ${f}`)
    return 1
  }

  if (initGit) {
    const gitRes = spawnSync('git', ['init', '-b', 'main', outDir], { encoding: 'utf8' })
    if (gitRes.status !== 0) {
      spawnSync('git', ['init', outDir], { encoding: 'utf8' })
    }
  }

  console.log(`已导出 ${files.length} 个公开文件到 ${outDir}，隐私/密钥扫描通过（0 命中）。`)
  if (initGit) {
    console.log('已初始化干净的 Git 仓库（无历史提交）。请人工检查后自行添加提交与远端。')
  }
  return 0
}

function printHelp() {
  console.log(`ParaTranz-autofill-2.0 CLI (pta-cli.mjs)

用法：node scripts/pta-cli.mjs <command> [options]

命令：
  setup         初始化本机配置、生成 config.local.js、链接 DSH 网关、尝试安装 VSIX
                选项: --data-repo <path> --dsh-profile <path> --hunyuan-dir <path>
                      --rotate-tokens --skip-vsix --skip-dsh --dry-run
  link-gateway  幂等链接网关到 DSH profile 并写入 cordis.patch.yml（拒绝覆盖复制目录）
                选项: --dsh-profile <path> --data-repo <path> --hunyuan-dir <path>
                      --repair --dry-run
  update        统一更新：git pull 代码与资料仓（强制记录失败状态）、重打产物、装 VSIX、doctor
                选项: --code-repo <path> --data-repo <path> --dsh-profile <path>
                      --skip-pull --skip-code-pull --skip-build --skip-vsix --skip-doctor
  doctor        检查环境、令牌一致性、资料仓库、网关链接与 17654/17655 /health
                选项: --json --dsh-profile <path> --data-repo <path> --skip-probes
  pairing       输出供 Chrome 面板粘贴的本机配对 JSON
                选项: --json
  export-public 按公开白名单导出干净代码树并执行严格隐私/密钥扫描
                选项: --out <dir> --dry-run --init-git --include-dist --force`)
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2))
  const shared = readSharedConfig()

  switch (command) {
    case 'help':
    case '--help':
    case '-h': {
      printHelp()
      return 0
    }
    case 'setup': {
      const dryRun = Boolean(flags['dry-run'])
      const dataRepoArg = typeof flags['data-repo'] === 'string' ? path.resolve(flags['data-repo']) : ''
      const hunyuanArg = typeof flags['hunyuan-dir'] === 'string' ? path.resolve(flags['hunyuan-dir']) : ''
      const localConfigPath = getLocalConfigPath()

      let localConfig
      if (dryRun) {
        localConfig = readLocalConfig({ filePath: localConfigPath, sharedConfig: shared })
        console.log(`[dry-run] local-config.json: ${localConfigPath} (${localConfig ? '已存在' : '将新建'})`)
        console.log(`[dry-run] 将写入 ${CHROME_LOCAL_CONFIG_PATH}`)
      } else {
        const ensured = ensureLocalConfig({ filePath: localConfigPath, sharedConfig: shared })
        localConfig = ensured.config
        if (flags['rotate-tokens']) {
          localConfig = rotateTokens({ filePath: localConfigPath, sharedConfig: shared }).config
          console.log(`已轮换本机令牌：${localConfigPath}`)
        } else {
          console.log(`${ensured.created ? '已创建' : '已复用'}本机配置：${localConfigPath}`)
        }
        if (dataRepoArg || hunyuanArg) {
          localConfig = updateLocalConfig({
            ...(dataRepoArg ? { dataRepoPath: dataRepoArg } : {}),
            ...(hunyuanArg ? { hunyuanDir: hunyuanArg } : {}),
          }, { filePath: localConfigPath, sharedConfig: shared }).config
        }
        const chromePath = writeChromeLocalConfigJs(localConfig, CHROME_LOCAL_CONFIG_PATH)
        console.log(`已生成 Chrome 本机配置（gitignored）：${chromePath}`)
      }

      if (!flags['skip-dsh']) {
        const profileDir = defaultDshProfile(flags)
        const linkRes = runLinkGateway({
          profileDir,
          dataRepoPath: dataRepoArg || localConfig?.dataRepoPath || '',
          hunyuanDir: hunyuanArg || localConfig?.hunyuanDir || '',
          repair: true,
          dryRun,
        })
        for (const a of linkRes.actions) console.log(`  [dsh] ${a}`)
        for (const w of linkRes.warnings) console.log(`  [WARN] ${w}`)
        if (!linkRes.ok && !dryRun) {
          console.log(`  [dsh] 网关未自动完成链接：${linkRes.message || '请查看上方警告'}`)
        }
      }

      if (!flags['skip-vsix']) {
        const vsixPath = path.join(DIST_DIR, `paratranz-autofill-bridge-${shared.version}.vsix`)
        const vsRes = installVsixIfAvailable(vsixPath, dryRun)
        if (vsRes.dryRun) console.log(`  [dry-run] ${vsRes.command}`)
        else if (vsRes.installed) console.log(`  [vsix] 已安装 ${vsixPath}`)
        else console.log(`  [vsix] 未自动安装：${vsRes.reason}`)
      }

      printHumanChecklist('setup')
      return 0
    }
    case 'link-gateway': {
      const profileDir = defaultDshProfile(flags)
      const localConfig = readLocalConfig()
      const res = runLinkGateway({
        profileDir,
        dataRepoPath: (typeof flags['data-repo'] === 'string' ? flags['data-repo'] : '') || localConfig?.dataRepoPath || '',
        hunyuanDir: (typeof flags['hunyuan-dir'] === 'string' ? flags['hunyuan-dir'] : '') || localConfig?.hunyuanDir || '',
        repair: Boolean(flags.repair),
        dryRun: Boolean(flags['dry-run']),
      })
      for (const a of res.actions) console.log(`[action] ${a}`)
      for (const w of res.warnings) console.log(`[WARN] ${w}`)
      if (res.ok) {
        console.log(`网关链接校验通过：${profileDir} -> ${GATEWAY_DIR}`)
        return 0
      }
      console.error(res.message || '网关链接未就绪，请根据上方警告处理。')
      return 1
    }
    case 'update': {
      const localConfigPath = getLocalConfigPath()
      const { config: currentConfig } = ensureLocalConfig({ filePath: localConfigPath, sharedConfig: shared })
      const codeRepoPath = (typeof flags['code-repo'] === 'string' && path.resolve(flags['code-repo'])) || REPO_ROOT
      const dataRepoPath = (typeof flags['data-repo'] === 'string' && path.resolve(flags['data-repo']))
        || process.env.PTA_DATA_REPO
        || currentConfig.dataRepoPath
        || ''
      let hasError = false

      if (!flags['skip-pull']) {
        if (!flags['skip-code-pull']) {
          const codePull = runGitPull(codeRepoPath)
          if (codePull.ok) console.log(`[code] git pull OK${codePull.output ? `: ${codePull.output}` : ''}`)
          else {
            console.error(`[code] git pull 失败：${codePull.error}`)
            hasError = true
          }
        }

        if (dataRepoPath) {
          const dataPull = runGitPull(dataRepoPath)
          const syncRecord = {
            lastPullAt: new Date().toISOString(),
            lastPullStatus: dataPull.ok ? 'ok' : 'failed',
            lastPullError: dataPull.ok ? '' : dataPull.error,
          }
          updateLocalConfig({ dataRepoPath, dataSync: syncRecord }, { filePath: localConfigPath, sharedConfig: shared })
          if (dataPull.ok) {
            console.log(`[data] git pull OK${dataPull.output ? `: ${dataPull.output}` : ''}`)
          } else {
            console.error(`[data] git pull 失败（已记录到 local-config.json）：${dataPull.error}`)
            hasError = true
          }
        } else {
          console.log('[data] 未配置独立资料仓库路径，跳过资料拉取。')
        }
      }

      const latestConfig = readLocalConfig({ filePath: localConfigPath, sharedConfig: shared })
      writeChromeLocalConfigJs(latestConfig, CHROME_LOCAL_CONFIG_PATH)
      console.log(`[chrome] 已同步 ${CHROME_LOCAL_CONFIG_PATH}`)

      if (!flags['skip-build']) {
        const py = findCommand(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'])
        if (!py) {
          console.error('[build] 未找到 Python，无法构建 VSIX/ZIP。')
          hasError = true
        } else {
          for (const scriptRel of ['build-vsix.py', path.join('scripts', 'build-chrome-zip.py')]) {
            const res = spawnSync(py.command, [path.join(PROJECT_ROOT, scriptRel)], { encoding: 'utf8', cwd: PROJECT_ROOT })
            if (res.status !== 0) {
              console.error(`[build] ${scriptRel} 失败：${(res.stderr || res.stdout || '').trim()}`)
              hasError = true
            } else {
              console.log(`[build] ${(res.stdout || scriptRel).trim()}`)
            }
          }
          const sums = writeDistSha256Sums()
          console.log(`[build] 已更新 ${sums}`)
        }
      }

      if (!flags['skip-vsix']) {
        const vsixPath = path.join(DIST_DIR, `paratranz-autofill-bridge-${shared.version}.vsix`)
        const vsRes = installVsixIfAvailable(vsixPath)
        if (vsRes.installed) console.log(`[vsix] 已安装 ${vsixPath}`)
        else console.log(`[vsix] 跳过/未安装：${vsRes.reason}`)
      }

      if (!flags['skip-doctor']) {
        const doctorCode = await runDoctor({
          'dsh-profile': flags['dsh-profile'],
          'data-repo': dataRepoPath,
          'skip-probes': flags['skip-probes'],
        })
        if (doctorCode !== 0) hasError = true
      }

      printHumanChecklist('update')
      return hasError ? 1 : 0
    }
    case 'doctor': {
      return await runDoctor(flags)
    }
    case 'pairing': {
      const { config } = ensureLocalConfig({ sharedConfig: shared })
      const payload = buildPairingPayload(config)
      console.log(JSON.stringify(payload, null, 2))
      return 0
    }
    case 'export-public': {
      return runExportPublic(flags)
    }
    default: {
      console.error(`未知命令：${command}`)
      printHelp()
      return 2
    }
  }
}

function resolveEntryPath(target) {
  const resolved = path.resolve(target)
  try { return fs.realpathSync(resolved) } catch { return resolved }
}

const isDirectRun = Boolean(process.argv[1]) && resolveEntryPath(process.argv[1]) === resolveEntryPath(fileURLToPath(import.meta.url))
if (isDirectRun) {
  main().then(code => { process.exitCode = code }).catch(error => {
    console.error(error?.stack || error?.message || String(error))
    process.exitCode = 1
  })
}
