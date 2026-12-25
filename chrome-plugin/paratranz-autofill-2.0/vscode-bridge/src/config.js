'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_LOCAL_CONFIG_DIR_NAME = '.paratranz-autofill-2.0';
const DEFAULT_LOCAL_CONFIG_FILE_NAME = 'local-config.json';

function readStaticConfig() {
  // Installed VSIX layout:  extension/src/../shared/config.json
  // Source development:     vscode-bridge/src/../../shared/config.json
  const candidates = [
    path.join(__dirname, '..', 'shared', 'config.json'),
    path.join(__dirname, '..', '..', 'shared', 'config.json')
  ];
  const sharedFile = candidates.find(candidate => fs.existsSync(candidate));
  if (!sharedFile) {
    throw new Error('ParaTranz-autofill-2.0: shared/config.json missing from both installed and source layouts');
  }
  const shared = JSON.parse(fs.readFileSync(sharedFile, 'utf8'));
  const protocolVersion = Number.isInteger(shared.protocolVersion) ? shared.protocolVersion : 2;
  const minProtocolVersion = Number.isInteger(shared.minProtocolVersion) ? shared.minProtocolVersion : protocolVersion;
  return Object.freeze({
    productName: shared.productName || 'ParaTranz-autofill-2.0',
    version: shared.version,
    protocolVersion,
    minProtocolVersion,
    minDataVersion: shared.minDataVersion || '1.0.0',
    requiredDshEngine: shared.requiredDshEngine || '^0.3.0-rc.4',
    vscodeBridge: Object.freeze({
      host: shared.vscodeBridge.host,
      port: shared.vscodeBridge.port,
      token: shared.vscodeBridge.token || ''
    }),
    dshGateway: Object.freeze({
      host: shared.dshGateway.host,
      port: shared.dshGateway.port,
      token: shared.dshGateway.token || ''
    }),
    chromeExtension: Object.freeze({
      id: shared.chromeExtension.id,
      origin: shared.chromeExtension.origin
    })
  });
}

function resolveLocalConfigPath(options = {}) {
  if (options.localConfigPath) return path.resolve(options.localConfigPath);
  const envPath = (options.env || process.env).PTA_LOCAL_CONFIG;
  if (envPath && String(envPath).trim()) return path.resolve(String(envPath).trim());
  const home = options.homeDir || os.homedir();
  return path.join(home, DEFAULT_LOCAL_CONFIG_DIR_NAME, DEFAULT_LOCAL_CONFIG_FILE_NAME);
}

function createInitialLocalConfig(staticConfig) {
  const vscodeToken = crypto.randomBytes(24).toString('hex');
  let dshToken = crypto.randomBytes(24).toString('hex');
  while (dshToken === vscodeToken) {
    dshToken = crypto.randomBytes(24).toString('hex');
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    vscodeBridge: {
      host: staticConfig.vscodeBridge.host,
      port: staticConfig.vscodeBridge.port,
      token: vscodeToken
    },
    dshGateway: {
      host: staticConfig.dshGateway.host,
      port: staticConfig.dshGateway.port,
      token: dshToken
    },
    dataRepoPath: '',
    hunyuanDir: '',
    dataSync: {
      lastPullAt: null,
      lastPullStatus: 'unknown',
      lastPullError: ''
    }
  };
}

function normalizeLocalConfig(raw, staticConfig) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('local-config.json must be a JSON object');
  }
  return {
    schemaVersion: Number.isInteger(raw.schemaVersion) ? raw.schemaVersion : 1,
    generatedAt: raw.generatedAt || null,
    vscodeBridge: {
      host: raw.vscodeBridge?.host || staticConfig.vscodeBridge.host,
      port: Number.isInteger(raw.vscodeBridge?.port) ? raw.vscodeBridge.port : staticConfig.vscodeBridge.port,
      token: typeof raw.vscodeBridge?.token === 'string' ? raw.vscodeBridge.token : ''
    },
    dshGateway: {
      host: raw.dshGateway?.host || staticConfig.dshGateway.host,
      port: Number.isInteger(raw.dshGateway?.port) ? raw.dshGateway.port : staticConfig.dshGateway.port,
      token: typeof raw.dshGateway?.token === 'string' ? raw.dshGateway.token : ''
    },
    dataRepoPath: typeof raw.dataRepoPath === 'string' ? raw.dataRepoPath : '',
    hunyuanDir: typeof raw.hunyuanDir === 'string' ? raw.hunyuanDir : '',
    dataSync: {
      lastPullAt: raw.dataSync?.lastPullAt ?? null,
      lastPullStatus: typeof raw.dataSync?.lastPullStatus === 'string' ? raw.dataSync.lastPullStatus : 'unknown',
      lastPullError: typeof raw.dataSync?.lastPullError === 'string' ? raw.dataSync.lastPullError : ''
    }
  };
}

function readExistingLocalConfig(configPath, staticConfig, { retryOnEmpty = false } = {}) {
  const attempts = retryOnEmpty ? 8 : 1;
  for (let i = 0; i < attempts; i += 1) {
    const content = fs.readFileSync(configPath, 'utf8');
    if (content.trim().length === 0 && i < attempts - 1) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      continue;
    }
    return normalizeLocalConfig(JSON.parse(content), staticConfig);
  }
  throw new Error(`local-config.json at ${configPath} is empty or unreadable`);
}

function ensureLocalConfig(options = {}) {
  const staticConfig = options.staticConfig || readStaticConfig();
  const configPath = resolveLocalConfigPath(options);
  const configDir = path.dirname(configPath);

  if (fs.existsSync(configPath)) {
    return {
      path: configPath,
      config: readExistingLocalConfig(configPath, staticConfig),
      created: false
    };
  }

  const dirExisted = fs.existsSync(configDir);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (!dirExisted && process.platform !== 'win32') {
    try {
      fs.chmodSync(configDir, 0o700);
    } catch {}
  }

  const initial = createInitialLocalConfig(staticConfig);
  const serialized = JSON.stringify(initial, null, 2) + '\n';
  try {
    fs.writeFileSync(configPath, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(configPath, 0o600);
      } catch {}
    }
    return { path: configPath, config: initial, created: true };
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      return {
        path: configPath,
        config: readExistingLocalConfig(configPath, staticConfig, { retryOnEmpty: true }),
        created: false
      };
    }
    throw error;
  }
}

function loadRuntimeConfig(options = {}) {
  const env = options.env || process.env;
  const staticConfig = options.staticConfig || readStaticConfig();
  const ensured = ensureLocalConfig({ ...options, env, staticConfig });
  const local = ensured.config;
  const portOverride = Number.isInteger(options.port) && options.port > 0 ? options.port : null;
  const token = String(
    options.token ||
    env.PTA_VSCODE_TOKEN ||
    local.vscodeBridge.token ||
    staticConfig.vscodeBridge.token ||
    ''
  ).trim();
  if (!token) {
    throw new Error(`ParaTranz-autofill-2.0: vscodeBridge.token missing in ${ensured.path} (or PTA_VSCODE_TOKEN)`);
  }
  return Object.freeze({
    HOST: options.host || local.vscodeBridge.host || staticConfig.vscodeBridge.host,
    PORT: portOverride || local.vscodeBridge.port || staticConfig.vscodeBridge.port,
    TOKEN: token,
    EXTENSION_ORIGIN: options.extensionOrigin || staticConfig.chromeExtension.origin,
    VERSION: staticConfig.version,
    PROTOCOL_VERSION: staticConfig.protocolVersion,
    MIN_PROTOCOL_VERSION: staticConfig.minProtocolVersion,
    host: options.host || local.vscodeBridge.host || staticConfig.vscodeBridge.host,
    port: portOverride || local.vscodeBridge.port || staticConfig.vscodeBridge.port,
    token,
    extensionOrigin: options.extensionOrigin || staticConfig.chromeExtension.origin,
    version: staticConfig.version,
    protocolVersion: staticConfig.protocolVersion,
    minProtocolVersion: staticConfig.minProtocolVersion,
    localConfigPath: ensured.path,
    localConfig: local,
    created: ensured.created
  });
}

function buildPairingPayload(localConfig, overrides = {}) {
  const vscodeCfg = localConfig?.vscodeBridge || {};
  const dshCfg = localConfig?.dshGateway || {};
  return {
    vscodeBridge: {
      host: overrides.vscodeHost || vscodeCfg.host || '127.0.0.1',
      port: Number.isInteger(overrides.vscodePort) && overrides.vscodePort > 0
        ? overrides.vscodePort
        : (vscodeCfg.port || 17654),
      token: overrides.vscodeToken || vscodeCfg.token || ''
    },
    dshGateway: {
      host: overrides.dshHost || dshCfg.host || '127.0.0.1',
      port: Number.isInteger(overrides.dshPort) && overrides.dshPort > 0
        ? overrides.dshPort
        : (dshCfg.port || 17655),
      token: overrides.dshToken || dshCfg.token || ''
    }
  };
}

// Pure read-only static snapshot (NO $HOME writes at require time).
const staticDefaults = readStaticConfig();

module.exports = Object.freeze({
  HOST: staticDefaults.vscodeBridge.host,
  PORT: staticDefaults.vscodeBridge.port,
  TOKEN: staticDefaults.vscodeBridge.token,
  EXTENSION_ORIGIN: staticDefaults.chromeExtension.origin,
  VERSION: staticDefaults.version,
  PROTOCOL_VERSION: staticDefaults.protocolVersion,
  MIN_PROTOCOL_VERSION: staticDefaults.minProtocolVersion,
  readStaticConfig,
  resolveLocalConfigPath,
  ensureLocalConfig,
  loadRuntimeConfig,
  buildPairingPayload
});
