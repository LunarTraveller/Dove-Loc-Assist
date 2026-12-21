import { GatewayError } from './errors.js'

export const DEFAULT_CDP_ENDPOINT = 'http://127.0.0.1:65123/json/list'

const MAX_SOURCE_LENGTH = 5000
const DEFAULT_POLL_MS = 150
const DEFAULT_INPUT_TIMEOUT_MS = 2500
const DEFAULT_TRANSLATION_TIMEOUT_MS = 45000
const DEFAULT_SETTLE_POLLS = 3
const DEFAULT_CONNECT_TIMEOUT_MS = 3000
const DEFAULT_CDP_CALL_TIMEOUT_MS = 5000

export class YoudaoAppError extends GatewayError {
  constructor(code, message, status = 502, details = undefined) {
    super(code, message, status, details)
    this.name = 'YoudaoAppError'
  }
}

function cancelled() {
  return new GatewayError('cancelled', '任务已取消', 499)
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw cancelled()
}

function wait(ms, signal) {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    let timer = null
    const onAbort = () => {
      cleanup()
      reject(cancelled())
    }
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function normalizeText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n')
}

function sameText(actual, expected) {
  return normalizeText(actual) === normalizeText(expected)
}

// The native input may add a visual trailing newline. The Vue keyword remains exact.
function sameDomInput(actual, expected) {
  const left = normalizeText(actual)
  const right = normalizeText(expected)
  return left === right || left === right + '\n'
}

function sameResultSource(actual, expected) {
  if (typeof actual !== 'string') return false
  const left = normalizeText(actual).replace(/\s+/g, ' ').trim()
  const right = normalizeText(expected).replace(/\s+/g, ' ').trim()
  return left.length > 0 && left === right
}

function appError(code, message, status = 502, details = undefined) {
  return new YoudaoAppError('youdao_app_' + code, message, status, details)
}

function normalizeFailure(error, signal) {
  if (error instanceof GatewayError) return error
  if (signal?.aborted || error?.name === 'AbortError') return cancelled()
  return appError('failed', '有道翻译软件读写失败：' + (error?.message || String(error)))
}

class AsyncMutex {
  constructor() {
    this.locked = false
    this.waiters = []
  }

  acquire(signal, waitMs) {
    throwIfAborted(signal)
    if (!this.locked) {
      this.locked = true
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      let timer = null
      const waiter = {}
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        this.#remove(waiter)
        cleanup()
        reject(cancelled())
      }
      waiter.resolve = () => {
        cleanup()
        resolve()
      }
      if (waitMs !== undefined) {
        timer = setTimeout(() => {
          this.#remove(waiter)
          cleanup()
          reject(appError('busy', '有道翻译软件正在被另一个任务使用，请稍后重试。', 409))
        }, waitMs)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  release() {
    const next = this.waiters.shift()
    if (next) next.resolve()
    else this.locked = false
  }

  #remove(waiter) {
    const index = this.waiters.indexOf(waiter)
    if (index >= 0) this.waiters.splice(index, 1)
  }
}

function baseSnapshot(state) {
  return {
    ready: Boolean(state?.ready),
    input: state?.input ?? '',
    output: state?.output ?? '',
    keyword: state?.keyword ?? null,
    requestId: state?.requestId ?? null,
    loading: state?.loading === true,
    sseLoading: state?.sseLoading === true,
    enhancing: state?.enhancing === true,
    isHasResult: state?.isHasResult === true,
    isOnline: state?.isOnline,
    resultCode: state?.resultCode,
    resultSrc: state?.resultSrc ?? null,
  }
}

/**
 * Feed one source to the Youdao desktop app through a supplied page session
 * and wait for a *new* request to finish. Only this task's output is accepted.
 */
export async function translateWithAppSession(session, text, options = {}) {
  const signal = options.signal
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS
  const inputTimeoutMs = options.inputTimeoutMs ?? DEFAULT_INPUT_TIMEOUT_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TRANSLATION_TIMEOUT_MS
  const settlePolls = options.settlePolls ?? DEFAULT_SETTLE_POLLS
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new GatewayError('invalid_request', 'source 不能为空', 400)
  }
  if (text.length > MAX_SOURCE_LENGTH) {
    throw new GatewayError('invalid_request', `source 超过有道翻译软件原文框的 ${MAX_SOURCE_LENGTH} 字符上限`, 400)
  }
  throwIfAborted(signal)
  const baseline = baseSnapshot(await session.snapshot(signal))
  const baselineIdle = !String(baseline.input ?? '').trim() && !String(baseline.keyword ?? '').trim()
  if (!baseline.ready && !baselineIdle) {
    throw appError('incompatible', '未能读取有道翻译软件主窗口的原文／译文状态；可能是软件版本或页面结构已变化，本次未填入。', 503)
  }
  if (baseline.isOnline === false) {
    throw appError('offline', '有道翻译软件当前处于离线状态，本次未填入。', 503)
  }

  // Keep the finished source/translation in the app after the browser fill.
  // When the next entry arrives, the old source is still here: clear it once
  // before writing the new source. This also retriggers an identical source.
  if (!baselineIdle) {
    await session.write('', signal)
    const clearDeadline = Date.now() + inputTimeoutMs
    let cleared = false
    while (Date.now() < clearDeadline) {
      await wait(pollIntervalMs, signal)
      const state = baseSnapshot(await session.snapshot(signal))
      if (!state.ready) continue
      if (!String(state.keyword ?? '').trim() && !String(state.input ?? '').trim()) {
        cleared = true
        break
      }
    }
    if (!cleared) {
      throw appError('clear_failed', '切换词条前未能清空有道翻译软件原文框，本次未写入新的原文。请手动清空后重试。', 502)
    }
  }

  await session.write(text, signal)

  const confirmDeadline = Date.now() + inputTimeoutMs
  let confirmed = false
  while (Date.now() < confirmDeadline) {
    await wait(pollIntervalMs, signal)
    const state = baseSnapshot(await session.snapshot(signal))
    if (!state.ready) continue
    if (sameText(state.keyword, text) && sameDomInput(state.input, text)) {
      confirmed = true
      break
    }
  }
  if (!confirmed) {
    throw appError('input_mismatch', '有道翻译软件原文框没有确认写入本次原文，未使用其译文。请检查软件状态后重试。')
  }

  const deadline = Date.now() + timeoutMs
  let requestId = null
  let stableText = ''
  let stableCount = 0
  while (Date.now() < deadline) {
    await wait(pollIntervalMs, signal)
    const state = baseSnapshot(await session.snapshot(signal))
    if (!state.ready) {
      // Vue can briefly tear down a component while the page rerenders.
      // Keep waiting; a stale result still cannot pass the new-request check.
      stableText = ''
      stableCount = 0
      continue
    }
    if (state.isOnline === false) {
      throw appError('offline', '有道翻译软件当前处于离线状态，本次未填入。', 503)
    }
    if (!sameText(state.keyword, text) || !sameDomInput(state.input, text)) {
      throw appError('input_changed', '等待译文时有道翻译软件原文框被其他任务改写，已丢弃本次结果。', 409)
    }

    const isNewRequest = baseline.requestId === null
      ? Boolean(state.requestId)
      : Boolean(state.requestId) && state.requestId !== baseline.requestId
    if (!isNewRequest) continue
    if (state.requestId !== requestId) {
      // A clear-then-write may briefly produce an intermediate request id.
      // Follow the latest request and reset stability; source checks below
      // still reject any output that does not belong to this source.
      requestId = state.requestId
      stableText = ''
      stableCount = 0
      continue
    }
    if (state.resultCode !== undefined && state.resultCode !== null && state.resultCode !== 0) {
      throw appError('translation_failed', `有道翻译软件返回了错误状态（${state.resultCode}），本次未填入。`)
    }

    const idle = !state.loading && !state.sseLoading && !state.enhancing
    const output = String(state.output ?? '').trim()
    if (idle && state.isHasResult && output.length > 0) {
      if (!sameResultSource(state.resultSrc, text)) {
        throw appError('result_mismatch', '有道翻译软件返回的译文来源与本次原文不一致，已拒绝使用。')
      }
      if (output === stableText) stableCount += 1
      else {
        stableText = output
        stableCount = 1
      }
      if (stableCount >= settlePolls) {
        return {
          translation: stableText,
          warnings: [],
        }
      }
    } else {
      stableText = ''
      stableCount = 0
    }
  }
  throw appError('timeout', '等待有道翻译软件返回本次译文超时，未使用旧译文。请检查软件状态后重试。', 504)
}

function snapshotExpression() {
  return `(() => {
    function findTextTranslate() {
      const root = document.querySelector('#app')
      if (!root) return null
      const seen = new Set()
      function visit(component) {
        if (!component || seen.has(component)) return null
        seen.add(component)
        const name = component.type && (component.type.__name || component.type.name)
        if (name === 'TextTranslate') return component
        function visitVNode(vnode) {
          if (!vnode || typeof vnode !== 'object') return null
          if (vnode.component) {
            const hit = visit(vnode.component)
            if (hit) return hit
          }
          if (vnode.suspense && vnode.suspense.activeBranch) {
            const hit = visitVNode(vnode.suspense.activeBranch)
            if (hit) return hit
          }
          if (Array.isArray(vnode.children)) {
            for (const child of vnode.children) {
              const hit = visitVNode(child)
              if (hit) return hit
            }
          }
          if (Array.isArray(vnode.dynamicChildren)) {
            for (const child of vnode.dynamicChildren) {
              const hit = visitVNode(child)
              if (hit) return hit
            }
          }
          return null
        }
        return visitVNode(component.subTree)
      }
      const instance = (root.__vue_app__ && root.__vue_app__._instance) ||
        (root._vnode && root._vnode.component)
      return visit(instance)
    }
    const input = document.querySelector('#js_fanyi_input')
    const output = document.querySelector('#js_fanyi_output_resultOutput')
    const component = findTextTranslate()
    const data = component && component.proxy && component.proxy.$data
    const result = data && data.data && data.data.result
    const rows = result && Array.isArray(result.translateResult)
      ? result.translateResult.flat().filter(item => item && typeof item === 'object')
      : null
    return {
      ready: Boolean(input && output && data),
      input: input ? input.innerText : '',
      output: output ? output.innerText : '',
      keyword: data ? data.source && data.source.init && data.source.init.keyword : null,
      requestId: result && result.requestId ? result.requestId : null,
      loading: Boolean(data && data.loading === true),
      sseLoading: Boolean(result && result.sseLoading === true),
      enhancing: Boolean(result && result.enhancing === true),
      isHasResult: Boolean(result && result.isHasResult === true),
      isOnline: data ? data.isOnline : undefined,
      resultCode: result ? result.code : undefined,
      resultSrc: rows ? rows.map(item => item.src || '').join('') : null
    }
  })()`
}

const FOCUS_SOURCE_EXPRESSION = `(() => {
  const input = document.querySelector('#js_fanyi_input')
  if (!input) return false
  input.focus()
  getSelection().selectAllChildren(input)
  return true
})()`

function fetchWithTimeout(fetchImpl, url, timeoutMs, signal) {
  const controller = new AbortController()
  let timer = null
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) controller.abort()
  timer = setTimeout(() => controller.abort(), timeoutMs)
  const cleanup = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  return fetchImpl(url, { method: 'GET', cache: 'no-store', signal: controller.signal })
    .finally(cleanup)
}

/**
 * Connect to the CEF DevTools endpoint exposed by the running Youdao desktop
 * app. This is intentionally a loopback-only, internal interface.
 */
export async function openYoudaoAppSession(options = {}) {
  const endpoint = options.endpoint || DEFAULT_CDP_ENDPOINT
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CDP_CALL_TIMEOUT_MS
  const signal = options.signal
  if (typeof fetchImpl !== 'function' || typeof WebSocketImpl !== 'function') {
    throw appError('unavailable', '当前 DSH 运行时缺少读取有道翻译软件所需的 fetch 或 WebSocket。', 503)
  }
  throwIfAborted(signal)
  let response
  try {
    response = await fetchWithTimeout(fetchImpl, endpoint, connectTimeoutMs, signal)
  } catch (error) {
    if (signal?.aborted) throw cancelled()
    throw appError('unreachable', '无法连接有道翻译软件的本机调试接口。请确认已启动有道翻译并打开主窗口，且版本仍提供 127.0.0.1:65123 调试端口。', 503)
  }
  if (!response.ok) {
    throw appError('unreachable', `有道翻译软件的本机调试接口返回 HTTP ${response.status}，请检查软件状态。`, 503)
  }
  let pages
  try {
    pages = await response.json()
  } catch {
    throw appError('incompatible', '有道翻译软件的本机调试接口返回了无法解析的内容。', 503)
  }
  if (!Array.isArray(pages)) {
    throw appError('incompatible', '有道翻译软件的本机调试接口没有返回页面列表。', 503)
  }
  const target = pages.find(page => page?.type === 'page' && typeof page.title === 'string' && page.title.includes('主窗口'))
  if (!target || typeof target.webSocketDebuggerUrl !== 'string') {
    throw appError('main_window_missing', '已连接有道翻译软件调试接口，但没有找到“主窗口”。请把有道翻译切到文本翻译主窗口后重试。', 503)
  }

  let socket
  try {
    socket = new WebSocketImpl(target.webSocketDebuggerUrl)
  } catch {
    throw appError('incompatible', '无法建立有道翻译软件主窗口的本机连接。', 503)
  }
  await new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const finish = (error) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve()
    }
    const onAbort = () => finish(cancelled())
    timer = setTimeout(() => finish(appError('connect_timeout', '连接有道翻译软件主窗口超时，请重试。', 504)), connectTimeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    socket.addEventListener('open', () => finish(), { once: true })
    socket.addEventListener('error', () => finish(appError('unreachable', '无法连接有道翻译软件主窗口，请确认软件仍在运行。', 503)), { once: true })
  })

  let sequence = 0
  const pending = new Map()
  const rejectPending = error => {
    for (const item of pending.values()) {
      item.cleanup()
      item.reject(error)
    }
    pending.clear()
  }
  const send = (method, params = {}, sendSignal, timeoutMs = callTimeoutMs) => {
    try {
      throwIfAborted(sendSignal)
    } catch (error) {
      return Promise.reject(error)
    }
    return new Promise((resolve, reject) => {
      const id = ++sequence
      let timer = null
      const onAbort = () => {
        const item = pending.get(id)
        if (item) {
          pending.delete(id)
          item.cleanup()
          reject(cancelled())
        }
      }
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer)
        sendSignal?.removeEventListener('abort', onAbort)
      }
      timer = setTimeout(() => {
        const item = pending.get(id)
        if (item) {
          pending.delete(id)
          item.cleanup()
          reject(appError('cdp_timeout', '有道翻译软件主窗口响应超时，请重试。', 504))
        }
      }, timeoutMs)
      sendSignal?.addEventListener('abort', onAbort, { once: true })
      pending.set(id, {
        cleanup,
        resolve: value => {
          cleanup()
          resolve(value)
        },
        reject: error => {
          cleanup()
          reject(error)
        },
      })
      try {
        socket.send(JSON.stringify({ id, method, params }))
      } catch {
        pending.delete(id)
        cleanup()
        reject(appError('disconnected', '与有道翻译软件主窗口的连接中断，请重试。', 503))
      }
    })
  }
  socket.addEventListener('message', event => {
    let message
    try {
      const raw = typeof event.data === 'string' ? event.data : String(event.data)
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (!message || !message.id || !pending.has(message.id)) return
    const item = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) {
      item.reject(appError('cdp_error', `有道翻译软件主窗口拒绝了读取请求（${message.error.message || '未知错误'}）。`, 502))
    } else {
      item.resolve(message.result)
    }
  })
  socket.addEventListener('close', () => {
    rejectPending(appError('disconnected', '与有道翻译软件主窗口的连接已关闭，请重试。', 503))
  })

  const evaluate = async (expression, sendSignal) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sendSignal)
    if (result?.exceptionDetails) {
      throw appError('page_error', '有道翻译软件主窗口页面读取失败，可能是软件版本已变化。', 503)
    }
    return result?.result?.value
  }

  return {
    async snapshot(sendSignal) {
      return evaluate(snapshotExpression(), sendSignal)
    },
    async write(text, sendSignal) {
      const focused = await evaluate(FOCUS_SOURCE_EXPRESSION, sendSignal)
      if (!focused) throw appError('unavailable', '没有找到有道翻译软件的原文输入框。', 503)
      await send('Input.insertText', { text }, sendSignal)
    },
    close() {
      rejectPending(appError('disconnected', '与有道翻译软件主窗口的连接已关闭。', 503))
      try { socket.close() } catch {}
    },
  }
}

/**
 * Serializes access to the single Youdao main window. The lock is held only
 * while a job is taking its draft; DSH proofreading runs outside the lock.
 */
export class YoudaoAppTranslator {
  constructor(options = {}) {
    this.endpoint = options.endpoint || DEFAULT_CDP_ENDPOINT
    this.fetchImpl = options.fetchImpl || globalThis.fetch
    this.WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket
    this.openSession = options.openSession || (signal => openYoudaoAppSession({
      endpoint: this.endpoint,
      fetchImpl: this.fetchImpl,
      WebSocketImpl: this.WebSocketImpl,
      signal,
      connectTimeoutMs: options.connectTimeoutMs,
      callTimeoutMs: options.callTimeoutMs,
    }))
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS
    this.inputTimeoutMs = options.inputTimeoutMs ?? DEFAULT_INPUT_TIMEOUT_MS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TRANSLATION_TIMEOUT_MS
    this.settlePolls = options.settlePolls ?? DEFAULT_SETTLE_POLLS
    this.lock = new AsyncMutex()
  }

  async translate({ text, signal }) {
    await this.lock.acquire(signal)
    let session
    try {
      throwIfAborted(signal)
      session = await this.openSession(signal)
      return await translateWithAppSession(session, text, {
        signal,
        pollIntervalMs: this.pollIntervalMs,
        inputTimeoutMs: this.inputTimeoutMs,
        timeoutMs: this.timeoutMs,
        settlePolls: this.settlePolls,
      })
    } catch (error) {
      throw normalizeFailure(error, signal)
    } finally {
      session?.close?.()
      this.lock.release()
    }
  }

}
