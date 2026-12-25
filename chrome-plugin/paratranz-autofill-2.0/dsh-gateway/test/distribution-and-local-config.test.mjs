import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createGatewayServer } from '../gateway-server.js'
import { ensureLocalConfig, readLocalConfig, resolveRuntimeSettings } from '../local-config.js'
import { DSH_PROOFREAD_TARGET } from '../proofreader.js'
import { ReferenceLibrary } from '../reference-library.js'
import { TranslationService } from '../translation-service.js'
import { apply } from '../index.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MINIMAL_EXAMPLE = path.resolve(HERE, '..', '..', 'examples', 'minimal-data-repo')

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dst, entry.name)
    if (entry.isDirectory()) copyDir(s, d)
    else fs.copyFileSync(s, d)
  }
}

function getJson(port, pathname, token) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'GET',
      headers: token ? { 'X-PTA-Token': token } : {},
    }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { raw += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('ensureLocalConfig atomically creates distinct 48-hex tokens and converges on re-read', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pta2-local-cfg-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const filePath = path.join(dir, 'nested', 'local-config.json')

  const first = ensureLocalConfig({ filePath })
  assert.equal(first.created, true)
  assert.match(first.config.vscodeBridge.token, /^[0-9a-f]{48}$/)
  assert.match(first.config.dshGateway.token, /^[0-9a-f]{48}$/)
  assert.notEqual(first.config.vscodeBridge.token, first.config.dshGateway.token)
  if (process.platform !== 'win32') {
    const mode = fs.statSync(filePath).mode & 0o777
    assert.equal(mode, 0o600)
  }

  const second = ensureLocalConfig({ filePath })
  assert.equal(second.created, false)
  assert.equal(second.config.dshGateway.token, first.config.dshGateway.token)
  assert.equal(readLocalConfig({ filePath }).vscodeBridge.token, first.config.vscodeBridge.token)
})

test('resolveRuntimeSettings applies exact precedence and decouples hunyuanDir', () => {
  const settings = resolveRuntimeSettings({
    defaults: { version: '2.1.0', protocolVersion: 2, minProtocolVersion: 2, minDataVersion: '1.0.0', dshGateway: { host: '127.0.0.1', port: 17655, token: '' }, chromeExtension: { origin: 'chrome-extension://abc' } },
    shared: { dshGateway: { token: '' } },
    localConfig: { dshGateway: { token: 'l'.repeat(48) }, dataRepoPath: '/local/data', hunyuanDir: '/local/hy' },
    env: { PTA_DSH_TOKEN: 'e'.repeat(48), PTA_DATA_REPO: '/env/data', PTA_HUNYUAN_DIR: '/env/hy' },
    pluginConfig: { workspaceRoot: '/plugin/data' },
    discoveredWorkspaceRoot: '/legacy/root',
    existingSiblingHunyuanDir: '/sibling/hy',
  })
  assert.equal(settings.token, 'e'.repeat(48))
  assert.equal(settings.workspaceRoot, '/plugin/data')
  assert.equal(settings.hunyuanDir, '/env/hy')
  assert.equal(settings.extensionOrigin, 'chrome-extension://abc')

  const fallback = resolveRuntimeSettings({
    defaults: { chromeExtension: { origin: 'chrome-extension://abc' } },
    shared: {},
    localConfig: null,
    env: {},
    pluginConfig: {},
  })
  assert.equal(fallback.workspaceRoot, '')
  assert.equal(fallback.hunyuanDir, '')
  assert.equal(fallback.token, '')
})

test('clean-room separated minimal-data-repo runs /health and proofread end-to-end', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta2-cleanroom-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const dataRepo = path.join(tmp, 'minimal-data-repo')
  copyDir(MINIMAL_EXAMPLE, dataRepo)

  const referenceLibrary = new ReferenceLibrary({
    workspaceRoot: dataRepo,
    minDataVersion: '1.0.0',
    dataSync: { lastPullAt: '2026-12-25T00:00:00Z', lastPullStatus: 'ok', lastPullError: '' },
  })
  const service = new TranslationService({
    credentials: { async readRecord() { return { kind: 'grant', payload: { appKey: 'k', appSecret: 's' } } } },
    draftTranslate: async () => ({ translation: '建设恒星基地。', warnings: [] }),
    proofreader: async ({ context }) => {
      assert.ok(context.baselineTerms.some(row => row.term === 'Starbase' && row.translation === '恒星基地'))
      return { translation: '建造恒星基地。', warnings: [], uncertain: false, model: DSH_PROOFREAD_TARGET }
    },
    referenceLibrary,
    proofreadModel: DSH_PROOFREAD_TARGET,
  })
  const token = 'b'.repeat(48)
  const gateway = createGatewayServer({
    port: 0,
    token,
    extensionOrigin: 'chrome-extension://glbnhgjiiobfbgahpcfenalidjlcaafe',
    installMode: 'copied_warning',
    installWarnings: ['gateway_install_not_linked'],
    service,
  })
  await gateway.start()
  t.after(() => gateway.stop())

  const health = await getJson(gateway.port, '/health', token)
  assert.equal(health.status, 200)
  assert.equal(health.body.dataStatus, 'ready')
  assert.equal(health.body.dataVersion, '1.0.0')
  assert.equal(health.body.dataRepoConfigured, true)
  assert.equal(health.body.dataRepoName, 'minimal-data-repo')
  assert.equal(health.body.dataFiles.rules, true)
  assert.equal(health.body.dataFiles.glossary, true)
  assert.equal(health.body.installMode, 'copied_warning')
  assert.deepEqual(health.body.installWarnings, ['gateway_install_not_linked'])

  const job = await service.waitForJob(service.createJob({ source: 'Build a Starbase.', key: 'sb:0' }).id)
  assert.equal(job.status, 'completed')
  assert.equal(job.result.translation, '建造恒星基地。')
  assert.equal(job.result.dataVersion, '1.0.0')
})

test('degraded startup when data repo is missing/invalid/too old never throws and blocks proofread before drafting', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pta2-degraded-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cfgPath = path.join(dir, 'local-config.json')
  ensureLocalConfig({ filePath: cfgPath })

  const prevEnv = process.env.PTA_LOCAL_CONFIG
  process.env.PTA_LOCAL_CONFIG = cfgPath
  t.after(() => {
    if (prevEnv === undefined) delete process.env.PTA_LOCAL_CONFIG
    else process.env.PTA_LOCAL_CONFIG = prevEnv
  })

  // Direct apply() must not throw even when workspaceRoot points to a nonexistent directory
  let cleanup
  const ctx = {
    credentials: { async readRecord() { return undefined } },
    llm: {},
    effect(fn) { cleanup = fn() },
  }
  const origWarn = console.warn
  console.warn = () => {}
  try {
    assert.doesNotThrow(() => apply(ctx, { workspaceRoot: path.join(dir, 'no-such-repo'), port: 0 }))
  } finally {
    console.warn = origWarn
  }
  if (cleanup) await cleanup()

  let draftCalls = 0
  for (const [label, opts, expectedCode] of [
    ['missing', { workspaceRoot: '' }, 'data_not_configured'],
    ['invalid', { workspaceRoot: path.join(dir, 'missing-dir') }, 'data_path_invalid'],
  ]) {
    const service = new TranslationService({
      credentials: { async readRecord() { return { kind: 'grant', payload: { appKey: 'k', appSecret: 's' } } } },
      draftTranslate: async () => { draftCalls += 1; return { translation: 'x', warnings: [] } },
      proofreader: async () => ({ translation: 'x', warnings: [], uncertain: false }),
      referenceLibrary: new ReferenceLibrary(opts),
      proofreadModel: DSH_PROOFREAD_TARGET,
    })
    const job = await service.waitForJob(service.createJob({ source: 'Hello.', key: `k:${label}` }).id)
    assert.equal(job.status, 'failed')
    assert.equal(job.error.code, expectedCode)
  }
  assert.equal(draftCalls, 0)

  // Non-blocking warnings surface on completed proofread job
  const dataRepo = path.join(dir, 'warn-repo')
  fs.mkdirSync(path.join(dataRepo, '翻译记忆'), { recursive: true })
  fs.writeFileSync(path.join(dataRepo, '翻译规范.txt'), '最小规则', 'utf8')
  const warnService = new TranslationService({
    credentials: { async readRecord() { return { kind: 'grant', payload: { appKey: 'k', appSecret: 's' } } } },
    draftTranslate: async () => ({ translation: '你好。', warnings: [] }),
    proofreader: async () => ({ translation: '你好。', warnings: [], uncertain: false, model: DSH_PROOFREAD_TARGET }),
    referenceLibrary: new ReferenceLibrary({
      workspaceRoot: dataRepo,
      dataSync: { lastPullAt: '2026-12-25T00:00:00Z', lastPullStatus: 'failed', lastPullError: 'offline' },
    }),
    proofreadModel: DSH_PROOFREAD_TARGET,
  })
  const warnJob = await warnService.waitForJob(warnService.createJob({ source: 'Hello.', key: 'k:warn' }).id)
  assert.equal(warnJob.status, 'completed')
  assert.ok(warnJob.result.dataWarnings.includes('data_pull_failed'))
  assert.ok(warnJob.result.dataWarnings.includes('data_manifest_missing'))
  assert.ok(warnJob.result.dataWarnings.includes('glossary_missing'))
})
