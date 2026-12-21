import { createHash, randomUUID } from 'node:crypto'
import { GatewayError } from './errors.js'
import { credentialsStatus, readYoudaoCredentials } from './credentials.js'
import { draftTranslate as defaultDraftTranslate, YoudaoError } from './youdao.js'
import { validateCandidate } from './validation.js'

const ACTIVE = new Set(['queued', 'drafting', 'proofreading', 'validating'])
const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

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
    this.agentDefaultModel = options.agentDefaultModel
    this.idFactory = options.idFactory || randomUUID
    this.now = options.now || Date.now
    this.maxJobs = options.maxJobs || 100
    this.jobs = new Map()
    this.fingerprints = new Map()
  }

  modelView() {
    const selection = this.agentDefaultModel?.currentSelection?.()
    return selection && selection.provider && selection.model
      ? { provider: selection.provider, model: selection.model }
      : null
  }

  async status() {
    const { configured } = await credentialsStatus(this.credentials)
    return { credentialsConfigured: configured, model: this.modelView(), skipProofreadDefault: false }
  }

  async credentialsStatus() {
    return credentialsStatus(this.credentials)
  }

  view(job) {
    return {
      id: job.id,
      status: job.status,
      stage: job.stage,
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
    const key = requireString(input?.key, 'key', { max: 512 })
    const filePath = requireString(input?.filePath, 'filePath', { max: 2048 })
    const project = requireString(input?.project, 'project', { max: 256 })
    if (input?.skipProofread !== undefined && typeof input.skipProofread !== 'boolean') {
      throw new GatewayError('invalid_request', 'skipProofread 必须是布尔值', 400)
    }
    const skipProofread = input?.skipProofread === true
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([source, key, filePath, project, skipProofread]))
      .digest('hex')

    const existingId = this.fingerprints.get(fingerprint)
    if (existingId) {
      const existing = this.jobs.get(existingId)
      if (existing && (ACTIVE.has(existing.status) || existing.status === 'completed')) {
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
      setStage('drafting', 'youdao_draft')
      const credentials = await readYoudaoCredentials(this.credentials)
      assertActive()
      const draft = await this.draftTranslate({
        text: job.source,
        ...credentials,
        signal,
      })
      assertActive()
      if (!draft || typeof draft.translation !== 'string') {
        throw new GatewayError('youdao_bad_result', '有道没有返回可用初稿', 502)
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
        const proof = await this.proofreader({
          source: job.source,
          draft: draft.translation,
          draftWarnings,
          metadata,
          context,
          signal,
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
          youdaoWarnings: draftWarnings,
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
