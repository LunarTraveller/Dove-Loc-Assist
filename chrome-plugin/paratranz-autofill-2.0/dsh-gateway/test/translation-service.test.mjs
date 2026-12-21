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
