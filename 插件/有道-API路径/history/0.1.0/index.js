import { CREDENTIAL_KEY, draftTranslate, YoudaoError } from './youdao.js'

export const name = 'youdao-draft'
export const inject = ['tools', 'credentials']

const DESCRIPTION = '用有道智云文本翻译，把一段英文原文做成简体中文机器初译，供后续校对。按用户工作流，所有初次翻译都先调用本工具；返回的是未校对草稿，不能直接当作最终译文。工具会保护 §颜色码、$变量$、£图标£、[引用] 和反斜线转义，并在返回前原样还原；若占位符未完整返回，会改为按片段翻译。只把待译文本发送到 openapi.youdao.com，不读取工作区文件。'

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

export function apply(ctx) {
  ctx.tools.register({
    name: 'youdao_draft',
    host: 'independent',
    description: DESCRIPTION,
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
      return draftTranslate({ text: args.text, ...credentials, signal: exec.signal })
    },
  })
}
