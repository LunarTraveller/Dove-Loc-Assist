import { createHash, randomUUID } from 'node:crypto'

export const ENDPOINT = 'https://openapi.youdao.com/api'
export const MAX_INPUT_CHARS = 5000
export const CREDENTIAL_KEY = 'youdao-draft/default'

const ERROR_TEXT = {
  '101': '缺少必填参数',
  '102': '不支持的语言类型',
  '103': '单次翻译文本过长（最多 5000 字符）',
  '108': '应用ID无效；请检查应用ID，并确认应用平台类型为 API',
  '110': '应用未绑定文本翻译服务；请在有道控制台检查应用的服务绑定',
  '111': '开发者账号无效',
  '113': '待翻译文本为空',
  '202': '签名校验失败；请检查应用ID、应用密钥和系统时间',
  '203': '访问IP不在应用允许的IP列表中',
  '205': '接入方式与应用平台类型不一致；请确认应用平台类型为 API',
  '206': '时间戳无效；请检查系统时间',
  '207': '重放请求；请稍后重试',
  '302': '翻译查询失败',
  '303': '有道服务端异常，请稍后重试',
  '304': '翻译失败，请稍后重试',
  '309': 'domain 参数错误',
  '310': '未开通领域翻译服务；请省略 domain，或联系有道客服',
  '401': '账户已欠费，请充值',
  '411': '访问频率受限，请稍后重试',
  '412': '长请求过于频繁，请稍后重试',
}

const PROTECTED_SOURCE = String.raw`£[^£\s]+£|£[A-Za-z][A-Za-z0-9_.]*|\$[^$\r\n]*\$|\[[^\]\r\n]*\]|§[^\r\n]|\\[\s\S]|\r\n|\r|\n`
const HTML_PLACEHOLDER_SOURCE = String.raw`<\s*ph\s+id\s*=\s*["“”'‘’]?\s*([0-9]+)\s*["“”'‘’]?\s*/\s*>`

export class YoudaoError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'YoudaoError'
    this.code = code
  }
}

export function inputForSign(q) {
  const length = q.length
  if (length <= 20) return q
  return q.slice(0, 10) + length + q.slice(-10)
}

export function signV3(appKey, appSecret, q, salt, curtime) {
  return createHash('sha256')
    .update(appKey + inputForSign(q) + salt + curtime + appSecret, 'utf8')
    .digest('hex')
}

function splitOuterWhitespace(text) {
  const core = text.trim()
  if (!core) return { leading: text, core: '', trailing: '' }
  const start = text.indexOf(core)
  return {
    leading: text.slice(0, start),
    core,
    trailing: text.slice(start + core.length),
  }
}

/**
 * Replace protected spans with placeholders before sending to Youdao.
 * `brace` placeholders (`{{0}}`) generally produce the most fluent draft;
 * `tag` placeholders (`<ph id="0"/>`) are a fallback when Youdao drops or
 * rewrites the brace form. Live probes showed that Youdao sometimes changes
 * quotes or inserts whitespace inside the tag, so tag restoration tolerates
 * those changes.
 */
export function makeProtection(text, style = 'brace') {
  const matches = []
  const pattern = new RegExp(PROTECTED_SOURCE, 'g')
  for (let match; (match = pattern.exec(text));) {
    matches.push({ start: match.index, end: match.index + match[0].length, literal: match[0] })
  }
  const segments = []
  const literals = []
  const tokens = []
  const maskedParts = []
  let last = 0
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index]
    const token = style === 'tag' ? `<ph id="${index}"/>` : `{{${index}}}`
    segments.push(text.slice(last, match.start))
    maskedParts.push(text.slice(last, match.start), token)
    literals.push(match.literal)
    tokens.push(token)
    last = match.end
  }
  segments.push(text.slice(last))
  maskedParts.push(text.slice(last))
  return { style, masked: maskedParts.join(''), segments, literals, tokens }
}

export function tryRestore(maskedTranslation, plan) {
  if (plan.style === 'tag') return restoreTags(maskedTranslation, plan)
  const positions = []
  for (let index = 0; index < plan.tokens.length; index++) {
    const token = plan.tokens[index]
    const first = maskedTranslation.indexOf(token)
    if (first < 0) return { ok: false, reason: 'missing', index }
    if (maskedTranslation.indexOf(token, first + token.length) >= 0) {
      return { ok: false, reason: 'duplicate', index }
    }
    positions.push(first)
  }
  let text = maskedTranslation
  for (let index = 0; index < plan.tokens.length; index++) {
    text = text.split(plan.tokens[index]).join(plan.literals[index])
  }
  const ordered = positions.every((position, index) => index === 0 || position > positions[index - 1])
  return { ok: true, text, reordered: !ordered }
}

function restoreTags(maskedTranslation, plan) {
  const counts = new Array(plan.tokens.length).fill(0)
  const positions = new Array(plan.tokens.length).fill(-1)
  let invalid = false
  const text = maskedTranslation.replace(new RegExp(HTML_PLACEHOLDER_SOURCE, 'gi'), (whole, id, offset) => {
    const index = Number(id)
    if (!Number.isInteger(index) || index < 0 || index >= plan.tokens.length) {
      invalid = true
      return whole
    }
    counts[index] += 1
    positions[index] = offset
    return plan.literals[index]
  })
  if (invalid) return { ok: false, reason: 'unknown-tag' }
  const missing = counts.findIndex(count => count !== 1)
  if (missing >= 0) return { ok: false, reason: counts[missing] === 0 ? 'missing' : 'duplicate', index: missing }
  const ordered = positions.every((position, index) => index === 0 || position > positions[index - 1])
  return { ok: true, text, reordered: !ordered }
}

function legacyIconWarning(plan) {
  return plan.literals.some(literal => literal.startsWith('£') && !literal.endsWith('£'))
    ? ['检测到旧式单个 £XXX 图标引用；初译原样保留了它，校对时请按规范补成 £XXX£。']
    : []
}

export function normalizeCredentials(options) {
  const appKey = typeof options.appKey === 'string' ? options.appKey.trim() : ''
  const appSecret = typeof options.appSecret === 'string' ? options.appSecret.trim() : ''
  if (!appKey || !appSecret) {
    throw new YoudaoError('NO_CREDENTIALS', '尚未配置有道智云的 appKey/appSecret')
  }
  return { appKey, appSecret }
}

export async function callYoudao(q, options) {
  const { appKey, appSecret } = normalizeCredentials(options)
  if (typeof q !== 'string' || q.length === 0) {
    throw new YoudaoError('EMPTY_TEXT', '待翻译文本为空')
  }
  if (q.length > MAX_INPUT_CHARS) {
    throw new YoudaoError('TOO_LONG', `待翻译文本为 ${q.length} 字符，超过有道单次 ${MAX_INPUT_CHARS} 字符的上限；请拆分后重试`)
  }

  const {
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs = 20000,
    now = Date.now,
    endpoint = ENDPOINT,
  } = options
  if (typeof fetchImpl !== 'function') throw new YoudaoError('NO_FETCH', '当前运行环境没有 fetch')

  const salt = randomUUID()
  const curtime = String(Math.floor(now() / 1000))
  const sign = signV3(appKey, appSecret, q, salt, curtime)
  const body = new URLSearchParams({
    q,
    from: 'en',
    to: 'zh-CHS',
    appKey,
    salt,
    curtime,
    sign,
    signType: 'v3',
    strict: 'true',
  })

  const controller = new AbortController()
  let timedOut = false
  const abort = () => controller.abort()
  if (signal) {
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  let response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: controller.signal,
    })
  } catch (error) {
    if (timedOut) throw new YoudaoError('TIMEOUT', `有道接口请求超时（${timeoutMs} 毫秒）`)
    if (signal?.aborted) throw new YoudaoError('ABORTED', '有道翻译请求已取消')
    const reason = error?.cause?.code ?? error?.message ?? String(error)
    throw new YoudaoError('NETWORK', `无法连接有道接口：${reason}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }

  if (!response.ok) throw new YoudaoError('HTTP_' + response.status, `有道接口返回 HTTP ${response.status}`)
  let data
  try {
    data = await response.json()
  } catch {
    throw new YoudaoError('BAD_RESPONSE', '有道接口返回了无法解析的 JSON')
  }
  const errorCode = String(data?.errorCode ?? 'UNKNOWN')
  if (errorCode !== '0') {
    const meaning = ERROR_TEXT[errorCode] ?? '未知有道错误，请查阅官方错误码表'
    throw new YoudaoError('ERR_' + errorCode, `有道翻译失败（errorCode=${errorCode}）：${meaning}`)
  }
  if (!Array.isArray(data.translation) || typeof data.translation[0] !== 'string') {
    throw new YoudaoError('BAD_RESPONSE', '有道接口成功返回，但 translation 中没有可用的译文')
  }
  return data.translation[0]
}

async function translatePlain(segment, options) {
  const parts = splitOuterWhitespace(segment)
  if (!parts.core) return segment
  const raw = await callYoudao(parts.core, options)
  return parts.leading + raw + parts.trailing
}

/**
 * Translate once through Youdao. Protected spans are first replaced by
 * sentinels and restored after the single call. If Youdao loses or alters a
 * sentinel, fall back to translating the unprotected text fragments separately
 * and rejoining the exact original protected spans.
 */
export async function draftTranslate(options) {
  if (typeof options.text !== 'string') throw new YoudaoError('BAD_TEXT', '待译文本必须是字符串')
  const outer = splitOuterWhitespace(options.text)
  if (!outer.core) throw new YoudaoError('EMPTY_TEXT', '待译文本为空')
  if (options.text.length > MAX_INPUT_CHARS) {
    throw new YoudaoError('TOO_LONG', `原文为 ${options.text.length} 字符，超过有道单次 ${MAX_INPUT_CHARS} 字符的上限；请拆分后重试`)
  }

  const plan = makeProtection(outer.core)
  const warnings = legacyIconWarning(plan)

  if (plan.literals.length === 0) {
    const raw = await callYoudao(plan.masked, options)
    return { translation: outer.leading + raw + outer.trailing, warnings }
  }

  const braceCollision = plan.tokens.some(token => outer.core.includes(token))
  const attempts = braceCollision || plan.masked.length > MAX_INPUT_CHARS ? [] : [plan]
  const tagPlan = makeProtection(outer.core, 'tag')
  if (tagPlan.masked.length <= MAX_INPUT_CHARS) attempts.push(tagPlan)

  for (const attempt of attempts) {
    const raw = await callYoudao(attempt.masked, options)
    const restored = tryRestore(raw, attempt)
    if (restored.ok) {
      if (restored.reordered) {
        warnings.push('有道改变了保护片段的先后顺序；占位符已原样还原，请重点校对颜色范围、变量位置和语序。')
      }
      return { translation: outer.leading + restored.text + outer.trailing, warnings }
    }
  }

  let assembled = ''
  for (let index = 0; index < plan.segments.length; index++) {
    if (index > 0) assembled += plan.literals[index - 1]
    assembled += await translatePlain(plan.segments[index], options)
  }
  warnings.push('有道未完整保留保护占位符，已自动改为分段初译；分段可能削弱上下文连贯性，请校对。')
  return { translation: outer.leading + assembled + outer.trailing, warnings }
}
