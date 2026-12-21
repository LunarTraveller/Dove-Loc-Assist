import { GatewayError } from './errors.js'

export const CREDENTIAL_KEY = 'youdao-draft/default'

/** Extract only the two fields the Youdao client needs. */
export function credentialValues(record) {
  if (!record || record.kind !== 'grant' || typeof record.payload !== 'object' || record.payload === null) {
    return undefined
  }
  const { appKey, appSecret } = record.payload
  if (typeof appKey !== 'string' || typeof appSecret !== 'string') return undefined
  const key = appKey.trim()
  const secret = appSecret.trim()
  return key && secret ? { appKey: key, appSecret: secret } : undefined
}

export async function readYoudaoCredentials(credentials) {
  let record
  try {
    record = await credentials.readRecord(CREDENTIAL_KEY)
  } catch (error) {
    throw new GatewayError('credential_read_failed', '读取 DSH 本地凭据失败：' + (error?.message ?? String(error)), 500)
  }
  const values = credentialValues(record)
  if (!values) {
    throw new GatewayError(
      'credentials_missing',
      '尚未配置有道智云 appKey 和 appSecret。请从 ParaTranz 面板的黄色提示打开 DSH 凭据设置页填写。',
      409,
    )
  }
  return values
}

export async function credentialsStatus(credentials) {
  try {
    const record = await credentials.readRecord(CREDENTIAL_KEY)
    return { configured: Boolean(credentialValues(record)) }
  } catch (error) {
    throw new GatewayError('credential_read_failed', '读取 DSH 本地凭据失败：' + (error?.message ?? String(error)), 500)
  }
}

export async function saveYoudaoCredentials(credentials, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new GatewayError('invalid_credentials', '凭据内容格式无效', 400)
  }
  const appKey = typeof input.appKey === 'string' ? input.appKey.trim() : ''
  const appSecret = typeof input.appSecret === 'string' ? input.appSecret.trim() : ''
  if (!appKey || !appSecret) {
    throw new GatewayError('invalid_credentials', 'appKey 和 appSecret 都必须填写', 400)
  }
  if (appKey.length > 512 || appSecret.length > 2048) {
    throw new GatewayError('invalid_credentials', '凭据字段过长，请检查是否粘贴了多余内容', 400)
  }
  if (/[\r\n]/.test(appKey) || /[\r\n]/.test(appSecret)) {
    throw new GatewayError('invalid_credentials', '凭据字段不能包含换行', 400)
  }

  let record
  try {
    record = await credentials.modifyRecord(CREDENTIAL_KEY, async () => ({
      kind: 'grant',
      payload: { appKey, appSecret },
    }))
    if (record === undefined) record = await credentials.readRecord(CREDENTIAL_KEY)
  } catch (error) {
    throw new GatewayError('credential_write_failed', '保存到 DSH 本地凭据失败：' + (error?.message ?? String(error)), 500)
  }
  const stored = credentialValues(record || await credentials.readRecord(CREDENTIAL_KEY))
  if (!stored || stored.appKey !== appKey || stored.appSecret !== appSecret) {
    throw new GatewayError('credential_verify_failed', 'DSH 凭据库未能确认本次保存', 500)
  }
  return { configured: true }
}
