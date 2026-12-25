import { createHash, randomUUID } from 'node:crypto'
import { GatewayError } from './errors.js'
import { credentialsStatus, readYoudaoCredentials } from './credentials.js'
import { draftTranslate as defaultDraftTranslate, YoudaoError } from './youdao.js'
import { validateCandidate } from './validation.js'

const ACTIVE = new Set(['queued', 'drafting', 'proofreading', 'validating'])
const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
const DATA_ERROR_CODES = new Set([
  'data_not_configured',
  'data_path_invalid',
  'data_rules_missing',
  'data_version_too_old',
])

function requireString(value, field, { required = false, max = 5000 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new GatewayError('invalid_request', `${field} 必填`, 400)
    return ''
  }
  if (typeof value !== 'string') throw new GatewayError('invalid_request', `${field} 必须是字符串`, 400)
  if (required && value.trim().length === 0) throw new GatewayError('invalid_request', `${field} 不能为空`, 400)
  if (value.length > max) throw new GatewayError('invalid_request', `${field} 超过 ${max} 字符上限`, 400)
  return value
}

function readProofreadTarget(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new GatewayError('invalid_request', 'proofreadTarget 必须是对象', 400)
  }
  const provider = requireString(value.provider, 'proofreadTarget.provider', { required: true, max: 100 }).trim()
  const model = requireString(value.model, 'proofreadTarget.model', { required: true, max: 160 }).trim()
  let reasoningEffort
  if (value.reasoningEffort !== undefined && value.reasoningEffort !== null) {
    reasoningEffort = requireString(value.reasoningEffort, 'proofreadTarget.reasoningEffort', { max: 40 }).trim()
    if (!reasoningEffort) throw new GatewayError('invalid_request', 'proofreadTarget.reasoningEffort 不能为空', 400)
  }
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

function publicError(error) {
  if (error instanceof GatewayError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    }
  }
  if (error instanceof YoudaoError || error?.name === 'YoudaoError') {
    return { code: 'youdao_' + String(error.code || 'failed').toLowerCase(), message: error.message || '有道翻译失败' }
  }
  return { code: 'translation_failed', message: '翻译流程异常，未返回候选译文' }
}

export class TranslationService {
  constructor(options) {
    this.credentials = options.credentials
    this.draftTranslate = options.draftTranslate || defaultDraftTranslate
    this.proofreader = options.proofreader
    this.referenceLibrary = options.referenceLibrary
    this.proofreadModel = options.proofreadModel || null
    this.getProofreadOptions = options.getProofreadOptions || null
    this.appTranslator = options.appTranslator || null
    this.hunyuanTranslator = options.hunyuanTranslator || null
    this.hunyuanServer = options.hunyuanServer || null
    this.idFactory = options.idFactory || randomUUID
    this.now = options.now || Date.now
    this.maxJobs = options.maxJobs || 100
    this.jobs = new Map()
    this.fingerprints = new Map()
  }

  modelView() {
    const target = this.proofreadModel
    return target && target.provider && target.model ? { ...target } : null
  }

  async status() {
    const { configured } = await credentialsStatus(this.credentials)
    const hunyuan = this.hunyuanServer
      ? await this.hunyuanServer.status()
      : { available: false, running: false, starting: false, owned: false }
    const dataInfo = typeof this.referenceLibrary?.inspectDataRepo === 'function'
      ? this.referenceLibrary.inspectDataRepo()
      : null
    return {
      credentialsConfigured: configured,
      appModeAvailable: Boolean(this.appTranslator),
      hunyuanModeAvailable: Boolean(this.hunyuanTranslator && this.hunyuanServer),
      hunyuan,
      model: this.modelView(),
      skipProofreadDefault: false,
      platform: process.platform,
      ...(dataInfo ? {
        dataStatus: dataInfo.dataStatus,
        dataVersion: dataInfo.dataVersion,
        minDataVersion: dataInfo.minDataVersion,
        dataUpdatedAt: dataInfo.dataUpdatedAt,
        dataCommit: dataInfo.dataCommit,
        dataRepoConfigured: dataInfo.dataRepoConfigured,
        dataRepoName: dataInfo.dataRepoName,
        dataFiles: dataInfo.dataFiles,
        dataWarnings: dataInfo.dataWarnings,
        dataSync: dataInfo.dataSync,
      } : {}),
    }
  }

  async startHunyuan() {
    if (!this.hunyuanServer || !this.hunyuanTranslator) {
      throw new GatewayError('hunyuan_unavailable', '当前 DSH 网关未配置本机混元（MT3）。', 503)
    }
    return this.hunyuanServer.ensureStarted()
  }

  async stopHunyuan() {
    if (!this.hunyuanServer) {
      throw new GatewayError('hunyuan_unavailable', '当前 DSH 网关未配置本机混元（MT3）。', 503)
    }
    return this.hunyuanServer.stop()
  }

  async credentialsStatus() {
    return credentialsStatus(this.credentials)
  }

  async proofreadOptions() {
    if (typeof this.getProofreadOptions !== 'function') {
      throw new GatewayError('proofread_catalog_unavailable', 'DSH 当前无法列出可选校对模型', 503)
    }
    return this.getProofreadOptions()
  }

  view(job) {
    return {
      id: job.id,
      status: job.status,
      stage: job.stage,
      provider: job.provider,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      ...(job.result ? { result: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
    }
  }

  cleanup() {
    if (this.jobs.size <= this.maxJobs) return
    const removable = [...this.jobs.values()]
      .filter(job => TERMINAL.has(job.status))
      .sort((left, right) => left.updatedAt - right.updatedAt)
    while (this.jobs.size > this.maxJobs && removable.length > 0) {
      const job = removable.shift()
      this.jobs.delete(job.id)
      if (this.fingerprints.get(job.fingerprint) === job.id) this.fingerprints.delete(job.fingerprint)
    }
  }

  createJob(input) {
    const source = requireString(input?.source, 'source', { required: true, max: 5000 })
      .replace(/\r\n?/g, '\n')
      .trim()
    const key = requireString(input?.key, 'key', { max: 512 })
    const filePath = requireString(input?.filePath, 'filePath', { max: 2048 })
    const project = requireString(input?.project, 'project', { max: 256 })
    if (input?.skipProofread !== undefined && typeof input.skipProofread !== 'boolean') {
      throw new GatewayError('invalid_request', 'skipProofread 必须是布尔值', 400)
    }
    const skipProofread = input?.skipProofread === true
    const provider = input?.provider === undefined ? 'api' : input.provider
    if (provider !== 'api' && provider !== 'app' && provider !== 'hunyuan') {
      throw new GatewayError('invalid_request', 'provider 只能是 api、app 或 hunyuan', 400)
    }
    if (provider === 'app' && !this.appTranslator) {
      throw new GatewayError('youdao_app_unavailable', '当前 DSH 网关未启用 APP 模式。', 503)
    }
    if (provider === 'hunyuan') {
      if (skipProofread) {
        throw new GatewayError('invalid_request', '小模型模式必须经过 DSH 校对，不能跳过校对。', 400)
      }
      if (!this.hunyuanTranslator || !this.hunyuanServer) {
        throw new GatewayError('hunyuan_unavailable', '当前 DSH 网关未配置本机混元（MT3）。', 503)
      }
    }
    const proofreadTarget = readProofreadTarget(input?.proofreadTarget)
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([source, key, filePath, project, skipProofread, provider, proofreadTarget]))
      .digest('hex')

    const existingId = this.fingerprints.get(fingerprint)
    if (existingId) {
      const existing = this.jobs.get(existingId)
      // APP jobs always perform a new desktop-app request. They may still
      // share an active job, but a completed APP result is never replayed.
      if (existing && (ACTIVE.has(existing.status) || (existing.status === 'completed' && provider === 'api'))) {
        return { ...this.view(existing), reused: true }
      }
    }

    const now = this.now()
    const job = {
      id: this.idFactory(),
      fingerprint,
      source,
      key,
      filePath,
      project,
      skipProofread,
      provider,
      proofreadTarget,
      status: 'queued',
      stage: 'queued',
      createdAt: now,
      updatedAt: now,
      controller: new AbortController(),
      result: null,
      error: null,
    }
    this.jobs.set(job.id, job)
    this.fingerprints.set(fingerprint, job.id)
    job.promise = this.#run(job)
    this.cleanup()
    return this.view(job)
  }

  getJob(id) {
    const job = this.jobs.get(id)
    if (!job) throw new GatewayError('job_not_found', '翻译任务不存在或已过期', 404)
    return this.view(job)
  }

  async waitForJob(id) {
    const job = this.jobs.get(id)
    if (!job) throw new GatewayError('job_not_found', '翻译任务不存在或已过期', 404)
    await job.promise
    return this.view(job)
  }

  cancelJob(id) {
    const job = this.jobs.get(id)
    if (!job) throw new GatewayError('job_not_found', '翻译任务不存在或已过期', 404)
    if (TERMINAL.has(job.status)) return this.view(job)
    job.controller.abort()
    job.status = 'cancelled'
    job.stage = 'cancelled'
    job.updatedAt = this.now()
    job.error = { code: 'cancelled', message: '任务已取消' }
    return this.view(job)
  }

  async #run(job) {
    const { signal } = job.controller
    const assertActive = () => {
      if (signal.aborted) throw new GatewayError('cancelled', '任务已取消', 499)
    }
    const setStage = (status, stage) => {
      if (signal.aborted) return
      job.status = status
      job.stage = stage
      job.updatedAt = this.now()
    }
    try {
      const isHunyuan = job.provider === 'hunyuan'
      let dataInspection = null
      if (!job.skipProofread && typeof this.referenceLibrary?.assertReady === 'function') {
        dataInspection = this.referenceLibrary.assertReady()
      }
      setStage('drafting', isHunyuan ? 'hunyuan_draft' : 'youdao_draft')
      let draft
      if (isHunyuan) {
        if (!this.hunyuanTranslator) {
          throw new GatewayError('hunyuan_unavailable', '当前 DSH 网关未配置本机混元（MT3）。', 503)
        }
        let draftContext
        try {
          draftContext = this.referenceLibrary.buildHunyuanContext({
            source: job.source,
            key: job.key,
            filePath: job.filePath,
            project: job.project,
          })
        } catch (error) {
          if (error instanceof GatewayError && DATA_ERROR_CODES.has(error.code)) throw error
          throw new GatewayError('hunyuan_prepare_failed', 'DSH 未能准备本机混元的规范、术语和参考，未调用混元。' +
            (error?.message ? `（${error.message}）` : ''), 503)
        }
        draft = await this.hunyuanTranslator({
          source: job.source,
          key: job.key,
          filePath: job.filePath,
          project: job.project,
          context: draftContext,
          signal,
        })
        assertActive()
      } else if (job.provider === 'app') {
        if (!this.appTranslator) {
          throw new GatewayError('youdao_app_unavailable', '当前 DSH 网关未启用 APP 模式。', 503)
        }
        draft = await this.appTranslator.translate({ text: job.source, signal })
        assertActive()
      } else {
        const credentials = await readYoudaoCredentials(this.credentials)
        assertActive()
        draft = await this.draftTranslate({
          text: job.source,
          ...credentials,
          signal,
        })
      }
      assertActive()
      if (!draft || typeof draft.translation !== 'string') {
        throw new GatewayError(
          job.provider === 'app' ? 'youdao_app_bad_result' : (isHunyuan ? 'hunyuan_bad_result' : 'youdao_bad_result'),
          job.provider === 'app' ? '有道翻译软件没有返回可用初稿' : (isHunyuan ? '混元（MT3）没有返回可用初稿' : '有道没有返回可用初稿'),
          502
        )
      }
      const draftWarnings = Array.isArray(draft.warnings) ? draft.warnings.filter(item => typeof item === 'string') : []

      if (job.skipProofread) {
        setStage('validating', 'validating')
        const validation = validateCandidate(job.source, draft.translation)
        assertActive()
        const warnings = [...draftWarnings, ...validation.warnings]
        const unverifiedWarning = '有道机器初稿，尚未经过 DSH 校对，请自行校对。'
        if (!warnings.some(item => item.includes('尚未经过 DSH 校对'))) warnings.push(unverifiedWarning)
        job.result = {
          translation: draft.translation,
          proofread: false,
          unverified: true,
          uncertain: true,
          autoSaveSafe: false,
          warnings,
          youdaoWarnings: draftWarnings,
          model: null,
          protectedCount: validation.protectedCount,
        }
      } else {
        setStage('proofreading', 'dsh_proofreading')
        if (typeof this.proofreader !== 'function') {
          throw new GatewayError('proofread_unavailable', 'DSH 校对器不可用，未执行校对', 503)
        }
        const context = this.referenceLibrary.buildContext({
          source: job.source,
          key: job.key,
          filePath: job.filePath,
        })
        const metadata = { key: job.key, filePath: job.filePath, project: job.project }
        let target = this.proofreadModel
        if (job.proofreadTarget) {
          const options = await this.proofreadOptions()
          assertActive()
          const selectedModel = options.models.find(model =>
            model.provider === job.proofreadTarget.provider && model.model === job.proofreadTarget.model)
          if (!selectedModel) {
            throw new GatewayError('invalid_proofread_target', '选择的校对模型不在 DSH 当前可选列表中，未调用模型。', 400)
          }
          const effort = job.proofreadTarget.reasoningEffort || selectedModel.defaultEffort || undefined
          if (effort && !selectedModel.efforts.some(item => item.id === effort)) {
            throw new GatewayError('invalid_proofread_effort', '所选模型不支持该思考强度，未调用模型。', 400)
          }
          target = {
            provider: selectedModel.provider,
            model: selectedModel.model,
            ...(selectedModel.name ? { name: selectedModel.name } : {}),
            ...(effort ? { reasoningEffort: effort } : {}),
          }
        }
        const proof = await this.proofreader({
          source: job.source,
          draft: draft.translation,
          draftWarnings,
          draftProvider: job.provider,
          metadata,
          context,
          signal,
          target,
        })
        assertActive()
        setStage('validating', 'validating')
        const validation = validateCandidate(job.source, proof.translation)
        assertActive()
        const warnings = [...(proof.warnings || []), ...validation.warnings]
        if (proof.uncertain && !warnings.some(item => item.includes('人工确认'))) {
          warnings.push('DSH 校对标记为不确定，请人工确认。')
        }
        const autoSaveSafe = proof.uncertain !== true && warnings.length === 0
        job.result = {
          translation: proof.translation,
          proofread: true,
          unverified: false,
          uncertain: Boolean(proof.uncertain),
          autoSaveSafe,
          warnings,
          draftProvider: job.provider,
          draftWarnings,
          ...(job.provider === 'hunyuan' ? {} : { youdaoWarnings: draftWarnings }),
          ...(dataInspection && dataInspection.dataWarnings.length > 0 ? { dataWarnings: dataInspection.dataWarnings } : {}),
          ...(dataInspection?.dataVersion ? { dataVersion: dataInspection.dataVersion } : {}),
          model: proof.model || null,
          protectedCount: validation.protectedCount,
        }
      }
      assertActive()
      job.status = 'completed'
      job.stage = 'completed'
      job.error = null
      job.updatedAt = this.now()
    } catch (error) {
      if (signal.aborted || job.status === 'cancelled') return
      job.status = 'failed'
      job.stage = 'failed'
      job.error = publicError(error)
      job.updatedAt = this.now()
    } finally {
      job.controller = null
    }
  }
}
