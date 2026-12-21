import { GatewayError } from './errors.js'
import { DSH_PROOFREAD_TARGET } from './proofreader.js'

const CATALOG_TTL_MS = 30000

/**
 * Reads the DeepSeek Account model catalog through DSH and exposes only the
 * data the Chrome panel needs to offer supported model / reasoning choices.
 * The catalog is cached briefly; a refresh failure never silently changes the
 * caller's selected target.
 */
export function createProofreadOptionsLoader({
  llm,
  provider = DSH_PROOFREAD_TARGET.provider,
  defaultTarget = DSH_PROOFREAD_TARGET,
  ttlMs = CATALOG_TTL_MS,
  now = Date.now,
} = {}) {
  let cached = null
  let cachedAt = 0
  let pending = null

  async function build() {
    if (!llm || typeof llm.listModels !== 'function') {
      throw new GatewayError('proofread_catalog_unavailable', 'DSH 当前无法列出可选校对模型', 503)
    }
    let listed
    try {
      listed = await llm.listModels(provider)
    } catch (error) {
      throw new GatewayError('proofread_catalog_unavailable', '读取 DSH 模型列表失败：' + (error?.message || String(error)), 503)
    }
    const models = []
    for (const item of Array.isArray(listed) ? listed : []) {
      const id = typeof item === 'string' ? item : item?.id
      if (typeof id !== 'string' || !id.trim()) continue
      let info = null
      if (typeof llm.resolveModelInfo === 'function') {
        try {
          info = await llm.resolveModelInfo(item?.provider || provider, id)
        } catch {
          // The model still appears; effort selection then falls back to the
          // explicit target only and DSH validates the call at dispatch.
        }
      }
      const seenEfforts = new Set()
      const efforts = []
      for (const effort of Array.isArray(info?.reasoning?.efforts) ? info.reasoning.efforts : []) {
        const effortId = typeof effort === 'string' ? effort : effort?.id
        if (typeof effortId !== 'string' || !effortId || seenEfforts.has(effortId)) continue
        seenEfforts.add(effortId)
        efforts.push({ id: effortId, name: typeof effort === 'object' && effort?.name ? effort.name : effortId })
      }
      models.push({
        provider: item?.provider || provider,
        model: id,
        name: info?.name || item?.name || id,
        efforts,
        defaultEffort: typeof info?.reasoning?.defaultEffort === 'string' ? info.reasoning.defaultEffort : null,
      })
    }
    if (models.length === 0) {
      throw new GatewayError('proofread_catalog_unavailable', 'DSH 没有返回可用的校对模型', 503)
    }
    const target = {
      provider: defaultTarget.provider,
      model: defaultTarget.model,
      ...(defaultTarget.name ? { name: defaultTarget.name } : {}),
      ...(defaultTarget.reasoningEffort ? { reasoningEffort: defaultTarget.reasoningEffort } : {}),
    }
    cached = { default: target, models }
    cachedAt = now()
    return cached
  }

  return async function options({ refresh = false } = {}) {
    if (!refresh && cached && now() - cachedAt < ttlMs) return cached
    if (pending) return pending
    pending = build()
    try {
      return await pending
    } finally {
      pending = null
    }
  }
}
