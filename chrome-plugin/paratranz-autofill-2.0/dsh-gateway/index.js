import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { credentialsStatus, readYoudaoCredentials, saveYoudaoCredentials } from './credentials.js'
import { createGatewayServer, probeExistingGateway } from './gateway-server.js'
import { ensureLocalConfig, readLocalConfig, resolveRuntimeSettings } from './local-config.js'
import { createProofreadOptionsLoader } from './proofread-options.js'
import { createDshProofreader, DSH_PROOFREAD_TARGET } from './proofreader.js'
import { ReferenceLibrary, tryFindWorkspaceRoot } from './reference-library.js'
import { defaultHunyuanDir, HunyuanServer } from './hunyuan-server.js'
import { createHunyuanTranslator } from './hunyuan-translator.js'
import { TranslationService } from './translation-service.js'
import { YoudaoAppTranslator } from './youdao-app.js'

export const name = 'paratranz-autofill-gateway'
export const inject = ['credentials', 'llm']

const HERE = path.dirname(fileURLToPath(import.meta.url))

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

export function apply(ctx, pluginConfig = {}) {
  const defaults = readJsonIfExists(path.join(HERE, 'defaults.json')) || {}
  const shared = readJsonIfExists(path.join(HERE, '..', 'shared', 'config.json'))
  const installMode = shared ? 'linked' : 'copied_warning'
  const installWarnings = shared ? [] : ['gateway_install_not_linked']

  if (!shared) {
    console.warn('[ParaTranz-autofill-2.0] 未检测到相邻的 shared/config.json，当前网关可能被复制安装而非目录链接。请运行 pta-cli link-gateway 修复。')
  }

  let localConfig = readLocalConfig()
  const needsBootstrap = !localConfig && !pluginConfig.token && !process.env.PTA_DSH_TOKEN && !shared?.dshGateway?.token
  if (needsBootstrap) {
    try {
      localConfig = ensureLocalConfig({ defaults }).config
    } catch (error) {
      console.error(`[ParaTranz-autofill-2.0] 初始化本机配置失败：${error?.message || error}`)
    }
  }

  const discoveredWorkspaceRoot = tryFindWorkspaceRoot(HERE) || ''
  const candidateForHunyuan = pluginConfig.workspaceRoot || process.env.PTA_DATA_REPO || localConfig?.dataRepoPath || discoveredWorkspaceRoot
  let existingSiblingHunyuanDir = ''
  if (candidateForHunyuan) {
    const sibling = defaultHunyuanDir(candidateForHunyuan)
    if (fs.existsSync(sibling)) existingSiblingHunyuanDir = sibling
  }

  const settings = resolveRuntimeSettings({
    defaults,
    shared: shared || {},
    pluginConfig,
    localConfig,
    env: process.env,
    discoveredWorkspaceRoot,
    existingSiblingHunyuanDir,
  })

  if (!settings.token || !settings.extensionOrigin) {
    console.error('[ParaTranz-autofill-2.0] 缺少网关令牌或扩展来源配置，网关未启动。请运行 pta-cli setup。')
    return
  }

  const referenceLibrary = new ReferenceLibrary({
    workspaceRoot: settings.workspaceRoot,
    minDataVersion: settings.minDataVersion,
    staleDataDays: settings.staleDataDays,
    getDataSync: () => readLocalConfig()?.dataSync || null,
  })
  const initialData = referenceLibrary.inspectDataRepo()
  if (initialData.dataStatus !== 'ready') {
    console.warn(`[ParaTranz-autofill-2.0] 资料目录未就绪（${initialData.dataStatus}）：${initialData.errorMessage || ''} 网关将以诊断模式继续启动。`)
  }

  const proofreader = createDshProofreader({ llm: ctx.llm, target: DSH_PROOFREAD_TARGET })
  const appTranslator = new YoudaoAppTranslator({
    ...(pluginConfig.youdaoAppCdpUrl ? { endpoint: pluginConfig.youdaoAppCdpUrl } : {}),
  })
  const getProofreadOptions = createProofreadOptionsLoader({ llm: ctx.llm })

  const hunyuanServer = settings.hunyuanDir
    ? new HunyuanServer({
        hunyuanDir: settings.hunyuanDir,
        ...(pluginConfig.hunyuanHost ? { host: pluginConfig.hunyuanHost } : {}),
        ...(pluginConfig.hunyuanPort ? { port: pluginConfig.hunyuanPort } : {}),
        ...(pluginConfig.hunyuanLogFile ? { logFile: pluginConfig.hunyuanLogFile } : {}),
      })
    : null
  const hunyuanTranslator = hunyuanServer ? createHunyuanTranslator({ baseUrl: hunyuanServer.baseUrl }) : null

  const service = new TranslationService({
    credentials: ctx.credentials,
    proofreader,
    referenceLibrary,
    appTranslator,
    hunyuanTranslator,
    hunyuanServer,
    proofreadModel: DSH_PROOFREAD_TARGET,
    getProofreadOptions,
  })
  service.saveCredentials = body => saveYoudaoCredentials(ctx.credentials, body)

  const gateway = createGatewayServer({
    host: settings.host,
    port: settings.port,
    token: settings.token,
    extensionOrigin: settings.extensionOrigin,
    version: settings.version,
    protocolVersion: settings.protocolVersion,
    minProtocolVersion: settings.minProtocolVersion,
    requiredDshEngine: settings.requiredDshEngine,
    installMode,
    installWarnings,
    service,
  })

  ctx.effect(() => {
    let stopped = false
    gateway.start()
      .then(async () => {
        if (stopped) {
          await gateway.stop()
          return
        }
        console.info(`[ParaTranz-autofill-2.0] DSH 校对网关已启动：http://${settings.host}:${gateway.port}`)
      })
      .catch(async error => {
        if (stopped) return
        if (error?.code === 'EADDRINUSE') {
          const probe = await probeExistingGateway({ host: settings.host, port: settings.port, token: settings.token })
          if (probe.kind === 'sibling_gateway') {
            console.warn(`[ParaTranz-autofill-2.0] 端口 ${settings.port} 已有另一个 DSH 校对网关实例在运行（版本 ${probe.version || '未知'}），本次未重复绑定。`)
          } else {
            console.error(`[ParaTranz-autofill-2.0] 端口 ${settings.port} 已被其他程序占用（EADDRINUSE），请释放该端口或在配置中修改端口后重试。`)
          }
          return
        }
        console.error(`[ParaTranz-autofill-2.0] 网关启动失败：${error.code || error.message || error}`)
      })
    return async () => {
      stopped = true
      await gateway.stop()
      await hunyuanServer?.dispose()
    }
  })
}

// Exported for tests and for future model adapters that need the same storage.
export { credentialsStatus, readYoudaoCredentials, saveYoudaoCredentials }
