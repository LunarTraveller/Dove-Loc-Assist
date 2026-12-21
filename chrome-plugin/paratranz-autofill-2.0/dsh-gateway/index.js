import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { credentialsStatus, readYoudaoCredentials, saveYoudaoCredentials } from './credentials.js'
import { createGatewayServer } from './gateway-server.js'
import { createProofreadOptionsLoader } from './proofread-options.js'
import { createDshProofreader, DSH_PROOFREAD_TARGET } from './proofreader.js'
import { findWorkspaceRoot, ReferenceLibrary } from './reference-library.js'
import { defaultHunyuanDir, HunyuanServer } from './hunyuan-server.js'
import { createHunyuanTranslator } from './hunyuan-translator.js'
import { TranslationService } from './translation-service.js'
import { YoudaoAppTranslator } from './youdao-app.js'

export const name = 'paratranz-autofill-gateway'
export const inject = ['credentials', 'llm']

const HERE = path.dirname(fileURLToPath(import.meta.url))

function readSharedConfig() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'shared', 'config.json'), 'utf8'))
    return {
      host: value.dshGateway?.host || '127.0.0.1',
      port: value.dshGateway?.port || 17655,
      token: value.dshGateway?.token,
      extensionOrigin: value.chromeExtension?.origin,
      version: value.version || '2.0.0',
    }
  } catch {
    return {}
  }
}

export function apply(ctx, pluginConfig = {}) {
  const shared = readSharedConfig()
  const host = pluginConfig.host || shared.host
  const port = pluginConfig.port || shared.port
  const token = shared.token
  const extensionOrigin = shared.extensionOrigin
  const version = shared.version
  if (!token || !extensionOrigin) {
    console.error('[ParaTranz-autofill-2.0] 缺少共享配置 shared/config.json，网关未启动')
    return
  }

  const workspaceRoot = pluginConfig.workspaceRoot || findWorkspaceRoot()
  const referenceLibrary = new ReferenceLibrary({ workspaceRoot })
  const proofreader = createDshProofreader({ llm: ctx.llm, target: DSH_PROOFREAD_TARGET })
  const appTranslator = new YoudaoAppTranslator({
    ...(pluginConfig.youdaoAppCdpUrl ? { endpoint: pluginConfig.youdaoAppCdpUrl } : {}),
  })
  const getProofreadOptions = createProofreadOptionsLoader({ llm: ctx.llm })
  const hunyuanDir = pluginConfig.hunyuanDir || defaultHunyuanDir(workspaceRoot)
  const hunyuanServer = new HunyuanServer({
    hunyuanDir,
    ...(pluginConfig.hunyuanHost ? { host: pluginConfig.hunyuanHost } : {}),
    ...(pluginConfig.hunyuanPort ? { port: pluginConfig.hunyuanPort } : {}),
    ...(pluginConfig.hunyuanLogFile ? { logFile: pluginConfig.hunyuanLogFile } : {}),
  })
  const hunyuanTranslator = createHunyuanTranslator({ baseUrl: hunyuanServer.baseUrl })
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
    host,
    port,
    token,
    extensionOrigin,
    version,
    service,
  })

  ctx.effect(() => {
    let stopped = false
    gateway.start()
      .then(() => {
        if (!stopped) console.info(`[ParaTranz-autofill-2.0] DSH 校对网关已启动：http://${host}:${port}`)
      })
      .catch(error => {
        console.error(`[ParaTranz-autofill-2.0] 网关启动失败：${error.code || error.message || error}`)
      })
    return async () => {
      stopped = true
      await gateway.stop()
      await hunyuanServer.dispose()
    }
  })
}

// Exported for tests and for future model adapters that need the same storage.
export { credentialsStatus, readYoudaoCredentials, saveYoudaoCredentials }
