import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { link, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { normalizeCredentials, signV3, YoudaoError } from './youdao.js'

export const UPLOAD_ENDPOINT = 'https://openapi.youdao.com/file_trans/upload'
export const QUERY_ENDPOINT = 'https://openapi.youdao.com/file_trans/query'
export const DOWNLOAD_ENDPOINT = 'https://openapi.youdao.com/file_trans/download'

export const FILE_DOMAIN = '0'
export const FILE_LANG_FROM = 'en'
export const FILE_LANG_TO = 'zh-CHS'

// 有道文档翻译的文档上传说明：q 为文档 Base64，编码后大小限制为 40M。
export const MAX_UPLOAD_BASE64_CHARS = 40 * 1024 * 1024
export const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024
export const JOB_FILE_NAME = 'youdao-file-job.json'
export const JOB_VERSION = 2
const JOB_LOCK_NAME = '.youdao-file-job.lock'

export const DEFAULT_STATUS_WAIT_MS = 60_000
export const MAX_STATUS_WAIT_MS = 300_000
export const DEFAULT_POLL_INTERVAL_MS = 3_000

const UPLOAD_STATES = new Set(['queued', 'uploading', 'uploaded', 'failed', 'uncertain'])

const FILE_FORMATS = Object.freeze({
  '.docx': { fileType: 'docx', downloadFileType: 'word', downloadExtension: '.docx' },
  '.doc': { fileType: 'doc', downloadFileType: 'word', downloadExtension: '.docx' },
  '.pdf': { fileType: 'pdf', downloadFileType: 'pdf', downloadExtension: '.pdf' },
  '.pptx': { fileType: 'pptx', downloadFileType: 'ppt', downloadExtension: '.pptx' },
  '.ppt': { fileType: 'ppt', downloadFileType: 'ppt', downloadExtension: '.pptx' },
  '.xlsx': { fileType: 'xlsx', downloadFileType: 'xlsx', downloadExtension: '.xlsx' },
  '.jpg': { fileType: 'jpg', downloadFileType: 'pdf', downloadExtension: '.pdf' },
  '.jpeg': { fileType: 'jpg', downloadFileType: 'pdf', downloadExtension: '.pdf' },
  '.png': { fileType: 'png', downloadFileType: 'pdf', downloadExtension: '.pdf' },
  '.bmp': { fileType: 'bmp', downloadFileType: 'pdf', downloadExtension: '.pdf' },
})

const DOCUMENT_ERROR_TEXT = {
  101: '缺少必填参数',
  102: '不支持的语言类型',
  108: '应用ID无效；请检查应用ID，并确认应用平台类型为 API',
  110: '应用没有可用的文档翻译服务实例；请在有道控制台绑定文档翻译服务',
  112: '请求服务无效；请确认应用已开通文档翻译服务',
  202: '签名校验失败；请检查应用ID、应用密钥和系统时间',
  203: '访问IP不在应用允许的IP列表中',
  205: '接入方式与应用平台类型不一致；请确认应用平台类型为 API',
  206: '时间戳无效；请检查系统时间',
  207: '重放请求；请重新创建任务后再试',
  401: '账户已欠费，请充值',
  411: '访问频率受限，请稍后重试',
  1411: '访问频率受限，请稍后重试',
  18001: '缺少必填参数',
  18002: '缺少文档流水号 flownumber',
  18003: '缺少文档名称 fileName',
  18004: '缺少文档类型 fileType',
  18005: '缺少源语言 langFrom',
  18006: '缺少目标语言 langTo',
  18007: '缺少待翻译文档 q',
  18008: '有道上传文件失败，请稍后重试',
  18009: '文档流水号 flownumber 错误；请检查任务记录',
  18010: '文档尚未翻译完成，暂时不能下载',
  18011: '文档转换失败',
  18012: '找不到文档',
  18013: '缺少下载类型 downloadFileType',
  18014: '不支持的语言',
  18015: '不支持的文档类型；文档翻译不接受 YML/JSON 等格式',
  18016: '不支持的下载类型',
  18017: '文档过大；上传要求 Base64 编码后不超过 40M',
  18023: 'llmOptions 参数错误',
}

function positiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    throw new YoudaoError('BAD_OPTION', `${name} 必须是非负整数`)
  }
  return value
}

function errorFromResponse(data, action) {
  const code = String(data?.errorCode ?? '').trim()
  if (!code) throw new YoudaoError('BAD_RESPONSE', `有道文档${action}返回了缺少 errorCode 的 JSON`)
  if (code === '0') return
  const meaning = DOCUMENT_ERROR_TEXT[code] ?? '未知有道文档翻译错误，请查阅官方错误码表'
  throw new YoudaoError('ERR_' + code, `有道文档${action}失败（errorCode=${code}）：${meaning}`)
}

async function postDocumentForm(endpoint, fields, options, consume) {
  const {
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs,
  } = options
  if (typeof fetchImpl !== 'function') throw new YoudaoError('NO_FETCH', '当前运行环境没有 fetch')
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new YoudaoError('BAD_OPTION', 'timeoutMs 必须是正数')
  }
  if (signal?.aborted) throw new YoudaoError('ABORTED', '有道文档翻译请求已取消')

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

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        Accept: 'application/json',
      },
      body: new URLSearchParams(fields).toString(),
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new YoudaoError('HTTP_' + response.status, `有道文档接口返回 HTTP ${response.status}`)
    }
    return await consume(response)
  } catch (error) {
    if (timedOut) throw new YoudaoError('TIMEOUT', `有道文档接口请求超时（${timeoutMs} 毫秒）`)
    if (signal?.aborted) throw new YoudaoError('ABORTED', '有道文档翻译请求已取消')
    if (error instanceof YoudaoError) throw error
    const reason = error?.cause?.code ?? error?.message ?? String(error)
    throw new YoudaoError('NETWORK', `无法连接有道文档接口：${reason}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function readJsonResponse(response, action) {
  try {
    return await response.json()
  } catch {
    throw new YoudaoError('BAD_RESPONSE', `有道文档${action}返回了无法解析的 JSON`)
  }
}

function signatureFields(appKey, appSecret, input, now) {
  const salt = randomUUID()
  const curtime = String(Math.floor(now() / 1000))
  return {
    appKey,
    salt,
    curtime,
    sign: signV3(appKey, appSecret, input, salt, curtime),
    docType: 'json',
    signType: 'v3',
  }
}

export function formatForFile(filePath) {
  const format = FILE_FORMATS[path.extname(filePath).toLowerCase()]
  if (!format) {
    const extension = path.extname(filePath).toLowerCase() || '（无扩展名）'
    throw new YoudaoError(
      'UNSUPPORTED_FILE_TYPE',
      `有道文档翻译不支持 ${extension} 文件；支持 docx/doc/pdf/pptx/ppt/xlsx/jpg/jpeg/png/bmp。YML 请先转换为插件可读格式`,
    )
  }
  return format
}

function readUploadLimit(sizeBytes, filePath) {
  if (sizeBytes === 0) throw new YoudaoError('EMPTY_FILE', `文件为空，无法上传：${filePath}`)
  const encodedChars = 4 * Math.ceil(sizeBytes / 3)
  if (encodedChars > MAX_UPLOAD_BASE64_CHARS) {
    throw new YoudaoError('FILE_TOO_LARGE', `文件 Base64 编码后超过 40M 上限：${filePath}`)
  }
  return encodedChars
}

async function readUploadBytes(filePath, signal) {
  try {
    return await readFile(filePath, { signal })
  } catch (error) {
    if (signal?.aborted) throw new YoudaoError('ABORTED', '读取待上传文件已取消')
    throw new YoudaoError('FILE_READ', `无法读取待上传文件 ${filePath}：${error?.message ?? String(error)}`)
  }
}

/**
 * Upload one document. Per Youdao's document API, upload signs the Base64(q)
 * string, while query and download sign flownumber. The upload always uses
 * English -> Simplified Chinese and domain=0 (general), without LLM translation.
 */
export async function uploadDocument(filePath, options = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const { now = Date.now, signal } = options
  let info
  try {
    info = await stat(filePath)
  } catch (error) {
    throw new YoudaoError('FILE_STAT', `无法访问待上传文件 ${filePath}：${error?.message ?? String(error)}`)
  }
  if (!info.isFile()) throw new YoudaoError('NOT_A_FILE', `待上传路径不是普通文件：${filePath}`)
  const format = formatForFile(filePath)
  const encodedChars = readUploadLimit(info.size, filePath)
  const bytes = await readUploadBytes(filePath, signal)
  const q = bytes.toString('base64')
  if (q.length === 0) throw new YoudaoError('EMPTY_FILE', `文件为空，无法上传：${filePath}`)
  if (q.length > MAX_UPLOAD_BASE64_CHARS) {
    throw new YoudaoError('FILE_TOO_LARGE', `文件 Base64 编码后超过 40M 上限：${filePath}`)
  }

  const fields = {
    q,
    fileName: path.basename(filePath),
    fileType: format.fileType,
    langFrom: FILE_LANG_FROM,
    langTo: FILE_LANG_TO,
    domain: FILE_DOMAIN,
    ...signatureFields(appKey, appSecret, q, now),
  }
  const data = await postDocumentForm(
    UPLOAD_ENDPOINT,
    fields,
    { ...options, timeoutMs: options.timeoutMs ?? 180_000 },
    response => readJsonResponse(response, '上传'),
  )
  errorFromResponse(data, '上传')
  if (typeof data.flownumber !== 'string' || data.flownumber.trim() === '') {
    throw new YoudaoError('BAD_RESPONSE', '有道文档上传成功，但响应中没有可用的 flownumber')
  }
  return {
    flownumber: data.flownumber,
    fileType: format.fileType,
    downloadFileType: format.downloadFileType,
    sizeBytes: bytes.length,
    encodedChars,
  }
}

export async function queryDocument(flownumber, options = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  if (typeof flownumber !== 'string' || flownumber.trim() === '') {
    throw new YoudaoError('BAD_FLOWNUMBER', '查询文档进度时必须提供 flownumber')
  }
  const fields = {
    flownumber,
    ...signatureFields(appKey, appSecret, flownumber, options.now ?? Date.now),
  }
  const data = await postDocumentForm(
    QUERY_ENDPOINT,
    fields,
    { ...options, timeoutMs: options.timeoutMs ?? 20_000 },
    response => readJsonResponse(response, '进度查询'),
  )
  errorFromResponse(data, '进度查询')
  const status = parseApiInteger(data.status)
  if (status === null) {
    throw new YoudaoError('BAD_RESPONSE', '有道文档进度查询成功，但响应中没有有效的 status')
  }
  const pageCount = parseApiInteger(data.pageCount)
  return {
    status,
    statusString: typeof data.statusString === 'string' ? data.statusString : '',
    pageCount,
  }
}

function parseApiInteger(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) return Number(value.trim())
  return null
}

export async function downloadDocument(flownumber, downloadFileType, options = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const maxDownloadBytes = options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES
  if (!Number.isFinite(maxDownloadBytes) || maxDownloadBytes <= 0) {
    throw new YoudaoError('BAD_OPTION', 'maxDownloadBytes 必须是正数')
  }
  if (typeof flownumber !== 'string' || flownumber.trim() === '') {
    throw new YoudaoError('BAD_FLOWNUMBER', '下载文档时必须提供 flownumber')
  }
  if (!['word', 'ppt', 'xlsx', 'pdf'].includes(downloadFileType)) {
    throw new YoudaoError('BAD_DOWNLOAD_TYPE', 'downloadFileType 必须是 word/ppt/xlsx/pdf 之一')
  }
  const fields = {
    flownumber,
    downloadFileType,
    ...signatureFields(appKey, appSecret, flownumber, options.now ?? Date.now),
  }
  return postDocumentForm(
    DOWNLOAD_ENDPOINT,
    fields,
    { ...options, timeoutMs: options.timeoutMs ?? 180_000 },
    async response => {
      const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase()
      const declaredLength = Number(response.headers?.get?.('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > maxDownloadBytes) {
        throw new YoudaoError('DOWNLOAD_TOO_LARGE', '有道文档下载响应超过插件设置的下载上限')
      }
      let buffer
      try {
        buffer = Buffer.from(await response.arrayBuffer())
      } catch {
        throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回的文件流无法读取')
      }
      if (buffer.length === 0) throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了空文件')
      if (buffer.length > maxDownloadBytes) {
        throw new YoudaoError('DOWNLOAD_TOO_LARGE', '有道文档下载响应超过插件设置的下载上限')
      }
      const fileExtension = validateDownloadedDocument(buffer, downloadFileType, contentType)
      return { bytes: buffer, contentType, fileExtension }
    },
  )
}

function validateDownloadedDocument(buffer, downloadFileType, contentType) {
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('utf8').replace(/^\uFEFF/, '').trimStart()
  const looksJson = head.startsWith('{') || head.startsWith('[')
  if (contentType.includes('json') || looksJson) {
    let data
    try {
      data = JSON.parse(buffer.toString('utf8'))
    } catch {
      throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了 JSON/文本，而不是有效的译文文件')
    }
    if (data && typeof data === 'object' && 'errorCode' in data) {
      errorFromResponse(data, '下载')
      throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了 errorCode=0 的 JSON，而不是文件流')
    }
    throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了非预期 JSON，而不是译文文件')
  }
  const lowerHead = head.toLowerCase()
  if (contentType.startsWith('text/') || lowerHead.startsWith('<')) {
    throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了文本或 HTML，而不是有效的译文文件')
  }
  return extensionForDownloadedHead(buffer.subarray(0, 8), downloadFileType, contentType)
}

function extensionForDownloadedHead(header, downloadFileType, contentType) {
  const hex = header.subarray(0, 8).toString('hex')
  const isZip = hex.startsWith('504b0304') || hex.startsWith('504b0506') || hex.startsWith('504b0708')
  const isOle = hex === 'd0cf11e0a1b11ae1'
  const isPdf = header.subarray(0, 5).toString('latin1') === '%PDF-'
  let extension = ''
  if (downloadFileType === 'pdf' && isPdf) extension = '.pdf'
  else if (downloadFileType === 'xlsx' && isZip) extension = '.xlsx'
  else if (downloadFileType === 'word' && isZip) extension = '.docx'
  else if (downloadFileType === 'word' && isOle) extension = '.doc'
  else if (downloadFileType === 'ppt' && isZip) extension = '.pptx'
  else if (downloadFileType === 'ppt' && isOle) extension = '.ppt'
  if (!extension) {
    throw new YoudaoError(
      'BAD_RESPONSE',
      `有道文档下载内容不是预期的 ${downloadFileType} 文件（Content-Type=${contentType || '未提供'}）；为避免交付错误文件，未保存`,
    )
  }
  return extension
}

/**
 * Streaming variant used by batch downloads. The response is limited while it
 * is read, hashed, and written to a unique temporary file; the caller publishes
 * that file without overwriting any existing target.
 */
export async function downloadDocumentToFile(flownumber, downloadFileType, tempPath, options = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const maxDownloadBytes = options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES
  if (!Number.isFinite(maxDownloadBytes) || maxDownloadBytes <= 0) {
    throw new YoudaoError('BAD_OPTION', 'maxDownloadBytes 必须是正数')
  }
  if (typeof flownumber !== 'string' || flownumber.trim() === '') {
    throw new YoudaoError('BAD_FLOWNUMBER', '下载文档时必须提供 flownumber')
  }
  if (!['word', 'ppt', 'xlsx', 'pdf'].includes(downloadFileType)) {
    throw new YoudaoError('BAD_DOWNLOAD_TYPE', 'downloadFileType 必须是 word/ppt/xlsx/pdf 之一')
  }
  const fields = {
    flownumber,
    downloadFileType,
    ...signatureFields(appKey, appSecret, flownumber, options.now ?? Date.now),
  }
  return postDocumentForm(
    DOWNLOAD_ENDPOINT,
    fields,
    { ...options, timeoutMs: options.timeoutMs ?? 180_000 },
    async response => {
      const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase()
      const declaredLength = Number(response.headers?.get?.('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > maxDownloadBytes) {
        throw new YoudaoError('DOWNLOAD_TOO_LARGE', '有道文档下载响应超过插件设置的下载上限')
      }

      // JSON error bodies and text/HTML responses are small diagnostics; read
      // them through the validating buffer path so errorCode can be reported.
      const useStream = typeof response.body?.getReader === 'function' &&
        !contentType.includes('json') && !contentType.startsWith('text/')
      if (!useStream) {
        let buffer
        try {
          buffer = Buffer.from(await response.arrayBuffer())
        } catch {
          throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回的文件流无法读取')
        }
        if (buffer.length === 0) throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了空文件')
        if (buffer.length > maxDownloadBytes) {
        throw new YoudaoError('DOWNLOAD_TOO_LARGE', '有道文档下载响应超过插件设置的下载上限')
        }
        try {
          const fileExtension = validateDownloadedDocument(buffer, downloadFileType, contentType)
          await writeFile(tempPath, buffer, { flag: 'wx', signal: options.signal })
          return {
            tempPath,
            sizeBytes: buffer.length,
            sha256: createHash('sha256').update(buffer).digest('hex'),
            contentType,
            fileExtension,
          }
        } catch (error) {
          await unlink(tempPath).catch(() => {})
          if (error instanceof YoudaoError || isAbort(error)) throw error
          throw new YoudaoError('DOWNLOAD_IO', `保存下载文件失败：${error?.message ?? String(error)}`)
        }
      }

      let sizeBytes = 0
      let header = Buffer.alloc(0)
      const hash = createHash('sha256')
      const limiter = new Transform({
        transform(chunk, _encoding, callback) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          sizeBytes += bytes.length
          if (sizeBytes > maxDownloadBytes) {
            callback(new YoudaoError('DOWNLOAD_TOO_LARGE', '有道文档下载响应超过插件设置的下载上限'))
            return
          }
          if (header.length < 1024) {
            const need = Math.min(1024 - header.length, bytes.length)
            header = Buffer.concat([header, bytes.subarray(0, need)])
          }
          hash.update(bytes)
          callback(null, bytes)
        },
      })
      try {
        await pipeline(
          Readable.fromWeb(response.body),
          limiter,
          createWriteStream(tempPath, { flags: 'wx' }),
        )
        if (sizeBytes === 0) throw new YoudaoError('BAD_RESPONSE', '有道文档下载返回了空文件')
        const fileExtension = extensionForDownloadedHead(header, downloadFileType, contentType)
        return {
          tempPath,
          sizeBytes,
          sha256: hash.digest('hex'),
          contentType,
          fileExtension,
        }
      } catch (error) {
        await unlink(tempPath).catch(() => {})
        if (error instanceof YoudaoError || isAbort(error)) throw error
        throw new YoudaoError('DOWNLOAD_IO', `读取或保存下载文件流失败：${error?.message ?? String(error)}`)
      }
    },
  )
}

function serializedError(error) {
  return {
    code: typeof error?.code === 'string' ? error.code : 'ERROR',
    message: error?.message ?? String(error),
  }
}

function isAbort(error) {
  return (error instanceof YoudaoError && error.code === 'ABORTED') ||
    error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new YoudaoError('ABORTED', '有道文档翻译请求已取消')
}

function isoTime(now) {
  return new Date(now()).toISOString()
}

async function publishNoOverwrite(temp, target) {
  await link(temp, target)
  await unlink(temp).catch(() => {})
}

function processIsAlive(pid) {
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== 'ESRCH'
  }
}

async function acquireJobLock(directory, createDirectory, attempt = 0) {
  if (createDirectory) await mkdir(directory, { recursive: true })
  const lockPath = path.join(directory, JOB_LOCK_NAME)
  const token = randomUUID()
  let handle
  try {
    handle = await open(lockPath, 'wx')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new YoudaoError('JOB_NOT_FOUND', `任务目录不存在或没有任务记录：${directory}`)
    }
    if (error?.code !== 'EEXIST') throw error
    if (attempt >= 2) {
      throw new YoudaoError('JOB_BUSY', `任务目录的任务锁未能释放，请稍后重试：${directory}`)
    }
    let observed
    try {
      observed = JSON.parse(await readFile(lockPath, 'utf8'))
    } catch (readError) {
      if (readError?.code === 'ENOENT') return acquireJobLock(directory, false, attempt + 1)
      throw new YoudaoError('JOB_LOCK_UNREADABLE', `任务锁不是可识别的普通锁文件，请确认没有调用在运行后人工检查：${lockPath}`)
    }
    if (!observed || !Number.isInteger(observed.pid) || typeof observed.token !== 'string') {
      throw new YoudaoError('JOB_LOCK_UNREADABLE', `任务锁缺少有效的持有者信息，请人工检查：${lockPath}`)
    }
    if (processIsAlive(observed.pid)) {
      throw new YoudaoError('JOB_BUSY', `任务目录正在被另一个调用处理，请稍后重试：${directory}`)
    }
    try {
      const currentText = await readFile(lockPath, 'utf8')
      const current = JSON.parse(currentText)
      if (current?.token !== observed.token) {
        throw new YoudaoError('JOB_BUSY', `任务目录的任务锁刚被其他调用接管，请稍后重试：${directory}`)
      }
      await unlink(lockPath)
    } catch (cleanupError) {
      if (cleanupError instanceof YoudaoError) throw cleanupError
      if (cleanupError?.code !== 'ENOENT') {
        throw new YoudaoError('JOB_LOCK_STALE', `发现已退出进程留下的任务锁，但无法清理，请人工检查：${lockPath}`)
      }
    }
    return acquireJobLock(directory, false, attempt + 1)
  }

  try {
    await handle.writeFile(JSON.stringify({
      pid: process.pid,
      token,
      createdAt: new Date().toISOString(),
    }), 'utf8')
    await handle.close()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlink(lockPath).catch(() => {})
    throw error
  }
  return { lockPath, token }
}

async function releaseJobLock({ lockPath, token }) {
  let current
  try {
    current = JSON.parse(await readFile(lockPath, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new YoudaoError('JOB_LOCK_RELEASE', `无法校验待释放的任务锁：${lockPath}`)
  }
  // Never delete a lock whose owner token no longer matches ours.
  if (current?.token !== token) return
  try {
    await unlink(lockPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new YoudaoError('JOB_LOCK_RELEASE', `无法释放任务锁：${lockPath}`)
  }
}

async function withJobLock(directory, createDirectory, action) {
  const lock = await acquireJobLock(directory, createDirectory)
  let actionError
  try {
    return await action()
  } catch (error) {
    actionError = error
    throw error
  } finally {
    try {
      await releaseJobLock(lock)
    } catch (error) {
      if (!actionError) throw error
    }
  }
}

function dedupeKey(filePath) {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath
}

async function discoverFiles(inputPaths, recursive, skipped) {
  if (!Array.isArray(inputPaths) || inputPaths.length === 0) {
    throw new YoudaoError('BAD_INPUT', 'inputPaths 必须是非空的绝对路径列表')
  }
  const found = []
  const seen = new Set()

  const addFile = (filePath, explicit) => {
    try {
      formatForFile(filePath)
    } catch (error) {
      if (explicit) throw error
      skipped.push(filePath)
      return
    }
    const key = dedupeKey(filePath)
    if (!seen.has(key)) {
      seen.add(key)
      found.push(filePath)
    }
  }

  const walkDirectory = async directory => {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        skipped.push(fullPath)
      } else if (entry.isDirectory()) {
        if (recursive) await walkDirectory(fullPath)
      } else if (entry.isFile()) {
        addFile(fullPath, false)
      } else {
        skipped.push(fullPath)
      }
    }
  }

  for (const input of inputPaths) {
    if (typeof input !== 'string' || input.trim() === '' || !path.isAbsolute(input)) {
      throw new YoudaoError('BAD_INPUT', `每个输入路径都必须是绝对路径：${String(input)}`)
    }
    const absolute = path.resolve(input)
    let info
    try {
      info = await stat(absolute)
    } catch (error) {
      throw new YoudaoError('INPUT_NOT_FOUND', `无法访问输入路径 ${absolute}：${error?.message ?? String(error)}`)
    }
    if (info.isDirectory()) await walkDirectory(absolute)
    else if (info.isFile()) addFile(absolute, true)
    else throw new YoudaoError('BAD_INPUT', `输入路径既不是文件也不是目录：${absolute}`)
  }
  if (found.length === 0) {
    throw new YoudaoError(
      'NO_SUPPORTED_FILES',
      '没有找到有道文档翻译支持的文件。支持 docx/doc/pdf/pptx/ppt/xlsx/jpg/jpeg/png/bmp；YML 请先转换',
    )
  }
  return found
}

function resultNameFor(fileName, extension, used) {
  const stem = path.parse(fileName).name
  let suffix = ''
  let counter = 1
  let candidate
  do {
    candidate = `${stem}.zh-CHS${suffix}${extension}`
    if (used.has(candidate.toLowerCase())) {
      counter += 1
      suffix = `-${counter}`
    }
  } while (used.has(candidate.toLowerCase()))
  used.add(candidate.toLowerCase())
  return candidate
}

function manifestPath(outputDir) {
  return path.join(outputDir, JOB_FILE_NAME)
}

function validateOutputDir(outputDir) {
  if (typeof outputDir !== 'string' || outputDir.trim() === '' || !path.isAbsolute(outputDir)) {
    throw new YoudaoError('BAD_OUTPUT_DIR', 'outputDir 必须是绝对路径')
  }
  return path.resolve(outputDir)
}

async function writeManifest(job, now) {
  job.updatedAt = isoTime(now)
  job.revision = (job.revision ?? 0) + 1
  const target = manifestPath(job.outputDir)
  const temp = path.join(job.outputDir, `.${JOB_FILE_NAME}.${randomUUID()}.tmp`)
  await writeFile(temp, JSON.stringify(job, null, 2) + '\n', 'utf8')
  try {
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

async function createManifest(job, now) {
  job.updatedAt = isoTime(now)
  job.revision = 1
  const target = manifestPath(job.outputDir)
  const temp = path.join(job.outputDir, `.${JOB_FILE_NAME}.${randomUUID()}.tmp`)
  await writeFile(temp, JSON.stringify(job, null, 2) + '\n', 'utf8')
  try {
    await publishNoOverwrite(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    if (error?.code === 'EEXIST') throw new YoudaoError('JOB_EXISTS', `任务目录已有 ${JOB_FILE_NAME}：${job.outputDir}`)
    throw error
  }
}

function validStoredError(value) {
  return value === null || (
    value !== undefined && typeof value === 'object' &&
    typeof value.code === 'string' && typeof value.message === 'string'
  )
}

export async function readFileJob(outputDir, options = {}) {
  const directory = validateOutputDir(outputDir)
  const target = manifestPath(directory)
  let text
  try {
    text = await readFile(target, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new YoudaoError('JOB_NOT_FOUND', `任务目录中没有 ${JOB_FILE_NAME}：${directory}`)
    }
    throw new YoudaoError('JOB_READ', `无法读取任务记录 ${target}：${error?.message ?? String(error)}`)
  }
  let job
  try {
    job = JSON.parse(text)
  } catch {
    throw new YoudaoError('JOB_CORRUPT', `任务记录不是有效的 JSON：${target}`)
  }
  if (
    !job || job.version !== JOB_VERSION || !Array.isArray(job.items) || job.domain !== FILE_DOMAIN ||
    job.langFrom !== FILE_LANG_FROM || job.langTo !== FILE_LANG_TO ||
    typeof job.outputDir !== 'string' || typeof job.createdAt !== 'string' ||
    typeof job.updatedAt !== 'string' || !Number.isInteger(job.revision) || job.revision < 1
  ) {
    throw new YoudaoError('JOB_CORRUPT', `任务记录版本或结构不受支持：${target}`)
  }
  for (const item of job.items) {
    if (!item || typeof item.resultName !== 'string') {
      throw new YoudaoError('JOB_CORRUPT', `任务记录中的文件条目无效：${target}`)
    }
    const resultTarget = path.join(directory, item.resultName)
    if (
      typeof item.sourcePath !== 'string' || typeof item.fileName !== 'string' ||
      typeof item.fileType !== 'string' || typeof item.downloadFileType !== 'string' ||
      path.basename(item.resultName) !== item.resultName ||
      path.dirname(resultTarget) !== directory || item.resultName === '.' || item.resultName === '..' ||
      typeof item.flownumber !== 'string' || !UPLOAD_STATES.has(item.uploadState) ||
      !Number.isInteger(item.status) || typeof item.statusString !== 'string' ||
      !Number.isInteger(item.index) || item.index < 1 || typeof item.resultPath !== 'string' ||
      (item.resultPath !== '' && item.resultPath !== resultTarget) ||
      typeof item.resultSha256 !== 'string' || typeof item.uploadedAt !== 'string' ||
      typeof item.downloadedAt !== 'string' || !Number.isInteger(item.resultBytes) ||
      !validStoredError(item.uploadError) || !validStoredError(item.queryError) ||
      !validStoredError(item.downloadError) ||
      (item.uploadState === 'uploaded' && item.flownumber === '') ||
      (item.uploadState !== 'uploaded' && item.flownumber !== '') ||
      (item.resultPath !== '' && !/^[a-f0-9]{64}$/.test(item.resultSha256))
    ) {
      throw new YoudaoError('JOB_CORRUPT', `任务记录中的文件条目无效：${target}`)
    }
  }
  job.outputDir = directory
  return job
}

function publicError(item) {
  if (item.uploadError?.message) return item.uploadError.message
  if (item.queryError?.message) return item.queryError.message
  if (item.downloadError?.message) return item.downloadError.message
  if (item.status < 0) return item.statusString || `翻译失败（status=${item.status}）`
  return ''
}

export function summarizeFileJob(job) {
  const counts = {
    total: job.items.length,
    uploaded: 0,
    uploadFailed: 0,
    uncertain: 0,
    notUploaded: 0,
    completed: 0,
    translationFailed: 0,
    pending: 0,
    downloaded: 0,
    downloadFailed: 0,
  }
  const items = job.items.map(item => {
    const uploaded = Boolean(item.flownumber)
    if (uploaded) counts.uploaded += 1
    if (item.uploadState === 'failed') counts.uploadFailed += 1
    else if (item.uploadState === 'uncertain' || item.uploadState === 'uploading') counts.uncertain += 1
    else if (item.uploadState === 'queued') counts.notUploaded += 1
    if (item.status === 4) counts.completed += 1
    else if (item.status < 0) counts.translationFailed += 1
    else if (uploaded) counts.pending += 1
    if (item.resultPath) counts.downloaded += 1
    if (item.downloadError && !item.resultPath) counts.downloadFailed += 1
    return {
      index: item.index,
      fileName: item.fileName,
      sourcePath: item.sourcePath,
      resultName: item.resultName,
      flownumber: item.flownumber || '',
      uploadState: item.uploadState,
      status: item.status,
      statusString: item.statusString || '',
      resultPath: item.resultPath || '',
      error: publicError(item),
    }
  })
  return {
    outputDir: job.outputDir,
    manifestPath: manifestPath(job.outputDir),
    counts,
    items,
  }
}

function isKnownUploadRejection(error) {
  if (!(error instanceof YoudaoError)) return false
  return error.code.startsWith('ERR_') || [
    'FILE_STAT',
    'FILE_READ',
    'NOT_A_FILE',
    'UNSUPPORTED_FILE_TYPE',
    'EMPTY_FILE',
    'FILE_TOO_LARGE',
  ].includes(error.code)
}

async function processUploadCandidates(job, candidates, credentials, now, options) {
  for (const item of candidates) {
    throwIfAborted(options.signal)
    // Persist "uploading" before the request. A crash or timeout after this point
    // is treated as an uncertain paid outcome, never as a queued item safe to resend.
    item.uploadState = 'uploading'
    item.uploadError = null
    await writeManifest(job, now)
    try {
      const result = await uploadDocument(item.sourcePath, { ...options, ...credentials })
      item.uploadState = 'uploaded'
      item.flownumber = result.flownumber
      item.uploadedAt = isoTime(now)
      item.uploadError = null
    } catch (error) {
      item.uploadError = serializedError(error)
      if (isAbort(error) || options.signal?.aborted) {
        item.uploadState = 'uncertain'
        await writeManifest(job, now)
        throw new YoudaoError('ABORTED', '有道文档上传已取消；该文件结果不确定，不会自动重传')
      }
      if (isKnownUploadRejection(error)) {
        item.uploadState = 'failed'
      } else {
        item.uploadState = 'uncertain'
        await writeManifest(job, now)
        // Network/timeout/unknown outcomes may indicate an outage. Stop sending,
        // leaving later queued items untouched and safe for an explicit resume.
        break
      }
    }
    await writeManifest(job, now)
  }
  return summarizeFileJob(job)
}

export async function uploadFileBatch({ inputPaths, outputDir, recursive = false, ...options } = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const now = options.now ?? Date.now
  const directory = validateOutputDir(outputDir)
  if (typeof recursive !== 'boolean') throw new YoudaoError('BAD_INPUT', 'recursive 必须是布尔值')
  throwIfAborted(options.signal)
  const skipped = []
  const files = await discoverFiles(inputPaths, recursive, skipped)
  const prepared = []
  for (const filePath of files) {
    let info
    try {
      info = await stat(filePath)
    } catch (error) {
      throw new YoudaoError('FILE_STAT', `无法访问待上传文件 ${filePath}：${error?.message ?? String(error)}`)
    }
    if (!info.isFile()) throw new YoudaoError('NOT_A_FILE', `待上传路径不是普通文件：${filePath}`)
    const format = formatForFile(filePath)
    const encodedChars = readUploadLimit(info.size, filePath)
    prepared.push({ filePath, info, format, encodedChars })
  }

  return withJobLock(directory, true, async () => {
    const usedNames = new Set()
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      usedNames.add(entry.name.toLowerCase())
    }
    const timestamp = isoTime(now)
    const job = {
      version: JOB_VERSION,
      domain: FILE_DOMAIN,
      langFrom: FILE_LANG_FROM,
      langTo: FILE_LANG_TO,
      createdAt: timestamp,
      updatedAt: timestamp,
      outputDir: directory,
      revision: 0,
      skipped: skipped.map(filePath => path.resolve(filePath)),
      items: prepared.map((entry, index) => ({
        index: index + 1,
        sourcePath: entry.filePath,
        fileName: path.basename(entry.filePath),
        fileType: entry.format.fileType,
        downloadFileType: entry.format.downloadFileType,
        sizeBytes: entry.info.size,
        encodedChars: entry.encodedChars,
        resultName: resultNameFor(path.basename(entry.filePath), entry.format.downloadExtension, usedNames),
        uploadState: 'queued',
        flownumber: '',
        status: 0,
        statusString: '',
        pageCount: 0,
        uploadError: null,
        queryError: null,
        downloadError: null,
        resultPath: '',
        resultBytes: 0,
        resultSha256: '',
        uploadedAt: '',
        downloadedAt: '',
      })),
    }
    try {
      await createManifest(job, now)
    } catch (error) {
      if (error instanceof YoudaoError && error.code === 'JOB_EXISTS') {
        throw new YoudaoError(
          'JOB_EXISTS',
          `任务目录已有 ${JOB_FILE_NAME}。续查/续下/续传请使用原任务工具；不要换目录重复提交已上传文件：${directory}`,
        )
      }
      throw error
    }
    return processUploadCandidates(job, job.items, { appKey, appSecret }, now, options)
  })
}

export async function resumeFileUploads({ outputDir, retryFailed = false, ...options } = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const now = options.now ?? Date.now
  const directory = validateOutputDir(outputDir)
  if (typeof retryFailed !== 'boolean') throw new YoudaoError('BAD_INPUT', 'retryFailed 必须是布尔值')
  throwIfAborted(options.signal)
  return withJobLock(directory, false, async () => {
    const job = await readFileJob(directory)
    const candidates = job.items.filter(item =>
      item.uploadState === 'queued' || (retryFailed && item.uploadState === 'failed'))
    if (candidates.length === 0) return summarizeFileJob(job)
    return processUploadCandidates(job, candidates, { appKey, appSecret }, now, options)
  })
}

function defaultSleep(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new YoudaoError('ABORTED', '有道文档翻译请求已取消'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new YoudaoError('ABORTED', '有道文档翻译请求已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function terminalStatus(status) {
  return status === 4 || status < 0
}

export async function refreshFileJob({ outputDir, waitMs = DEFAULT_STATUS_WAIT_MS, ...options } = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const pollIntervalMs = positiveInteger(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS, 'pollIntervalMs')
  if (pollIntervalMs <= 0) throw new YoudaoError('BAD_OPTION', 'pollIntervalMs 必须是正整数')
  positiveInteger(waitMs, 'waitMs')
  if (waitMs > MAX_STATUS_WAIT_MS) throw new YoudaoError('BAD_OPTION', `waitMs 不能超过 ${MAX_STATUS_WAIT_MS}`)
  const directory = validateOutputDir(outputDir)
  throwIfAborted(options.signal)
  return withJobLock(directory, false, async () => {
    const job = await readFileJob(directory)
    const deadline = now() + waitMs

    for (;;) {
      throwIfAborted(options.signal)
      let queried = false
      for (const item of job.items) {
        if (!item.flownumber || terminalStatus(item.status)) continue
        if (waitMs > 0 && deadline - now() <= 0) break
        throwIfAborted(options.signal)
        queried = true
        try {
          const requestOptions = waitMs > 0
            ? { ...options, timeoutMs: Math.min(options.timeoutMs ?? 20_000, Math.max(1, deadline - now())) }
            : options
          const result = await queryDocument(item.flownumber, { ...requestOptions, appKey, appSecret })
          item.status = result.status
          item.statusString = result.statusString
          item.pageCount = result.pageCount ?? 0
          item.queryError = null
        } catch (error) {
          if (isAbort(error) || options.signal?.aborted) throw new YoudaoError('ABORTED', '有道文档翻译请求已取消')
          item.queryError = serializedError(error)
        }
      }
      if (queried) await writeManifest(job, now)
      const hasActive = job.items.some(item => item.flownumber && !terminalStatus(item.status))
      if (!hasActive) break
      const remaining = deadline - now()
      if (remaining <= 0) break
      try {
        await sleep(Math.min(pollIntervalMs, remaining), options.signal)
      } catch (error) {
        if (isAbort(error) || options.signal?.aborted) {
          throw new YoudaoError('ABORTED', '有道文档翻译请求已取消')
        }
        throw error
      }
    }
    return summarizeFileJob(job)
  })
}

async function allocateAvailableResult(job, item, extension) {
  const usedNames = new Set()
  for (const entry of await readdir(job.outputDir, { withFileTypes: true })) {
    usedNames.add(entry.name.toLowerCase())
  }
  for (const other of job.items) {
    if (other !== item) usedNames.add(other.resultName.toLowerCase())
  }
  item.resultName = resultNameFor(item.fileName, extension, usedNames)
  return path.join(job.outputDir, item.resultName)
}

export async function downloadFileResults({ outputDir, ...options } = {}) {
  const { appKey, appSecret } = normalizeCredentials(options)
  const now = options.now ?? Date.now
  const directory = validateOutputDir(outputDir)
  throwIfAborted(options.signal)
  return withJobLock(directory, false, async () => {
    const job = await readFileJob(directory)

    for (const item of job.items) {
      throwIfAborted(options.signal)
      if (item.status !== 4 || !item.flownumber || item.resultPath) continue
      const tempPath = path.join(job.outputDir, `.download-${randomUUID()}.part`)
      try {
        const result = await downloadDocumentToFile(
          item.flownumber,
          item.downloadFileType,
          tempPath,
          { ...options, appKey, appSecret },
        )
        throwIfAborted(options.signal)
        for (let attempt = 0; attempt < 100; attempt++) {
          const target = await allocateAvailableResult(job, item, result.fileExtension)
          try {
            await publishNoOverwrite(tempPath, target)
            item.resultPath = target
            item.resultBytes = result.sizeBytes
            item.resultSha256 = result.sha256
            item.downloadedAt = isoTime(now)
            item.downloadError = null
            break
          } catch (error) {
            if (error?.code === 'EEXIST' && attempt < 99) continue
            throw error
          }
        }
        if (!item.resultPath) throw new YoudaoError('RESULT_PATH_CONFLICT', '无法为译文分配不冲突的输出文件名')
      } catch (error) {
        if (isAbort(error) || options.signal?.aborted) throw new YoudaoError('ABORTED', '保存有道译文已取消')
        item.downloadError = serializedError(error)
      } finally {
        await unlink(tempPath).catch(() => {})
      }
      await writeManifest(job, now)
    }
    return summarizeFileJob(job)
  })
}
