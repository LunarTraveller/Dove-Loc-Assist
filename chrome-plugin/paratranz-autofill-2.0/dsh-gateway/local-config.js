import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_DIR_NAME = '.paratranz-autofill-2.0'
const DEFAULT_FILE_NAME = 'local-config.json'

function generateToken() {
  return crypto.randomBytes(24).toString('hex')
}

export function getLocalConfigPath(options = {}) {
  const env = options.env || process.env
  return options.filePath || env.PTA_LOCAL_CONFIG || path.join(os.homedir(), DEFAULT_DIR_NAME, DEFAULT_FILE_NAME)
}

function buildDefaultLocalConfig(defaults = {}) {
  const bridge = defaults.vscodeBridge || {}
  const gateway = defaults.dshGateway || {}
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    vscodeBridge: {
      host: bridge.host || '127.0.0.1',
      port: Number(bridge.port) || 17654,
      token: generateToken(),
    },
    dshGateway: {
      host: gateway.host || '127.0.0.1',
      port: Number(gateway.port) || 17655,
      token: generateToken(),
    },
    dataRepoPath: '',
    hunyuanDir: '',
    dataSync: {
      lastPullAt: null,
      lastPullStatus: 'unknown',
      lastPullError: '',
    },
  }
}

export function readLocalConfig(options = {}) {
  const filePath = getLocalConfigPath(options)
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Atomically creates the machine-local config file on first use with two
 * distinct 48-hex tokens and 0o600 permissions. Never call at module import.
 * If another process creates the file concurrently (EEXIST), re-reads it so
 * both bridge and gateway converge on the same tokens.
 */
export function ensureLocalConfig(options = {}) {
  const filePath = getLocalConfigPath(options)
  const existing = readLocalConfig({ filePath })
  if (existing) return { path: filePath, config: existing, created: false }

  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    if (process.platform !== 'win32') fs.chmodSync(dir, 0o700)
  } catch { /* best effort on non-POSIX filesystems */ }

  const initial = buildDefaultLocalConfig(options.defaults)
  const payload = JSON.stringify(initial, null, 2) + '\n'
  try {
    fs.writeFileSync(filePath, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    try {
      if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600)
    } catch { /* best effort */ }
    return { path: filePath, config: initial, created: true }
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      const winner = readLocalConfig({ filePath })
      if (winner) return { path: filePath, config: winner, created: false }
    }
    throw error
  }
}

export function resolveRuntimeSettings({
  defaults = {},
  shared = {},
  pluginConfig = {},
  localConfig = null,
  env = process.env,
  discoveredWorkspaceRoot = '',
  existingSiblingHunyuanDir = '',
} = {}) {
  const base = {
    version: shared.version || defaults.version || '2.1.0',
    protocolVersion: Number(shared.protocolVersion || defaults.protocolVersion || 2),
    minProtocolVersion: Number(shared.minProtocolVersion || defaults.minProtocolVersion || 2),
    minDataVersion: shared.minDataVersion || defaults.minDataVersion || '1.0.0',
    requiredDshEngine: shared.requiredDshEngine || defaults.requiredDshEngine || '^0.3.0-rc.4',
  }
  const host = pluginConfig.host || localConfig?.dshGateway?.host || shared.dshGateway?.host || defaults.dshGateway?.host || '127.0.0.1'
  const port = Number(pluginConfig.port || localConfig?.dshGateway?.port || shared.dshGateway?.port || defaults.dshGateway?.port || 17655)
  const token = String(
    pluginConfig.token ||
    env.PTA_DSH_TOKEN ||
    localConfig?.dshGateway?.token ||
    shared.dshGateway?.token ||
    ''
  ).trim()
  const extensionOrigin = String(
    pluginConfig.extensionOrigin ||
    shared.chromeExtension?.origin ||
    defaults.chromeExtension?.origin ||
    ''
  ).trim()

  const workspaceRoot = String(
    pluginConfig.workspaceRoot ||
    env.PTA_DATA_REPO ||
    localConfig?.dataRepoPath ||
    discoveredWorkspaceRoot ||
    ''
  ).trim()

  const hunyuanDir = String(
    pluginConfig.hunyuanDir ||
    env.PTA_HUNYUAN_DIR ||
    localConfig?.hunyuanDir ||
    existingSiblingHunyuanDir ||
    ''
  ).trim()

  const rawStaleDays = pluginConfig.staleDataDays
  const staleDataDays = Number.isFinite(Number(rawStaleDays)) && Number(rawStaleDays) > 0
    ? Number(rawStaleDays)
    : 30

  return {
    ...base,
    host,
    port,
    token,
    extensionOrigin,
    workspaceRoot,
    hunyuanDir,
    staleDataDays,
  }
}
