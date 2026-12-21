import { GatewayError } from './errors.js'
import { validateCandidate } from './validation.js'
import {
  HUNYUAN_GENERATION_DEFAULTS,
  HUNYUAN_MODEL,
  buildHunyuanPrompt,
  restoreProtected,
} from './hunyuan-prompt.js'

const DEFAULT_BASE_URL = 'http://127.0.0.1:8080'
const DEFAULT_TIMEOUT_MS = 120000
const SEED_STEP = 104729

function cancelledError() {
  return new GatewayError('cancelled', '任务已取消', 499)
}

function wait(ms, signal) {
  if (!ms) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(cancelledError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function timedSignal(externalSignal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort()
  if (externalSignal?.aborted) controller.abort()
  else externalSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onAbort)
    },
  }
}

/**
 * A protected local-model drafter. It only produces a machine draft and never
 * falls back to an unvalidated response. The actual server lifecycle is owned
 * by HunyuanServer; this function only talks HTTP to an already-ready server.
 */
export function createHunyuanTranslator(options = {}) {
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const model = options.model || HUNYUAN_MODEL
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 2
  const retryDelayMs = options.retryDelayMs === undefined ? 250 : options.retryDelayMs
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is required')

  async function translate({ source, key = '', filePath = '', project = '', context = {}, signal }) {
    const canonicalSource = String(source || '').replace(/\r\n?/g, '\n').trim()
    const prepared = buildHunyuanPrompt({ source, key, filePath, project, context })
    let lastReason = '没有收到模型响应'
    let lastKind = 'call'
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (signal?.aborted) throw cancelledError()
      const requestSignal = timedSignal(signal, timeoutMs)
      const payload = {
        model,
        messages: [{ role: 'user', content: prepared.prompt }],
        ...HUNYUAN_GENERATION_DEFAULTS,
        seed: HUNYUAN_GENERATION_DEFAULTS.seed + attempt * SEED_STEP,
        stream: false,
      }
      let response
      let data
      try {
        response = await fetchImpl(baseUrl + '/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
          signal: requestSignal.signal,
        })
        if (!response.ok) {
          lastReason = `混元服务返回 HTTP ${response.status}`
          lastKind = 'call'
        } else {
          try {
            data = await response.json()
          } catch {
            lastReason = '混元服务返回了无法解析的 JSON'
            lastKind = 'call'
          }
        }
      } catch (error) {
        if (signal?.aborted) throw cancelledError()
        lastKind = requestSignal.timedOut() ? 'timeout' : 'call'
        lastReason = requestSignal.timedOut()
          ? '等待混元响应超时'
          : '无法连接本机混元（MT3）服务'
      } finally {
        requestSignal.dispose()
      }
      if (signal?.aborted) throw cancelledError()

      if (data) {
        lastKind = 'bad'
        const choice = Array.isArray(data.choices) ? data.choices[0] : null
        const message = choice?.message || {}
        const raw = typeof message.content === 'string' ? message.content : ''
        if (choice?.finish_reason !== 'stop') {
          lastReason = `模型未正常结束（${choice?.finish_reason || '缺少结束原因'}）`
        } else if (message.reasoning_content) {
          lastReason = '模型输出混入了思考内容'
        } else {
          const restored = restoreProtected(raw, prepared.tokens)
          if (restored.missing.length > 0 || restored.unexpected.length > 0) {
            lastReason = `保护占位符不完整（缺少 ${restored.missing.length} 个，残留 ${restored.unexpected.length} 个）`
          } else {
            try {
              const validation = validateCandidate(canonicalSource, restored.translation)
              if (signal?.aborted) throw cancelledError()
              return {
                translation: restored.translation,
                warnings: validation.warnings,
                attempts: attempt + 1,
                protectedCount: validation.protectedCount,
                draftModel: model,
                draftEndpoint: baseUrl,
              }
            } catch (error) {
              if (error instanceof GatewayError && error.code === 'cancelled') throw error
              lastReason = error instanceof GatewayError
                ? error.message
                : '初稿未通过保护片段校验'
            }
          }
        }
      }

      if (attempt < maxRetries) {
        try {
          await wait(retryDelayMs, signal)
        } catch (error) {
          if (error instanceof GatewayError && error.code === 'cancelled') throw error
          throw error
        }
      }
    }
    if (lastKind === 'timeout') {
      throw new GatewayError('hunyuan_timeout', `混元（MT3）初译超时（已尝试 ${maxRetries + 1} 次），未填入。`, 504)
    }
    if (lastKind === 'call') {
      throw new GatewayError('hunyuan_call_failed', `混元（MT3）初译调用失败（已尝试 ${maxRetries + 1} 次）：${lastReason}。未填入。`, 502)
    }
    throw new GatewayError('hunyuan_bad_result', `混元（MT3）连续 ${maxRetries + 1} 次未返回结构合格的初稿：${lastReason}。未交给 DSH 校对，也未填入。`, 502)
  }
  return translate
}
