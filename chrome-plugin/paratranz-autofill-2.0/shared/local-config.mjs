import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SHARED_CONFIG_PATH = path.join(HERE, 'config.json')
const HEX_TOKEN_PATTERN = /^[0-9a-f]{48}$/i

export function readSharedConfig(filePath = SHARED_CONFIG_PATH) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

export function getLocalConfigPath(options = {}) {
  if (options.filePath) return path.resolve(options.filePath)
  const envPath = options.env?.PTA_LOCAL_CONFIG ?? process.env.PTA_LOCAL_CONFIG
  if (envPath) return path.resolve(envPath)
  return path.join(os.homedir(), '.paratranz-autofill-2.0', 'local-config.json')
}

export function generateToken() {
  return crypto.randomBytes(24).toString('hex')
}

export function isValidToken(value) {
  return typeof value === 'string' && HEX_TOKEN_PATTERN.test(value)
}

export function compareSemver(a, b) {
  const parse = value => {
    const match = String(value || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/)
    if (!match) return null
    return [Number(match[1]), Number(match[2]), Number(match[3])]
  }
  const left = parse(a)
  const right = parse(b)
  if (!left || !right) return null
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1
  }
  return 0
}

function defaultHostPort(shared, key, fallbackHost, fallbackPort) {
  return {
    host: shared?.[key]?.host || fallbackHost,
    port: Number(shared?.[key]?.port) || fallbackPort,
  }
}

function normalizeDataSync(value) {
  const raw = value && typeof value === 'object' ? value : {}
  return {
    lastPullAt: typeof raw.lastPullAt === 'string' ? raw.lastPullAt : null,
    lastPullStatus: ['ok', 'failed', 'unknown'].includes(raw.lastPullStatus) ? raw.lastPullStatus : 'unknown',
    lastPullError: typeof raw.lastPullError === 'string' ? raw.lastPullError : '',
  }
}

function buildFreshConfig(shared) {
  const vscode = defaultHostPort(shared, 'vscodeBridge', '127.0.0.1', 17654)
  const dsh = defaultHostPort(shared, 'dshGateway', '127.0.0.1', 17655)
  const vscodeToken = generateToken()
  let dshToken = generateToken()
  while (dshToken === vscodeToken) dshToken = generateToken()
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    vscodeBridge: { ...vscode, token: vscodeToken },
    dshGateway: { ...dsh, token: dshToken },
    dataRepoPath: '',
    hunyuanDir: '',
    dataSync: normalizeDataSync(null),
  }
}

function normalizeLoadedConfig(raw, shared) {
  const vscodeDef = defaultHostPort(shared, 'vscodeBridge', '127.0.0.1', 17654)
  const dshDef = defaultHostPort(shared, 'dshGateway', '127.0.0.1', 17655)
  return {
    schemaVersion: Number(raw?.schemaVersion) || 1,
    generatedAt: typeof raw?.generatedAt === 'string' ? raw.generatedAt : new Date().toISOString(),
    vscodeBridge: {
      host: raw?.vscodeBridge?.host || vscodeDef.host,
      port: Number(raw?.vscodeBridge?.port) || vscodeDef.port,
      token: typeof raw?.vscodeBridge?.token === 'string' ? raw.vscodeBridge.token : '',
    },
    dshGateway: {
      host: raw?.dshGateway?.host || dshDef.host,
      port: Number(raw?.dshGateway?.port) || dshDef.port,
      token: typeof raw?.dshGateway?.token === 'string' ? raw.dshGateway.token : '',
    },
    dataRepoPath: typeof raw?.dataRepoPath === 'string' ? raw.dataRepoPath : '',
    hunyuanDir: typeof raw?.hunyuanDir === 'string' ? raw.hunyuanDir : '',
    dataSync: normalizeDataSync(raw?.dataSync),
  }
}

function safeChmod(targetPath, mode) {
  if (process.platform === 'win32') return
  try { fs.chmodSync(targetPath, mode) } catch { /* best-effort on filesystems without POSIX mode */ }
}

function writeAtomic(filePath, content) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  safeChmod(dir, 0o700)
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`)
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.renameSync(tmpPath, filePath)
  } catch (error) {
    try { fs.unlinkSync(tmpPath) } catch { /* ignore cleanup failure */ }
    throw error
  }
  safeChmod(filePath, 0o600)
}

export function readLocalConfig(options = {}) {
  const filePath = getLocalConfigPath(options)
  if (!fs.existsSync(filePath)) return null
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const shared = options.sharedConfig || readSharedConfig()
  return normalizeLoadedConfig(parsed, shared)
}

export function ensureLocalConfig(options = {}) {
  const filePath = getLocalConfigPath(options)
  const shared = options.sharedConfig || readSharedConfig()
  const existing = readLocalConfig({ filePath, sharedConfig: shared })
  if (existing) {
    return { config: existing, created: false, filePath }
  }

  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  safeChmod(dir, 0o700)

  const fresh = buildFreshConfig(shared)
  const payload = JSON.stringify(fresh, null, 2) + '\n'
  try {
    fs.writeFileSync(filePath, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    safeChmod(filePath, 0o600)
    return { config: fresh, created: true, filePath }
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      const converged = readLocalConfig({ filePath, sharedConfig: shared })
      if (!converged) throw error
      return { config: converged, created: false, filePath }
    }
    throw error
  }
}

export function updateLocalConfig(patch = {}, options = {}) {
  const { config: current, filePath } = ensureLocalConfig(options)
  const shared = options.sharedConfig || readSharedConfig()
  const next = normalizeLoadedConfig({
    ...current,
    ...patch,
    vscodeBridge: { ...current.vscodeBridge, ...(patch.vscodeBridge || {}) },
    dshGateway: { ...current.dshGateway, ...(patch.dshGateway || {}) },
    dataSync: { ...current.dataSync, ...(patch.dataSync || {}) },
  }, shared)
  writeAtomic(filePath, JSON.stringify(next, null, 2) + '\n')
  return { config: next, filePath }
}

export function rotateTokens(options = {}) {
  const vscodeToken = generateToken()
  let dshToken = generateToken()
  while (dshToken === vscodeToken) dshToken = generateToken()
  return updateLocalConfig({
    generatedAt: new Date().toISOString(),
    vscodeBridge: { token: vscodeToken },
    dshGateway: { token: dshToken },
  }, options)
}

export function buildPairingPayload(localConfig) {
  return {
    vscodeBridge: {
      host: localConfig.vscodeBridge.host,
      port: Number(localConfig.vscodeBridge.port),
      token: localConfig.vscodeBridge.token,
    },
    dshGateway: {
      host: localConfig.dshGateway.host,
      port: Number(localConfig.dshGateway.port),
      token: localConfig.dshGateway.token,
    },
  }
}

export function writeChromeLocalConfigJs(localConfig, targetPath) {
  const outputPath = targetPath || path.resolve(HERE, '..', 'chrome-extension', 'src', 'config.local.js')
  const payload = {
    vscode: {
      base: `http://${localConfig.vscodeBridge.host}:${localConfig.vscodeBridge.port}`,
      token: localConfig.vscodeBridge.token,
    },
    dsh: {
      base: `http://${localConfig.dshGateway.host}:${localConfig.dshGateway.port}`,
      token: localConfig.dshGateway.token,
    },
  }
  const source = [
    '// Auto-generated by scripts/pta-cli.mjs. Do not commit this file.',
    `(function attachLocalConfig(root) {`,
    `  'use strict';`,
    `  root.PTA2_LOCAL_CONFIG = ${JSON.stringify(payload, null, 2).replace(/\n/g, '\n  ')};`,
    `})(typeof globalThis !== 'undefined' ? globalThis : self);`,
    '',
  ].join('\n')
  writeAtomic(outputPath, source)
  return outputPath
}
