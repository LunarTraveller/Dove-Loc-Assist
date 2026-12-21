import assert from 'node:assert/strict'
import test from 'node:test'
import {
  YoudaoAppTranslator,
  translateWithAppSession,
} from '../youdao-app.js'

const OLD_SOURCE = 'Old question.'
const SOURCE = 'The fleet will depart at dawn.'
const FINAL = '舰队将在黎明出发。'

function state(overrides = {}) {
  return {
    ready: true,
    input: OLD_SOURCE,
    output: '旧译文。',
    keyword: OLD_SOURCE,
    requestId: 'old-request',
    loading: false,
    sseLoading: false,
    enhancing: false,
    isHasResult: true,
    isOnline: true,
    resultCode: 0,
    resultSrc: OLD_SOURCE,
    ...overrides,
  }
}

function sequenceSession(snapshots) {
  const writes = []
  let index = 0
  return {
    writes,
    async snapshot() {
      return snapshots[Math.min(index++, snapshots.length - 1)]
    },
    async write(text) {
      writes.push(text)
    },
    close() {},
  }
}

function successSnapshots() {
  return [
    state(),
    state({ input: '', keyword: '', output: '旧译文。' }),
    state({ input: SOURCE, keyword: SOURCE, output: '旧译文。' }),
    state({ input: SOURCE, keyword: SOURCE, output: '旧译文。' }),
    state({ ready: false }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: '', isHasResult: false, sseLoading: true, resultSrc: null }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: '舰队将在', isHasResult: false, sseLoading: true, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE, enhancing: true }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
  ]
}

test('APP translation clears the previous source before writing the next entry, then waits for new stable output', async () => {
  const session = sequenceSession(successSnapshots())
  const result = await translateWithAppSession(session, SOURCE, {
    pollIntervalMs: 1, inputTimeoutMs: 100, timeoutMs: 300, settlePolls: 2,
  })
  assert.equal(result.translation, FINAL)
  assert.deepEqual(session.writes, ['', SOURCE])
})

test('APP translation rejects a request that never produces a new result', async () => {
  const session = sequenceSession([
    state(),
    state({ input: '', keyword: '', requestId: 'old-request' }),
    state({ input: SOURCE, keyword: SOURCE }),
  ])
  await assert.rejects(
    translateWithAppSession(session, SOURCE, { pollIntervalMs: 1, inputTimeoutMs: 20, timeoutMs: 30 }),
    error => error.code === 'youdao_app_timeout'
  )
  assert.deepEqual(session.writes, ['', SOURCE])
})

test('the same source already in the app is cleared and retriggered rather than reused as stale output', async () => {
  const oldFinal = '上一次的旧结果。'
  const session = sequenceSession([
    state({ input: SOURCE, keyword: SOURCE, requestId: 'old-request', output: oldFinal, resultSrc: SOURCE }),
    state({ input: '', keyword: '', requestId: 'old-request', output: oldFinal, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'old-request', output: oldFinal, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: '', isHasResult: false, sseLoading: true, resultSrc: null }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
  ])
  const result = await translateWithAppSession(session, SOURCE, {
    pollIntervalMs: 1, inputTimeoutMs: 100, timeoutMs: 300, settlePolls: 2,
  })
  assert.equal(result.translation, FINAL)
  assert.notEqual(result.translation, oldFinal)
  assert.deepEqual(session.writes, ['', SOURCE])
})

test('APP translation refuses an input the app did not confirm', async () => {
  const session = sequenceSession([
    state({ input: '', keyword: '', output: '', requestId: null, isHasResult: false, resultSrc: null }),
    state({ input: SOURCE, keyword: 'truncated', output: '', requestId: null, isHasResult: false, resultSrc: null }),
  ])
  await assert.rejects(
    translateWithAppSession(session, SOURCE, { pollIntervalMs: 1, inputTimeoutMs: 20, timeoutMs: 100 }),
    error => error.code === 'youdao_app_input_mismatch'
  )
  assert.deepEqual(session.writes, [SOURCE])
})

test('APP translation does not write the new source when clearing the old source cannot be confirmed', async () => {
  const session = sequenceSession([
    state(),
    state({ input: 'still here', keyword: 'still here' }),
  ])
  await assert.rejects(
    translateWithAppSession(session, SOURCE, { pollIntervalMs: 1, inputTimeoutMs: 20, timeoutMs: 100 }),
    error => error.code === 'youdao_app_clear_failed'
  )
  assert.deepEqual(session.writes, [''])
})

test('APP translation can start from the empty placeholder where the Vue translate component is not yet mounted', async () => {
  const session = sequenceSession([
    state({ ready: false, input: '', output: '', keyword: '', requestId: null, isHasResult: false, resultSrc: null }),
    state({ ready: true, input: SOURCE, keyword: SOURCE, requestId: null, output: '', isHasResult: false, sseLoading: true, resultSrc: null }),
    state({ ready: true, input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: '', isHasResult: false, sseLoading: true, resultSrc: null }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
    state({ input: SOURCE, keyword: SOURCE, requestId: 'new-request', output: FINAL, resultSrc: SOURCE }),
  ])
  const result = await translateWithAppSession(session, SOURCE, {
    pollIntervalMs: 1, inputTimeoutMs: 100, timeoutMs: 300, settlePolls: 2,
  })
  assert.equal(result.translation, FINAL)
  assert.deepEqual(session.writes, [SOURCE])
})

test('APP translation can be cancelled while waiting for the app', async () => {
  const session = sequenceSession([
    state({ ready: false, input: '', keyword: '', output: '', requestId: null, isHasResult: false, resultSrc: null }),
    state({ input: SOURCE, keyword: SOURCE, requestId: null, output: '', isHasResult: false, sseLoading: true, resultSrc: null }),
  ])
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 5)
  await assert.rejects(
    translateWithAppSession(session, SOURCE, {
      signal: controller.signal, pollIntervalMs: 2, inputTimeoutMs: 100, timeoutMs: 1000,
    }),
    error => error.code === 'cancelled'
  )
})

test('the desktop app translator serializes concurrent jobs and closes every session', async () => {
  let activeSessions = 0
  let maxActive = 0
  const closed = []
  let call = 0
  const translator = new YoudaoAppTranslator({
    pollIntervalMs: 1,
    inputTimeoutMs: 100,
    timeoutMs: 300,
    settlePolls: 2,
    openSession: async () => {
      call += 1
      activeSessions += 1
      maxActive = Math.max(maxActive, activeSessions)
      const session = sequenceSession(successSnapshots())
      session.close = () => {
        activeSessions -= 1
        closed.push(call)
      }
      return session
    },
  })
  const [one, two] = await Promise.all([
    translator.translate({ text: SOURCE }),
    translator.translate({ text: SOURCE }),
  ])
  assert.equal(one.translation, FINAL)
  assert.equal(two.translation, FINAL)
  assert.equal(maxActive, 1)
  assert.deepEqual(closed.sort((a, b) => a - b), [1, 2])
})
