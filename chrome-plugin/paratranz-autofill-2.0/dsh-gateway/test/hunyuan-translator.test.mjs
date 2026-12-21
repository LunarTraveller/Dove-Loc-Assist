import assert from 'node:assert/strict'
import test from 'node:test'
import { createHunyuanTranslator } from '../hunyuan-translator.js'
import { HUNYUAN_GENERATION_DEFAULTS } from '../hunyuan-prompt.js'

const source = 'Enact the §Y Space Exploration Program §! decision on your capital.'
const draft = '在首都颁布§Y太空探索计划§!决议。'
const context = {
  norms: '完整规范仅供校对',
  confirmedTerms: [{ term: 'capital', matched: 'capital', translation: '首都' }],
  baselineTerms: [],
  examples: [{ source: 'Visit the capital.', target: '访问首都。' }],
  translationMemory: [{ source, target: '绝不能泄露的当前词条确认译文' }],
  references: { existing: { value: '绝不能泄露的同键参考' } },
}

function response(state, { ok = true, status = 200 } = {}) {
  return {
    ok, status,
    async json() {
      return {
        choices: [{
          finish_reason: state.finish === undefined ? 'stop' : state.finish,
          message: { content: state.content, ...(state.reasoning ? { reasoning_content: state.reasoning } : {}) },
        }],
      }
    },
  }
}

test('calls the local Hunyuan chat endpoint with the tested protection parameters and restores its draft', async () => {
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) })
    return response({ content: '在首都颁布[[ZH_A]]太空探索计划[[ZH_B]]决议。' })
  }
  const translate = createHunyuanTranslator({ fetchImpl, retryDelayMs: 0 })
  const result = await translate({
    source, key: 'k:0', filePath: 'mod/a_l_english.yml', project: 'Ad Astra – Origins', context,
  })
  assert.equal(result.translation, draft)
  assert.equal(result.attempts, 1)
  assert.equal(result.draftModel, 'Hy-MT3-Q5')
  assert.deepEqual(result.warnings, [])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'http://127.0.0.1:8080/v1/chat/completions')
  assert.equal(requests[0].init.method, 'POST')
  assert.equal(requests[0].init.headers['Content-Type'], 'application/json')
  const { model, messages, ...generation } = requests[0].body
  assert.equal(model, 'Hy-MT3-Q5')
  assert.deepEqual(generation, { ...HUNYUAN_GENERATION_DEFAULTS, stream: false })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].role, 'user')
  assert.match(messages[0].content, /Enact the \[\[ZH_A\]\] Space Exploration Program \[\[ZH_B\]\] decision/)
  assert.match(messages[0].content, /capital 翻译成 首都/)
  assert.doesNotMatch(messages[0].content, /绝不能泄露/)
  assert.doesNotMatch(messages[0].content, /Enact the §Y Space/)
})

test('retries a structurally invalid draft with a new seed and accepts only the later complete result', async () => {
  const bodies = []
  const replies = [
    { content: '在首都颁布[[ZH_A]]太空探索计划决议。' },
    { content: '在首都颁布[[ZH_A]]太空探索计划[[ZH_B]]决议。' },
  ]
  const translate = createHunyuanTranslator({
    retryDelayMs: 0,
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      return response(replies.shift())
    },
  })
  const result = await translate({ source, context })
  assert.equal(result.attempts, 2)
  assert.equal(result.translation, draft)
  assert.equal(bodies.length, 2)
  assert.deepEqual(bodies.map(body => body.seed), [20261220, 20261220 + 104729])
  assert.equal(bodies[0].temperature, 0.7)
  assert.equal(bodies[0].top_p, 1)
  assert.equal(bodies[0].top_k, -1)
  assert.equal(bodies[0].max_tokens, 4096)
})

test('exhausted structural retries fail without returning any raw or partial draft', async () => {
  let calls = 0
  const translate = createHunyuanTranslator({
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls += 1
      return response({ content: '在首都颁布[[ZH_A]]太空探索计划决议。' })
    },
  })
  await assert.rejects(
    () => translate({ source, context }),
    error => error.code === 'hunyuan_bad_result' && error.status === 502 && /连续 3 次/.test(error.message) &&
      !error.message.includes('在首都颁布'),
  )
  assert.equal(calls, 3)
})

test('truncation and reasoning output count as invalid drafts and are retried', async () => {
  const replies = [
    { content: '在首都颁布[[ZH_A]]太空探索计划[[ZH_B]]决议。', finish: 'length' },
    { content: '在首都颁布[[ZH_A]]太空探索计划[[ZH_B]]决议。', reasoning: '先分析原文' },
    { content: '在首都颁布[[ZH_A]]太空探索计划[[ZH_B]]决议。' },
  ]
  const translate = createHunyuanTranslator({ retryDelayMs: 0, fetchImpl: async () => response(replies.shift()) })
  const result = await translate({ source, context })
  assert.equal(result.attempts, 3)
  assert.equal(result.translation, draft)
})

test('local service HTTP failures retry and then surface hunyuan_call_failed', async () => {
  let calls = 0
  const translate = createHunyuanTranslator({
    retryDelayMs: 0,
    fetchImpl: async () => { calls += 1; return response({}, { ok: false, status: 503 }) },
  })
  await assert.rejects(
    () => translate({ source, context }),
    error => error.code === 'hunyuan_call_failed' && error.status === 502 && /HTTP 503/.test(error.message),
  )
  assert.equal(calls, 3)
})

test('an aborted job is cancelled immediately and is not retried or converted into a draft', async () => {
  const started = Promise.withResolvers()
  let calls = 0
  const translate = createHunyuanTranslator({
    retryDelayMs: 0,
    fetchImpl: async (_url, init) => {
      calls += 1
      started.resolve()
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        }, { once: true })
      })
    },
  })
  const controller = new AbortController()
  const pending = translate({ source, context, signal: controller.signal })
  await started.promise
  controller.abort()
  await assert.rejects(() => pending, error => error.code === 'cancelled')
  assert.equal(calls, 1)
})

test('normalizes raw CRLF source and model line endings consistently during draft validation', async () => {
  const crlfSource = 'Line one.\r\nLine two.'
  const translate = createHunyuanTranslator({
    retryDelayMs: 0,
    fetchImpl: async () => response({ content: '第一行。\n第二行。' }),
  })
  const result = await translate({ source: crlfSource, context })
  assert.equal(result.translation, '第一行。\n第二行。')
  assert.equal(result.attempts, 1)
})
