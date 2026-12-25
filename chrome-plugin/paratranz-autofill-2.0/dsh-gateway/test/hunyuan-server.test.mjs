import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { HunyuanServer } from '../hunyuan-server.js'

function workspaceFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pta2-hunyuan-server-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'runtime'), { recursive: true })
  fs.mkdirSync(path.join(root, 'models'), { recursive: true })
  for (const relative of [
    'start_server.ps1', 'stop_server.ps1',
    'runtime/llama-server.exe', 'models/Hy-MT3-30B-A3B-Q5_K_M.gguf',
  ]) fs.writeFileSync(path.join(root, relative), 'fixture')
  return root
}

function fakeChild() {
  const child = new EventEmitter()
  child.exitCode = null
  child.killed = 0
  child.kill = () => { child.killed += 1 }
  return child
}

test('status and plugin probes never start the model', async t => {
  const root = workspaceFixture(t)
  let spawned = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    spawnImpl: () => { spawned += 1; return fakeChild() },
    probeImpl: async () => ({ reachable: false, ready: false }),
    isListeningImpl: async () => false,
  })
  const status = await server.status()
  assert.equal(status.available, true)
  assert.equal(status.running, false)
  assert.equal(status.starting, false)
  assert.equal(spawned, 0)
})

test('streams an already-running workspace model without spawning a duplicate and only stop() closes it', async t => {
  const root = workspaceFixture(t)
  let running = true
  let spawned = 0
  let stopped = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    spawnImpl: () => { spawned += 1; return fakeChild() },
    probeImpl: async () => running ? { reachable: true, ready: true, models: ['Hy-MT3-Q5'] } : { reachable: false, ready: false },
    isListeningImpl: async () => running,
    stopImpl: async () => { stopped += 1; running = false },
    delay: async () => {},
  })
  const started = await server.ensureStarted()
  assert.equal(started.running, true)
  assert.equal(started.owned, false)
  assert.equal(spawned, 0)
  await server.dispose()
  assert.equal(stopped, 0)
  assert.equal(running, true)
  const result = await server.stop()
  assert.equal(result.running, false)
  assert.equal(result.stopped, true)
  assert.equal(stopped, 1)
  const again = await server.stop()
  assert.equal(again.stopped, false)
  // The guarded stop script is always executed; it is idempotent when idle.
  assert.equal(stopped, 2)
})

test('stop always runs the guarded script even when HTTP probing is unreliable and confirms the OS port is closed', async t => {
  const root = workspaceFixture(t)
  let occupied = true
  let stopCalls = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    // Simulates a hung/busy listener: /health times out, but TCP still accepts.
    probeImpl: async () => ({ reachable: false, ready: false }),
    isListeningImpl: async () => occupied,
    stopImpl: async () => { stopCalls += 1; occupied = false },
    delay: async () => {},
  })
  const result = await server.stop()
  assert.equal(stopCalls, 1)
  assert.equal(result.running, false)
  assert.equal(result.stopped, true)
})

test('stop refuses to report success if the guarded script fails or the TCP listener remains', async t => {
  const root = workspaceFixture(t)
  let occupied = true
  let stopCalls = 0
  let clock = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    stopTimeoutMs: 20,
    probeImpl: async () => ({ reachable: false, ready: false }),
    isListeningImpl: async () => occupied,
    stopImpl: async () => { stopCalls += 1 },
    delay: async () => { clock += 10 },
    now: () => clock,
  })
  await assert.rejects(() => server.stop(), error => error.code === 'hunyuan_stop_failed' && /仍检测到本机服务/.test(error.message))
  assert.equal(stopCalls, 1)
  occupied = false
})

test('ensureStarted spawns the workspace PowerShell script, waits for readiness and tracks ownership', async t => {
  const root = workspaceFixture(t)
  let running = false
  let stopCalls = 0
  let spawnCall
  const child = fakeChild()
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    pollIntervalMs: 1,
    spawnImpl: (command, args, options) => {
      spawnCall = { command, args, options }
      queueMicrotask(() => { running = true })
      return child
    },
    probeImpl: async () => running ? { reachable: true, ready: true, models: ['Hy-MT3-Q5'] } : { reachable: false, ready: false },
    isListeningImpl: async () => running,
    stopImpl: async () => { stopCalls += 1; running = false },
    delay: async () => { await Promise.resolve() },
  })
  const started = await server.ensureStarted()
  assert.equal(started.running, true)
  assert.equal(started.owned, true)
  assert.equal(spawnCall.command, 'powershell.exe')
  assert.equal(spawnCall.args.includes('-File'), true)
  assert.equal(spawnCall.args.includes(path.join(root, 'start_server.ps1')), true)
  assert.equal(spawnCall.args.includes(String(server.port)), true)
  assert.equal(spawnCall.options.windowsHide, true)
  await server.dispose()
  assert.equal(stopCalls, 1)
  assert.equal(running, false)
  assert.equal(server.owned, false)
})

test('a port occupied by another model fails as a conflict and never spawns or kills it', async t => {
  const root = workspaceFixture(t)
  let spawned = 0
  let stopped = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    spawnImpl: () => { spawned += 1; return fakeChild() },
    probeImpl: async () => ({ reachable: true, ready: false, models: ['SomeOtherModel'] }),
    isListeningImpl: async () => true,
    stopImpl: async () => { stopped += 1 },
  })
  await assert.rejects(() => server.ensureStarted(), error => error.code === 'hunyuan_port_conflict')
  assert.equal(spawned, 0)
  assert.equal(stopped, 0)
})

test('early process exit is a clear start failure and does not leave the child running', async t => {
  const root = workspaceFixture(t)
  const child = fakeChild()
  child.exitCode = 1
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    spawnImpl: () => child,
    probeImpl: async () => ({ reachable: false, ready: false }),
    isListeningImpl: async () => false,
    stopImpl: async () => {},
    delay: async () => {},
  })
  await assert.rejects(
    () => server.ensureStarted(),
    error => error.code === 'hunyuan_start_failed' && /代码 1/.test(error.message),
  )
  assert.equal(child.killed, 1)
  assert.equal(server.owned, false)
})

test('dispose queues behind an in-flight start and stops the instance it owns', async t => {
  const root = workspaceFixture(t)
  let running = false
  let stopCalls = 0
  let spawnedResolve
  const spawned = new Promise(resolve => { spawnedResolve = resolve })
  let releaseDelay
  const gate = new Promise(resolve => { releaseDelay = resolve })
  let firstDelay = true
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    spawnImpl: () => {
      running = true
      spawnedResolve()
      return fakeChild()
    },
    probeImpl: async () => running
      ? { reachable: true, ready: true, models: ['Hy-MT3-Q5'] }
      : { reachable: false, ready: false },
    isListeningImpl: async () => running,
    stopImpl: async () => { stopCalls += 1; running = false },
    delay: async () => {
      if (firstDelay) { firstDelay = false; await gate }
    },
  })
  const starting = server.ensureStarted()
  await spawned
  assert.equal(server.owned, true)
  const disposing = server.dispose()
  releaseDelay()
  const started = await starting
  await disposing
  assert.equal(started.running, true)
  assert.equal(stopCalls, 1)
  assert.equal(running, false)
  assert.equal(server.owned, false)
  await assert.rejects(() => server.ensureStarted(), error => error.code === 'hunyuan_unavailable')
})

test('dispose before a queued start begins prevents that unload-race spawn', async t => {
  const root = workspaceFixture(t)
  let spawned = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    spawnImpl: () => { spawned += 1; return fakeChild() },
    probeImpl: async () => ({ reachable: false, ready: false }),
    isListeningImpl: async () => false,
    stopImpl: async () => {},
    delay: async () => {},
  })
  const starting = server.ensureStarted()
  const disposing = server.dispose()
  await assert.rejects(() => starting, error => error.code === 'hunyuan_unavailable')
  await disposing
  assert.equal(spawned, 0)
})

test('stop reports failure instead of claiming VRAM was released', async t => {
  const root = workspaceFixture(t)
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'win32',
    logFile: '',
    probeImpl: async () => ({ reachable: true, ready: true, models: ['Hy-MT3-Q5'] }),
    isListeningImpl: async () => true,
    stopImpl: async () => { throw new Error('拒绝停止未知进程') },
    delay: async () => {},
  })
  await assert.rejects(
    () => server.stop(),
    error => error.code === 'hunyuan_stop_failed' && /拒绝停止未知进程/.test(error.message),
  )
  assert.equal((await server.status()).running, true)
})

test('probe requires both healthy status and the exact Hy-MT3-Q5 model alias', async t => {
  const root = workspaceFixture(t)
  let ids = ['Hy-MT3-Q5']
  const fetchImpl = async url => {
    if (url.endsWith('/health')) return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
    return new Response(JSON.stringify({ data: ids.map(id => ({ id })) }), { status: 200 })
  }
  const server = new HunyuanServer({ hunyuanDir: root, platform: 'win32', logFile: '', fetchImpl })
  assert.equal((await server.probe()).ready, true)
  ids = ['Another-Model']
  assert.deepEqual(await server.probe(), { reachable: true, ready: false, models: ['Another-Model'] })
})

test('non-Windows platforms cleanly report Hunyuan unavailable without spawning powershell.exe', async t => {
  const root = workspaceFixture(t)
  let spawned = 0
  let stopped = 0
  const server = new HunyuanServer({
    hunyuanDir: root,
    platform: 'darwin',
    logFile: '',
    spawnImpl: () => { spawned += 1; return fakeChild() },
    stopImpl: async () => { stopped += 1 },
    probeImpl: async () => ({ reachable: false, ready: false }),
    isListeningImpl: async () => false,
  })
  const status = await server.status()
  assert.equal(status.available, false)
  assert.equal(status.unavailableReason, 'platform_not_supported')
  await assert.rejects(
    () => server.ensureStarted(),
    error => error.code === 'hunyuan_unavailable' && error.details?.reason === 'platform_not_supported',
  )
  await assert.rejects(
    () => server.stop(),
    error => error.code === 'hunyuan_stop_failed' && error.details?.reason === 'platform_not_supported',
  )
  assert.equal(spawned, 0)
  assert.equal(stopped, 0)
})
