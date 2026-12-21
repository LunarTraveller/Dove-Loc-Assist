import {
  DEFAULT_STATUS_WAIT_MS,
  MAX_STATUS_WAIT_MS,
  downloadFileResults,
  refreshFileJob,
  resumeFileUploads,
  uploadFileBatch,
} from './document.js'
import { CREDENTIAL_KEY, draftTranslate, YoudaoError } from './youdao.js'

export const name = 'youdao-draft'
export const inject = ['tools', 'credentials']

const TEXT_DESCRIPTION = '用有道智云文本翻译，把一段英文原文做成简体中文机器初稿，供后续校对。它只返回未校对的草稿，不是最终译文。工具会保护 §颜色码、$变量$、£图标£、[引用] 和反斜线转义，并在返回前原样还原；若占位符未完整返回，会改为按片段翻译。只把待译文本发送到 openapi.youdao.com，不读取工作区文件。'

const UPLOAD_DESCRIPTION = '将一个或多个本地文档上传到有道文档翻译，固定英文→简体中文，上传参数 domain=0（通用领域，即常规）、不使用大模型翻译。支持 docx/doc/pdf/pptx/ppt/xlsx/jpg/jpeg/png/bmp，不接受 YML/JSON；每份文档 Base64 编码后最多 40M。上传异步且会计费：工具逐项记录 queued/uploading/uploaded/failed/uncertain。设 resume=true 可在原 outputDir 续传：只重发确认尚未发出的 queued 项；retryFailed=true 可显式重试接口明确拒绝的 failed 项。uploading/uncertain 结果不明，绝不自动重发；失败后先用 youdao_file_status 查看进度。所有路径必须是绝对路径。'

const STATUS_DESCRIPTION = '查询有道文档批量翻译任务的进度；waitMs 大于 0 时，在含网络查询时间的等待预算内轮询到全部结束或到期，默认 60000 毫秒，最大 300000 毫秒。waitMs=0 只查询一轮，每项仍受单次查询超时约束。不会上传或下载文件，可安全重复调用；超时、取消或离开后，对同一 outputDir 再次调用即可继续查询。'

const DOWNLOAD_DESCRIPTION = '下载有道文档批量翻译任务中 status=4（已完成）的译文到任务目录，并更新任务记录。只处理有 flownumber 且已完成的条目；不会下载或重试未完成、失败的文件。响应流式写入唯一临时文件并限制大小，保存前按 Content-Type 与文件头魔数校验容器，绝不覆盖已有文件；成功后记录字节数和 SHA-256。已下载条目会被跳过，可安全重复调用；需要先用 youdao_file_status 刷新进度。outputDir 必须是绝对路径。'

const COUNT_NAMES = [
  'total',
  'uploaded',
  'uploadFailed',
  'uncertain',
  'notUploaded',
  'completed',
  'translationFailed',
  'pending',
  'downloaded',
  'downloadFailed',
]

const JOB_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    outputDir: { type: 'string', description: '本次批量任务目录' },
    manifestPath: { type: 'string', description: '可恢复任务记录 JSON 的绝对路径' },
    counts: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(COUNT_NAMES.map(key => [key, { type: 'number' }])),
      required: COUNT_NAMES,
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'number' },
          fileName: { type: 'string' },
          sourcePath: { type: 'string' },
          resultName: { type: 'string' },
          flownumber: { type: 'string' },
          uploadState: { type: 'string' },
          status: { type: 'number' },
          statusString: { type: 'string' },
          resultPath: { type: 'string' },
          error: { type: 'string' },
        },
        required: [
          'index',
          'fileName',
          'sourcePath',
          'resultName',
          'flownumber',
          'uploadState',
          'status',
          'statusString',
          'resultPath',
          'error',
        ],
      },
    },
  },
  required: ['outputDir', 'manifestPath', 'counts', 'items'],
}

function credentialValues(record) {
  if (!record || record.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) {
    return undefined
  }
  const { appKey, appSecret } = record.payload
  if (typeof appKey !== 'string' || typeof appSecret !== 'string') return undefined
  const key = appKey.trim()
  const secret = appSecret.trim()
  return key && secret ? { appKey: key, appSecret: secret } : undefined
}

async function readCredentials(ctx) {
  let record
  try {
    record = await ctx.credentials.readRecord(CREDENTIAL_KEY)
  } catch (error) {
    throw new YoudaoError('CREDENTIAL_READ', '读取本地有道凭据失败：' + (error?.message ?? String(error)))
  }
  const credentials = credentialValues(record)
  if (!credentials) {
    throw new YoudaoError(
      'NO_CREDENTIALS',
      '尚未配置有道凭据。请先在 DSH 的本地凭据记录 youdao-draft/default 中保存 appKey 和 appSecret（不要把密钥发在对话里）。',
    )
  }
  return credentials
}

function itemState(item) {
  if (item.resultPath) return '已下载'
  if (item.status === 4) return '已翻译，待下载'
  if (item.status < 0) return '翻译失败'
  if (item.uploadState === 'uploading' || item.uploadState === 'uncertain') return '上传结果不确定'
  if (item.uploadState === 'failed') return '上传失败'
  if (item.uploadState === 'queued') return '待上传'
  if (item.flownumber) {
    const detail = item.statusString || (item.status === 0 ? '已上传，待查询' : `status=${item.status}`)
    return `处理中：${detail}`
  }
  return item.error ? '失败' : '待处理'
}

function renderJobSummary(value) {
  const c = value.counts
  const lines = [
    '有道文档批量翻译（domain=0，通用领域；en → zh-CHS）',
    `任务目录：${value.outputDir}`,
    `进度：总数 ${c.total}；已上传 ${c.uploaded}；上传失败 ${c.uploadFailed}；上传结果不确定 ${c.uncertain}；未上传 ${c.notUploaded}；翻译完成 ${c.completed}；翻译失败 ${c.translationFailed}；处理中 ${c.pending}；已下载 ${c.downloaded}；下载失败 ${c.downloadFailed}`,
    `任务记录：${value.manifestPath}`,
  ]
  const shown = value.items.slice(0, 80)
  for (const item of shown) {
    let line = `- [${itemState(item)}] ${item.fileName}`
    if (item.flownumber) line += ` · ${item.flownumber}`
    if (item.resultPath) line += ` → ${item.resultPath}`
    if (item.error) line += ` · ${item.error}`
    lines.push(line)
  }
  if (value.items.length > shown.length) {
    lines.push(`- 其余 ${value.items.length - shown.length} 项请查看任务记录。`)
  }
  lines.push('', '提醒：有道返回的是未校对机器译文；用于游戏本地化前请按项目规范核对，尤其检查 §、$、£、[] 等标记和条目对应关系。')
  return [{ type: 'text', text: lines.join('\n') }]
}

function invalidArgs(message) {
  throw new YoudaoError('INVALID_ARGS', '参数无效：' + message)
}

function validateArgs(toolName, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    invalidArgs(`${toolName} 的参数必须是一个 JSON 对象`)
  }
  const allowedByTool = {
    youdao_draft: ['text'],
    youdao_file_upload: ['inputPaths', 'outputDir', 'recursive', 'resume', 'retryFailed'],
    youdao_file_status: ['outputDir', 'waitMs'],
    youdao_file_download: ['outputDir'],
  }
  const allowed = allowedByTool[toolName]
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) invalidArgs(`${toolName} 不接受参数 ${key}`)
  }

  if (toolName === 'youdao_draft') {
    if (typeof args.text !== 'string') invalidArgs('text 必须是字符串')
    return
  }

  if (typeof args.outputDir !== 'string' || args.outputDir.trim() === '') {
    invalidArgs('outputDir 必须是非空字符串')
  }
  if (toolName === 'youdao_file_status' && args.waitMs !== undefined) {
    if (!Number.isInteger(args.waitMs) || args.waitMs < 0 || args.waitMs > MAX_STATUS_WAIT_MS) {
      invalidArgs(`waitMs 必须是 0 到 ${MAX_STATUS_WAIT_MS} 的整数`)
    }
  }
  if (toolName !== 'youdao_file_upload') return

  for (const key of ['recursive', 'resume', 'retryFailed']) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') invalidArgs(`${key} 必须是布尔值`)
  }
  if (args.retryFailed && !args.resume) invalidArgs('retryFailed 只能和 resume=true 一起使用')
  if (args.inputPaths !== undefined) {
    if (!Array.isArray(args.inputPaths) || args.inputPaths.some(item => typeof item !== 'string' || item.trim() === '')) {
      invalidArgs('inputPaths 必须是非空字符串组成的数组')
    }
  }
  if (!args.resume && (!Array.isArray(args.inputPaths) || args.inputPaths.length === 0)) {
    invalidArgs('新建上传任务时 inputPaths 必须是非空数组；续传请设 resume=true')
  }
}

export function apply(ctx) {
  ctx.tools.register({
    name: 'youdao_draft',
    host: 'independent',
    description: TEXT_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: {
          type: 'string',
          description: '待初译的英文原文（单个词条或文本片段），最多 5000 字符。',
        },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          translation: { type: 'string', description: '有道返回并已还原保护片段的未校对初稿' },
          warnings: {
            type: 'array',
            items: { type: 'string' },
            description: '需要在校对时特别留意的提示',
          },
        },
        required: ['translation', 'warnings'],
      },
      render: (_args, value) => {
        const lines = ['有道初译（未校对）：', value.translation]
        if (value.warnings.length > 0) {
          lines.push('', '校对提示：', ...value.warnings.map(warning => '- ' + warning))
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      validateArgs('youdao_draft', args)
      const credentials = await readCredentials(ctx)
      return draftTranslate({ text: args.text, ...credentials, signal: exec.signal })
    },
  })

  ctx.tools.register({
    name: 'youdao_file_upload',
    description: UPLOAD_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        inputPaths: {
          type: 'array',
          items: { type: 'string' },
          description: '新建任务时必填：一个或多个绝对路径，可为支持的文档文件或目录。目录默认只扫描当前层，需递归时同时设 recursive=true。resume=true 时忽略此字段。',
        },
        outputDir: {
          type: 'string',
          description: '任务目录的绝对路径；新建时不存在会自动创建且目录中不能已有 youdao-file-job.json。续传时指向原任务目录。',
        },
        recursive: {
          type: 'boolean',
          description: '是否递归扫描 inputPaths 中的子目录；默认 false。',
        },
        resume: {
          type: 'boolean',
          description: '默认 false。设为 true 时不在新目录上传，而是打开 outputDir 原任务续传：只重发 queued 项；明确接口拒绝的 failed 项仅在同时设 retryFailed=true 时重试。uploading/uncertain 永不自动重发。',
        },
        retryFailed: {
          type: 'boolean',
          description: '默认 false；只能与 resume=true 一起用。显式重试 uploadState=failed（有道已明确拒绝）的条目；不会重试上传结果不确定的条目。',
        },
      },
      required: ['outputDir'],
    },
    output: {
      schema: JOB_OUTPUT_SCHEMA,
      render: (_args, value) => renderJobSummary(value),
    },
    timeoutMs: 900000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      validateArgs('youdao_file_upload', args)
      const credentials = await readCredentials(ctx)
      if (args.resume) {
        return resumeFileUploads({
          outputDir: args.outputDir,
          retryFailed: args.retryFailed ?? false,
          ...credentials,
          signal: exec.signal,
        })
      }
      return uploadFileBatch({
        inputPaths: args.inputPaths,
        outputDir: args.outputDir,
        recursive: args.recursive ?? false,
        ...credentials,
        signal: exec.signal,
      })
    },
  })

  ctx.tools.register({
    name: 'youdao_file_status',
    description: STATUS_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        outputDir: {
          type: 'string',
          description: '已有 youdao-file-job.json 的任务目录绝对路径',
        },
        waitMs: {
          type: 'integer',
          minimum: 0,
          maximum: MAX_STATUS_WAIT_MS,
          description: `本次调用最多等待多少毫秒；默认 ${DEFAULT_STATUS_WAIT_MS}，设为 0 只查询一轮。`,
        },
      },
      required: ['outputDir'],
    },
    output: {
      schema: JOB_OUTPUT_SCHEMA,
      render: (_args, value) => renderJobSummary(value),
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      validateArgs('youdao_file_status', args)
      const credentials = await readCredentials(ctx)
      return refreshFileJob({
        outputDir: args.outputDir,
        waitMs: args.waitMs ?? DEFAULT_STATUS_WAIT_MS,
        ...credentials,
        signal: exec.signal,
      })
    },
  })

  ctx.tools.register({
    name: 'youdao_file_download',
    description: DOWNLOAD_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        outputDir: {
          type: 'string',
          description: '已有 youdao-file-job.json 的任务目录绝对路径',
        },
      },
      required: ['outputDir'],
    },
    output: {
      schema: JOB_OUTPUT_SCHEMA,
      render: (_args, value) => renderJobSummary(value),
    },
    timeoutMs: 900000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      validateArgs('youdao_file_download', args)
      const credentials = await readCredentials(ctx)
      return downloadFileResults({ outputDir: args.outputDir, ...credentials, signal: exec.signal })
    },
  })
}
