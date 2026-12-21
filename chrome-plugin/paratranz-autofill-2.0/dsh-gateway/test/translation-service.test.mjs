import assert from 'node:assert/strict'
import test from 'node:test'
import { TranslationService } from '../translation-service.js'
import { GatewayError } from '../errors.js'
import { DSH_PROOFREAD_TARGET } from '../proofreader.js'

const source = 'Enact the §Y Space Exploration Program §! decision on your capital.'
const draft = '在首都颁布§Y太空探索计划§!决议。'
const proof = '§Y太空探索计划§!决议已在首都颁布。'
const proofreadCatalog = {
  default: DSH_PROOFREAD_TARGET,
  models: [
    {
      provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', defaultEffort: 'high',
      efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }],
    },
    {
      provider: 'deepseek-account', model: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', defaultEffort: 'high',
      efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }],
    },
  ],
}

function fakeCredentials(record = undefined) {
  if (arguments.length === 0) {
    record = { kind: 'grant', payload: { appKey: 'key-not-secret', appSecret: 'secret-not-to-print' } }
  }
  return {
    async readRecord() { return record },
  }
}

function makeService(overrides = {}) {
  const calls = { draft: [], proof: [] }
  const service = new TranslationService({
    credentials: fakeCredentials(),
    draftTranslate: async args => {
      calls.draft.push(args)
      return { translation: draft, warnings: [] }
    },
    proofreader: async args => {
      calls.proof.push(args)
      return { translation: proof, warnings: [], uncertain: false, model: { provider: 'p', model: 'm' } }
    },
    referenceLibrary: { buildContext: () => ({ norms: '规则', confirmedTerms: [], baselineTerms: [], translationMemory: [], references: {} }) },
    proofreadModel: DSH_PROOFREAD_TARGET,
    getProofreadOptions: async () => proofreadCatalog,
    idFactory: (() => { let n = 0; return () => 'job-' + (++n) })(),
    now: (() => { let n = 0; return () => 1000 + (++n) })(),
    ...overrides,
  })
  return { service, calls }
}

test('default pipeline drafts, proofreads, validates and marks a clean result auto-save safe', async () => {
  const { service, calls } = makeService()
  const created = service.createJob({ source, key: 'k:0', filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml' })
  assert.ok(['queued', 'drafting'].includes(created.status))
  const job = await service.waitForJob(created.id)
  assert.equal(job.status, 'completed')
  assert.equal(calls.draft.length, 1)
  assert.equal(calls.draft[0].text, source)
  assert.equal(calls.draft[0].appKey, 'key-not-secret')
  assert.equal(calls.proof.length, 1)
  assert.equal(calls.proof[0].draft, draft)
  assert.equal(job.result.translation, proof)
  assert.equal(job.result.proofread, true)
  assert.equal(job.result.unverified, false)
  assert.equal(job.result.autoSaveSafe, true)
  assert.equal(job.result.uncertain, false)
  assert.deepEqual(job.result.model, { provider: 'p', model: 'm' })
  const status = await service.status()
  assert.equal(status.credentialsConfigured, true)
  assert.equal(status.model.provider, 'deepseek-account')
  assert.equal(status.model.model, 'deepseek-flash')
  assert.equal(status.model.reasoningEffort, 'low')
})

test('skipProofread returns only the initial draft with unverified warning and forbids auto-save', async () => {
  let proofCalls = 0
  const { service } = makeService({ proofreader: async () => { proofCalls += 1; throw new Error('must not be called') } })
  const created = service.createJob({ source, key: 'k:0', skipProofread: true })
  const job = await service.waitForJob(created.id)
  assert.equal(job.status, 'completed')
  assert.equal(proofCalls, 0)
  assert.equal(job.result.translation, draft)
  assert.equal(job.result.proofread, false)
  assert.equal(job.result.unverified, true)
  assert.equal(job.result.autoSaveSafe, false)
  assert.match(job.result.warnings.join(' '), /尚未经过 DSH 校对/)
})

test('proofreader failure never exposes or substitutes the raw Youdao draft', async () => {
  const { service } = makeService({ proofreader: async () => { throw new GatewayError('proofread_failed', 'model unavailable', 502) } })
  const job = await service.waitForJob(service.createJob({ source, key: 'k:0' }).id)
  assert.equal(job.status, 'failed')
  assert.equal(job.result, undefined)
  assert.equal(job.error.code, 'proofread_failed')
  assert.doesNotMatch(JSON.stringify(job), /在首都颁布/)
})

test('hard validation failure fails the job and returns no candidate', async () => {
  const { service } = makeService({ proofreader: async () => ({ translation: '在首都颁布太空探索计划决议。', warnings: [], uncertain: false }) })
  const job = await service.waitForJob(service.createJob({ source, key: 'k:0' }).id)
  assert.equal(job.status, 'failed')
  assert.equal(job.error.code, 'validation_failed')
  assert.equal(job.result, undefined)
})

test('uncertain model results are warned and never auto-save safe', async () => {
  const { service } = makeService({ proofreader: async () => ({ translation: proof, warnings: ['专名存疑'], uncertain: true }) })
  const job = await service.waitForJob(service.createJob({ source, key: 'k:0' }).id)
  assert.equal(job.status, 'completed')
  assert.equal(job.result.uncertain, true)
  assert.equal(job.result.autoSaveSafe, false)
  assert.deepEqual(job.result.warnings, ['专名存疑', 'DSH 校对标记为不确定，请人工确认。'])
})

test('missing credentials fail before calling Youdao or the model', async () => {
  let draftCalls = 0
  const { service } = makeService({
    credentials: fakeCredentials(undefined),
    draftTranslate: async () => { draftCalls += 1; return { translation: draft, warnings: [] } },
  })
  const job = await service.waitForJob(service.createJob({ source, key: 'k:0' }).id)
  assert.equal(job.status, 'failed')
  assert.equal(job.error.code, 'credentials_missing')
  assert.equal(draftCalls, 0)
  const status = await service.status()
  assert.equal(status.credentialsConfigured, false)
})

test('cancellation aborts an in-flight Youdao call and resolves as cancelled without a result', async () => {
  let started
  const startedPromise = new Promise(resolve => { started = resolve })
  const { service, calls } = makeService({
    draftTranslate: ({ signal }) => new Promise((resolve, reject) => {
      started()
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    }),
  })
  const created = service.createJob({ source, key: 'k:0' })
  await startedPromise
  const cancelled = service.cancelJob(created.id)
  assert.equal(cancelled.status, 'cancelled')
  const job = await service.waitForJob(created.id)
  assert.equal(job.status, 'cancelled')
  assert.equal(job.error.code, 'cancelled')
  assert.equal(job.result, undefined)
})

test('an in-flight identical job is reused instead of billing again; a failed job can be retried', async () => {
  let finish
  const hold = new Promise(resolve => { finish = resolve })
  let n = 0
  const { service } = makeService({
    draftTranslate: async () => { n += 1; await hold; if (n === 1) throw Object.assign(new Error('temporary'), { name: 'Error' }); return { translation: draft, warnings: [] } },
  })
  const one = service.createJob({ source, key: 'k:0' })
  const two = service.createJob({ source, key: 'k:0' })
  assert.equal(one.id, two.id)
  assert.equal(two.reused, true)
  finish()
  assert.equal((await service.waitForJob(one.id)).status, 'failed')
  const retry = service.createJob({ source, key: 'k:0' })
  assert.notEqual(retry.id, one.id)
  finish()
  assert.equal((await service.waitForJob(retry.id)).status, 'completed')
})

test('rejects empty, overlong and wrongly typed inputs before creating a job', () => {
  const { service } = makeService()
  assert.throws(() => service.createJob({ source: '   ' }), error => error.code === 'invalid_request')
  assert.throws(() => service.createJob({ source: 'a'.repeat(5001) }), error => error.code === 'invalid_request')
  assert.throws(() => service.createJob({ source: 'hello', skipProofread: 'yes' }), error => error.code === 'invalid_request')
  assert.throws(() => service.getJob('missing'), error => error.code === 'job_not_found')
})

test('APP jobs use the desktop translator without reading Youdao API credentials, then run the same proofreader', async () => {
  const appCalls = []
  let apiDraftCalls = 0
  let credentialReads = 0
  const { service, calls } = makeService({
    credentials: { async readRecord() { credentialReads += 1; throw new Error('must not read API credentials') } },
    draftTranslate: async () => { apiDraftCalls += 1; throw new Error('must not call Youdao API') },
    appTranslator: {
      async translate(args) {
        appCalls.push(args.text)
        return { translation: draft, warnings: [] }
      },
    },
  })
  const created = service.createJob({ source, key: 'k:0', provider: 'app' })
  assert.equal(created.provider, 'app')
  const job = await service.waitForJob(created.id)
  assert.equal(job.status, 'completed')
  assert.equal(job.result.translation, proof)
  assert.equal(job.result.proofread, true)
  assert.equal(job.result.autoSaveSafe, true)
  assert.deepEqual(appCalls, [source])
  assert.equal(apiDraftCalls, 0)
  assert.equal(credentialReads, 0)
  assert.equal(calls.proof[0].draft, draft)
})

test('completed APP jobs are not replayed; each request reads the desktop app again', async () => {
  let appCalls = 0
  const { service } = makeService({
    appTranslator: {
      async translate({ text }) {
        appCalls += 1
        return { translation: draft, warnings: [] }
      },
    },
  })
  const one = await service.waitForJob(service.createJob({ source, key: 'k:0', provider: 'app' }).id)
  const second = service.createJob({ source, key: 'k:0', provider: 'app' })
  assert.notEqual(second.id, one.id)
  assert.equal(second.reused, undefined)
  const two = await service.waitForJob(second.id)
  assert.equal(two.status, 'completed')
  assert.equal(appCalls, 2)
})

test('APP input and provider are validated before a job is created', () => {
  const { service } = makeService()
  assert.throws(() => service.createJob({ source: 'Hello', provider: 'other' }), error => error.code === 'invalid_request')
  const unsupported = makeService({ appTranslator: null }).service
  assert.throws(() => unsupported.createJob({ source: 'Hello', provider: 'app' }), error => error.code === 'youdao_app_unavailable')
})

test('a per-job proofreading target is validated against the DSH catalog and passed to the proofreader', async () => {
  const { service, calls } = makeService()
  const target = { provider: 'deepseek-account', model: 'deepseek-v4-pro', reasoningEffort: 'high' }
  const one = await service.waitForJob(service.createJob({ source, key: 'k:0', proofreadTarget: target }).id)
  assert.equal(one.status, 'completed')
  assert.deepEqual(calls.proof[0].target, { ...target, name: 'DeepSeek-V4-Pro' })
  const defaultEffort = await service.waitForJob(service.createJob({
    source, key: 'k:1', proofreadTarget: { provider: 'deepseek-account', model: 'deepseek-v4-pro' },
  }).id)
  assert.equal(defaultEffort.status, 'completed', JSON.stringify(defaultEffort.error))
  assert.equal(calls.proof[1].target.reasoningEffort, 'high')
})

test('invalid proofreading model or effort fails before the proofreader is called', async () => {
  let proofCalls = 0
  const { service } = makeService({
    proofreader: async () => {
      proofCalls += 1
      return { translation: proof, warnings: [], uncertain: false }
    },
  })
  const badModel = await service.waitForJob(service.createJob({
    source, key: 'k:0', proofreadTarget: { provider: 'deepseek-account', model: 'not-in-catalog', reasoningEffort: 'low' },
  }).id)
  assert.equal(badModel.status, 'failed')
  assert.equal(badModel.error.code, 'invalid_proofread_target')
  const badEffort = await service.waitForJob(service.createJob({
    source, key: 'k:1', proofreadTarget: { provider: 'deepseek-account', model: 'deepseek-v4-pro', reasoningEffort: 'ultra' },
  }).id)
  assert.equal(badEffort.status, 'failed')
  assert.equal(badEffort.error.code, 'invalid_proofread_effort')
  assert.equal(proofCalls, 0)
  assert.throws(() => service.createJob({ source, proofreadTarget: 'deepseek-flash' }), error => error.code === 'invalid_request')
  assert.throws(() => service.createJob({ source, proofreadTarget: { provider: 'deepseek-account' } }), error => error.code === 'invalid_request')
})

test('proofreading targets are part of the deduplication fingerprint', async () => {
  let sequence = 0
  const { service } = makeService({ idFactory: () => 'job-' + (++sequence) })
  const base = { source, key: 'k:0' }
  const a = service.createJob({ ...base, proofreadTarget: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'low' } })
  const b = service.createJob({ ...base, proofreadTarget: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' } })
  assert.notEqual(a.id, b.id)
  await Promise.all([service.waitForJob(a.id), service.waitForJob(b.id)])
})

function makeHunyuanService(overrides = {}) {
  const calls = { draft: [], proof: [], reference: [], server: [] }
  let running = false
  const draftContext = {
    norms: '规则', confirmedTerms: [{ term: 'capital', matched: 'capital', translation: '首都' }],
    baselineTerms: [], examples: [], translationMemory: [], references: {},
  }
  const hunyuanServer = {
    async status() { return { available: true, running, starting: false, owned: running } },
    async ensureStarted() { calls.server.push('start'); running = true; return { available: true, running: true, starting: false, owned: true } },
    async stop() { calls.server.push('stop'); running = false; return { available: true, running: false, starting: false, owned: false, stopped: true } },
  }
  const service = new TranslationService({
    credentials: fakeCredentials(undefined),
    proofreadModel: DSH_PROOFREAD_TARGET,
    referenceLibrary: {
      buildHunyuanContext(args) { calls.reference.push(['draft', args]); return { ...draftContext, ...args } },
      buildContext(args) { calls.reference.push(['proof', args]); return { ...draftContext, ...args } },
    },
    hunyuanTranslator: async args => {
      calls.draft.push(args)
      return { translation: draft, warnings: [], attempts: 1, draftModel: 'Hy-MT3-Q5' }
    },
    hunyuanServer,
    proofreader: async args => {
      calls.proof.push(args)
      return { translation: proof, warnings: [], uncertain: false, model: { provider: 'p', model: 'm' } }
    },
    idFactory: (() => { let n = 0; return () => 'hy-job-' + (++n) })(),
    now: (() => { let n = 0; return () => 1000 + (++n) })(),
    ...overrides,
  })
  return { service, calls }
}

test('Hunyuan jobs prepare their own reference pack, draft without Youdao credentials, then use the same DSH proofreader', async () => {
  const { service, calls } = makeHunyuanService()
  const before = await service.status()
  assert.equal(before.credentialsConfigured, false)
  assert.equal(before.hunyuanModeAvailable, true)
  assert.equal(before.hunyuan.running, false)

  const created = service.createJob({
    source, key: 'k:0', filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml', project: 'Ad Astra – Origins', provider: 'hunyuan',
  })
  assert.equal(created.provider, 'hunyuan')
  const job = await service.waitForJob(created.id)
  assert.equal(job.status, 'completed', JSON.stringify(job.error))
  assert.equal(job.result.translation, proof)
  assert.equal(job.result.proofread, true)
  assert.equal(job.result.draftProvider, 'hunyuan')
  assert.equal(job.result.unverified, false)
  assert.equal('youdaoWarnings' in job.result, false)
  assert.deepEqual(job.result.draftWarnings, [])
  assert.equal(calls.proof.length, 1)
  assert.equal(calls.proof[0].draft, draft)
  assert.equal(calls.proof[0].draftProvider, 'hunyuan')
  assert.equal(calls.proof[0].metadata.project, 'Ad Astra – Origins')
  assert.equal(calls.draft.length, 1)
  assert.equal(calls.draft[0].source, source)
  assert.equal(calls.draft[0].context.key, 'k:0')
  assert.equal(calls.reference.filter(row => row[0] === 'draft').length, 1)
  assert.equal(calls.reference.filter(row => row[0] === 'proof').length, 1)
  const started = await service.startHunyuan()
  assert.equal(started.running, true)
  assert.equal((await service.status()).hunyuan.running, true)
  const stopped = await service.stopHunyuan()
  assert.equal(stopped.stopped, true)
  assert.deepEqual(calls.server, ['start', 'stop'])
})

test('small-model mode refuses skipProofread and unavailable configurations before creating a job', () => {
  const { service } = makeHunyuanService()
  assert.throws(
    () => service.createJob({ source, key: 'k:0', provider: 'hunyuan', skipProofread: true }),
    error => error.code === 'invalid_request' && /必须经过 DSH 校对/.test(error.message),
  )
  const plain = makeService().service
  assert.throws(
    () => plain.createJob({ source, key: 'k:0', provider: 'hunyuan' }),
    error => error.code === 'hunyuan_unavailable' && error.status === 503,
  )
})

test('Hunyuan draft failure and DSH proofreading failure expose no raw draft and never fall back', async () => {
  let proofCalls = 0
  const badDraft = makeHunyuanService({
    hunyuanTranslator: async () => { throw new GatewayError('hunyuan_bad_result', '混元初稿保护校验失败', 502) },
    proofreader: async () => { proofCalls += 1; return { translation: proof, warnings: [] } },
  })
  const first = await badDraft.service.waitForJob(badDraft.service.createJob({ source, key: 'k:0', provider: 'hunyuan' }).id)
  assert.equal(first.status, 'failed')
  assert.equal(first.error.code, 'hunyuan_bad_result')
  assert.equal(first.result, undefined)
  assert.equal(proofCalls, 0)
  assert.doesNotMatch(JSON.stringify(first), /在首都颁布/)

  const badProof = makeHunyuanService({
    proofreader: async () => { throw new GatewayError('proofread_failed', 'DSH 校对不可用', 502) },
  })
  const second = await badProof.service.waitForJob(badProof.service.createJob({ source, key: 'k:1', provider: 'hunyuan' }).id)
  assert.equal(second.status, 'failed')
  assert.equal(second.error.code, 'proofread_failed')
  assert.equal(second.result, undefined)
  assert.doesNotMatch(JSON.stringify(second), /在首都颁布/)
})

test('Hunyuan reference-preparation errors stop before any model call', async () => {
  let draftCalls = 0
  let proofCalls = 0
  const { service } = makeHunyuanService({
    referenceLibrary: {
      buildHunyuanContext() { throw new Error('规范文件不可读') },
      buildContext() { return {} },
    },
    hunyuanTranslator: async () => { draftCalls += 1; return { translation: draft, warnings: [] } },
    proofreader: async () => { proofCalls += 1; return { translation: proof, warnings: [] } },
  })
  const job = await service.waitForJob(service.createJob({ source, key: 'k:0', provider: 'hunyuan' }).id)
  assert.equal(job.status, 'failed')
  assert.equal(job.error.code, 'hunyuan_prepare_failed')
  assert.match(job.error.message, /规范文件不可读/)
  assert.equal(draftCalls, 0)
  assert.equal(proofCalls, 0)
})

test('completed Hunyuan jobs are not replayed from a previous run', async () => {
  const { service, calls } = makeHunyuanService()
  const first = await service.waitForJob(service.createJob({ source, key: 'k:0', provider: 'hunyuan' }).id)
  const secondCreated = service.createJob({ source, key: 'k:0', provider: 'hunyuan' })
  assert.notEqual(secondCreated.id, first.id)
  assert.equal(secondCreated.reused, undefined)
  const second = await service.waitForJob(secondCreated.id)
  assert.equal(second.status, 'completed')
  assert.equal(calls.draft.length, 2)
  assert.equal(calls.proof.length, 2)
})

test('jobs canonicalize CRLF and surrounding whitespace before drafting and final validation', async () => {
  let proofSource = null
  const { service, calls } = makeService({
    proofreader: async args => {
      proofSource = args.source
      return { translation: '第一行。\n第二行。', warnings: [], uncertain: false, model: { provider: 'p', model: 'm' } }
    },
  })
  const created = service.createJob({ source: '  First line.\r\nSecond line.  ', key: 'k:crlf' })
  const job = await service.waitForJob(created.id)
  assert.equal(job.status, 'completed', JSON.stringify(job.error))
  assert.equal(calls.draft[0].text, 'First line.\nSecond line.')
  assert.equal(proofSource, 'First line.\nSecond line.')
  assert.equal(job.result.translation, '第一行。\n第二行。')
})
