import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { execFile } from 'node:child_process'
import { GatewayError } from './errors.js'
import { HUNYUAN_MODEL } from './hunyuan-prompt.js'

const DEFAULT_START_TIMEOUT_MS = 120000
const DEFAULT_STOP_TIMEOUT_MS = 20000
const DEFAULT_PROBE_TIMEOUT_MS = 1500

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function defaultHunyuanDir(workspaceRoot) {
  return path.resolve(path.dirname(workspaceRoot), '混元')
}

/**
 * Owns the local 混元（MT3） llama-server lifecycle behind the DSH gateway.
 * Merely reading status or calling a health endpoint never starts the model.
 * Only ensureStarted() may spawn it, and explicit stop() verifies that the
 * workspace's own llama-server is no longer listening.
 */
export class HunyuanServer {
  constructor(options = {}) {
    if (!options.hunyuanDir) throw new Error('hunyuanDir is required')
    this.hunyuanDir = path.resolve(options.hunyuanDir)
    this.host = options.host || '127.0.0.1'
    this.port = Number(options.port) || 8080
    this.model = options.model || HUNYUAN_MODEL
    this.baseUrl = `http://${this.host}:${this.port}`
    this.startScript = path.join(this.hunyuanDir, 'start_server.ps1')
    this.stopScript = path.join(this.hunyuanDir, 'stop_server.ps1')
    this.runtimeExe = path.join(this.hunyuanDir, 'runtime', 'llama-server.exe')
    this.modelFile = path.join(this.hunyuanDir, 'models', 'Hy-MT3-30B-A3B-Q5_K_M.gguf')
    this.logFile = options.logFile === undefined
      ? path.join(this.hunyuanDir, 'logs', 'gateway-server.log')
      : options.logFile
    this.startTimeoutMs = options.startTimeoutMs || DEFAULT_START_TIMEOUT_MS
    this.stopTimeoutMs = options.stopTimeoutMs || DEFAULT_STOP_TIMEOUT_MS
    this.pollIntervalMs = options.pollIntervalMs || 500
    this.probeTimeoutMs = options.probeTimeoutMs || DEFAULT_PROBE_TIMEOUT_MS
    this.fetchImpl = options.fetchImpl || globalThis.fetch
    this.spawnImpl = options.spawnImpl || ((command, args, spawnOptions) => spawn(command, args, spawnOptions))
    this.stopImpl = options.stopImpl || (() => this.runStopScript())
    this.delay = options.delay || sleep
    this.probeImpl = options.probeImpl || (() => this.probe())
    this.isListeningImpl = options.isListeningImpl || (() => this.isTcpListening())
    this.child = null
    this.owned = false
    this.disposed = false
    this.starting = false
    this.queue = Promise.resolve()
    this.now = options.now || Date.now
    this.platform = options.platform || process.platform
  }

  isPlatformSupported() {
    return this.platform === 'win32'
  }

  enqueue(task) {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => {})
    return run
  }

  filesAvailable() {
    if (!this.isPlatformSupported()) return false
    return [this.startScript, this.stopScript, this.runtimeExe, this.modelFile].every(file => fs.existsSync(file))
  }

  async probe() {
    let health
    try {
      health = await this.fetchImpl(this.baseUrl + '/health', {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      })
    } catch {
      return { reachable: false, ready: false }
    }
    if (!health.ok) return { reachable: true, ready: false }
    let models
    try {
      models = await this.fetchImpl(this.baseUrl + '/v1/models', {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      })
    } catch {
      return { reachable: true, ready: false }
    }
    if (!models.ok) return { reachable: true, ready: false }
    let data
    try {
      data = await models.json()
    } catch {
      return { reachable: true, ready: false }
    }
    const ids = Array.isArray(data?.data)
      ? data.data.map(item => (typeof item === 'string' ? item : item?.id || item?.name)).filter(Boolean)
      : []
    return { reachable: true, ready: ids.includes(this.model), models: ids }
  }

  async safeProbe() {
    try {
      return await this.probeImpl()
    } catch {
      return { reachable: false, ready: false }
    }
  }

  isTcpListening() {
    return new Promise(resolve => {
      const socket = net.createConnection({ host: this.host === '0.0.0.0' ? '127.0.0.1' : this.host, port: this.port })
      let settled = false
      const finish = value => {
        if (settled) return
        settled = true
        socket.destroy()
        resolve(value)
      }
      // A TCP handshake succeeds even when the HTTP handler is too busy or
      // hung. Timeout is therefore treated conservatively as "still occupied".
      socket.setTimeout(1000, () => finish(true))
      socket.once('connect', () => finish(true))
      socket.once('error', () => finish(false))
    })
  }

  async isListening() {
    try {
      return Boolean(await this.isListeningImpl())
    } catch {
      return true
    }
  }

  terminateOwnedChild(child) {
    if (Number.isInteger(child?.pid) && this.platform === 'win32') {
      return new Promise(resolve => {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve())
      })
    }
    try { child?.kill?.() } catch { /* best effort during failure cleanup */ }
    return Promise.resolve()
  }

  statusView(probe, extra = {}) {
    return {
      available: this.filesAvailable(),
      running: probe.ready === true,
      starting: this.starting,
      owned: this.owned,
      model: this.model,
      baseUrl: this.baseUrl,
      ...(this.isPlatformSupported() ? {} : { unavailableReason: 'platform_not_supported' }),
      ...(extra.stopped === undefined ? {} : { stopped: extra.stopped }),
    }
  }

  async status() {
    return this.statusView(await this.safeProbe())
  }

  ensureStarted() {
    if (this.disposed) {
      return Promise.reject(new GatewayError('hunyuan_unavailable', '当前 DSH 网关正在卸载，不再启动混元（MT3）。', 503))
    }
    return this.enqueue(async () => {
      if (this.disposed) {
        throw new GatewayError('hunyuan_unavailable', '当前 DSH 网关正在卸载，不再启动混元（MT3）。', 503)
      }
      this.starting = true
      try {
        const result = await this.ensureStartedUnsafe()
        return { ...result, starting: false }
      } finally {
        this.starting = false
      }
    })
  }

  async ensureStartedUnsafe() {
    if (!this.isPlatformSupported()) {
      throw new GatewayError(
        'hunyuan_unavailable',
        `当前平台（${this.platform}）不支持启动本机混元（MT3）PowerShell 脚本，请在 Windows 上使用。`,
        503,
        { reason: 'platform_not_supported', platform: this.platform },
      )
    }
    let probe = await this.safeProbe()
    if (probe.ready) {
      // An already-running workspace server is used only after explicit user
      // confirmation at the API/UI layer; this call itself is that confirmation.
      return this.statusView(probe)
    }
    if (!this.filesAvailable()) {
      throw new GatewayError('hunyuan_unavailable', '未找到本机混元（MT3）的启动脚本、运行时或模型文件。', 503)
    }
    if (probe.reachable) {
      throw new GatewayError(
        'hunyuan_port_conflict',
        `端口 ${this.port} 已被占用，或该服务不是模型 ${this.model}；未启动混元（MT3），也不会停止未知进程。`,
        503,
        { models: probe.models || [] },
      )
    }
    if (await this.isListening()) {
      throw new GatewayError(
        'hunyuan_port_conflict',
        `端口 ${this.port} 已被占用或暂时无响应；未启动混元（MT3），也不会停止未知进程。`,
        503,
      )
    }
    if (this.logFile) fs.mkdirSync(path.dirname(this.logFile), { recursive: true })
    const args = [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.startScript,
      '-Port', String(this.port),
    ]
    if (this.logFile) args.push('-LogFile', this.logFile)
    let child
    let spawnError = null
    try {
      child = this.spawnImpl('powershell.exe', args, {
        cwd: this.hunyuanDir,
        windowsHide: true,
        stdio: 'ignore',
      })
    } catch (error) {
      throw new GatewayError('hunyuan_start_failed', `无法启动混元（MT3）：${error?.message || '启动进程失败'}`, 503)
    }
    this.child = child
    this.owned = true
    child.once?.('error', error => { spawnError = error })
    const deadline = this.now() + this.startTimeoutMs
    let reason = '等待模型加载超时'
    while (this.now() < deadline) {
      if (spawnError) {
        reason = `启动进程失败：${spawnError.message || spawnError}`
        break
      }
      if (typeof child.exitCode === 'number') {
        reason = `启动进程提前退出（代码 ${child.exitCode}）`
        break
      }
      await this.delay(this.pollIntervalMs)
      probe = await this.safeProbe()
      if (probe.ready) {
        return this.statusView(probe)
      }
      if (probe.reachable && Array.isArray(probe.models) && probe.models.length > 0 && !probe.models.includes(this.model)) {
        reason = `端口 ${this.port} 上运行的不是模型 ${this.model}`
        break
      }
    }
    // The PowerShell wrapper launches llama-server as a child process, so a
    // plain child.kill() can orphan the GPU process on Windows. Kill our own
    // process tree first, then use the guarded workspace stop script if a
    // listener still remains.
    try {
      await this.terminateOwnedChild(child)
      if (await this.isListening()) await this.stopImpl()
    } catch { /* preserve the original start failure */ }
    this.child = null
    this.owned = false
    throw new GatewayError(
      'hunyuan_start_failed',
      `混元（MT3）启动失败：${reason}。请检查显存和本机混元日志后重试。`,
      503,
    )
  }

  runStopScript() {
    return new Promise((resolve, reject) => {
      execFile('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', this.stopScript, '-Port', String(this.port),
      ], {
        cwd: this.hunyuanDir,
        windowsHide: true,
        timeout: this.stopTimeoutMs,
      }, (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message || '').trim().slice(0, 400)
          reject(new Error(detail || '停止脚本失败'))
        } else {
          resolve(String(stdout || '').trim())
        }
      })
    })
  }

  stop() {
    return this.enqueue(() => this.stopUnsafe())
  }

  async stopUnsafe() {
    if (!this.isPlatformSupported()) {
      throw new GatewayError(
        'hunyuan_stop_failed',
        `当前平台（${this.platform}）不支持调用本机混元（MT3）停止脚本。`,
        503,
        { reason: 'platform_not_supported', platform: this.platform },
      )
    }
    let probe = await this.safeProbe()
    if (!fs.existsSync(this.stopScript)) {
      throw new GatewayError('hunyuan_stop_failed', '找不到本机混元的停止脚本，未能确认模型已停止。', 503)
    }
    const hadListener = Boolean(probe.reachable || probe.ready) || await this.isListening()
    try {
      // Always execute the guarded workspace script. A timed-out /health probe
      // or a busy model must never be mistaken for "port already closed".
      await this.stopImpl()
    } catch (error) {
      throw new GatewayError('hunyuan_stop_failed', `停止混元（MT3）失败：${error?.message || '停止脚本失败'}`, 503)
    }
    const deadline = this.now() + this.stopTimeoutMs
    do {
      await this.delay(this.pollIntervalMs)
      if (!(await this.isListening())) {
        this.child = null
        this.owned = false
        return this.statusView({ reachable: false, ready: false }, { stopped: hadListener })
      }
    } while (this.now() < deadline)
    throw new GatewayError('hunyuan_stop_failed', '已请求停止混元（MT3），但仍检测到本机服务，显存可能尚未释放。', 503)
  }

  dispose() {
    this.disposed = true
    // Queue after any in-flight start. The ownership check happens only when
    // this task runs, so a start that was still probing or spawning is seen
    // and cleaned up instead of escaping during gateway unload.
    return this.enqueue(async () => {
      if (!this.owned) return
      try { await this.stopUnsafe() } catch { /* gateway shutdown must still finish */ }
    })
  }
}
