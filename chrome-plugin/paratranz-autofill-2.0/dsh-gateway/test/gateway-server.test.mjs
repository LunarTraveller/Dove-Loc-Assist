import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createGatewayServer, probeExistingGateway } from '../gateway-server.js'
import shared from '../../shared/config.json' with { type: 'json' }

const TEST_TOKEN = 'a'.repeat(48)

function request(port, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = {}
    if (options.token !== false) headers['X-PTA-Token'] = options.token || TEST_TOKEN
    if (options.origin) headers.Origin = options.origin
    if (options.protocol !== undefined) headers['X-PTA-Protocol'] = String(options.protocol)
    if (options.headers) Object.assign(headers, options.headers)
    let payload
    if (options.json !== undefined) {
      payload = Buffer.from(JSON.stringify(options.json))
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = payload.length
    }
    const req = http.request({
      host: '127.0.0.1', port, path: options.path || '/health', method: options.method || 'GET', headers,
    }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { raw += chunk })
      res.on('end', () => {
        let body = raw
        try { body = raw ? JSON.parse(raw) : null } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body, raw })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function fakeService() {
  const calls = []
  let saved = false
  return {
    calls,
    async status() { return { credentialsConfigured: saved, model: { provider: 'p', model: 'm' }, skipProofreadDefault: false, hunyuanModeAvailable: true, hunyuan: { available: true, running: false } } },
    async proofreadOptions() { return { default: { provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', reasoningEffort: 'low' }, models: [{ provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', efforts: [{ id: 'low', name: 'Low' }], defaultEffort: 'high' }] } },
    async createJob(input) { calls.push(['create', input]); return { id: 'job-1', status: 'queued', stage: 'queued', createdAt: 1, updatedAt: 1 } },
    async getJob(id) { if (id !== 'job-1') { const { GatewayError } = await import('../errors.js'); throw new GatewayError('job_not_found', '翻译任务不存在或已过期', 404) } return { id, status: 'completed', stage: 'completed', result: { translation: '结果', proofread: true, autoSaveSafe: true, warnings: [] } } },
    async cancelJob(id) { calls.push(['cancel', id]); return { id, status: 'cancelled', stage: 'cancelled' } },
    async startHunyuan() { calls.push(['hunyuan-start']); return { available: true, running: true, starting: false, owned: true } },
    async stopHunyuan() { calls.push(['hunyuan-stop']); return { available: true, running: false, starting: false, owned: false, stopped: true } },
    async credentialsStatus() { return { configured: saved } },
    async saveCredentials(body) { calls.push(['save', body]); saved = true; return { configured: true } },
  }
}

test('gateway authenticates API calls and serves the settings page with a strict CSP', async t => {
  const service = fakeService()
  const gateway = createGatewayServer({
    port: 0,
    token: TEST_TOKEN,
    extensionOrigin: shared.chromeExtension.origin,
    version: '2.1.0',
    protocolVersion: 2,
    minProtocolVersion: 2,
    installMode: 'linked',
    installWarnings: [],
    service,
  })
  await gateway.start()
  t.after(() => gateway.stop())
  const port = gateway.port
  assert.ok(port > 0)

  let response = await request(port, { token: false })
  assert.equal(response.status, 403)
  assert.equal(response.body.error, 'unauthorized')
  assert.equal(response.headers['x-pta-protocol'], '2')
  assert.equal(response.headers['x-pta-version'], '2.1.0')
  assert.match(response.headers['access-control-expose-headers'], /X-PTA-Protocol/)

  response = await request(port, { protocol: 2 })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.service, 'paratranz-autofill-dsh-gateway')
  assert.equal(response.body.version, '2.1.0')
  assert.equal(response.body.protocolVersion, 2)
  assert.equal(response.body.minProtocolVersion, 2)
  assert.equal(response.body.installMode, 'linked')
  assert.deepEqual(response.body.installWarnings, [])
  assert.equal(response.body.platform, process.platform)
  assert.equal(response.body.credentialsConfigured, false)
  assert.equal(response.body.hunyuanModeAvailable, true)
  assert.equal(response.body.hunyuan.running, false)
  assert.equal(response.body.settingsUrl, `http://127.0.0.1:${port}/settings#token=${TEST_TOKEN}`)

  response = await request(port, { path: '/settings', token: false })
  assert.equal(response.status, 200)
  assert.match(response.headers['content-type'], /text\/html/)
  assert.match(response.headers['content-security-policy'], /default-src 'none'/)
  assert.match(response.raw, /appKey/)
  assert.doesNotMatch(response.raw, new RegExp(TEST_TOKEN))

  response = await request(port, { path: '/v1/proofread-options' })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.default.name, 'DeepSeek-V4.1-Flash')
  assert.equal(response.body.default.reasoningEffort, 'low')
  assert.deepEqual(response.body.models[0].efforts.map(item => item.id), ['low'])

  response = await request(port, {
    method: 'POST', path: '/v1/jobs', json: { source: 'Hello.', key: 'k:0' }, origin: shared.chromeExtension.origin,
  })
  assert.equal(response.status, 202)
  assert.equal(response.body.job.id, 'job-1')
  assert.equal(response.headers['access-control-allow-origin'], shared.chromeExtension.origin)
  assert.equal(response.headers['cache-control'], 'no-store')

  response = await request(port, { path: '/v1/jobs/job-1' })
  assert.equal(response.status, 200)
  assert.equal(response.body.job.result.translation, '结果')

  response = await request(port, { method: 'POST', path: '/v1/jobs/job-1/cancel', json: {} })
  assert.equal(response.status, 200)

  response = await request(port, { method: 'POST', path: '/v1/hunyuan/start', json: {} })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.hunyuan.running, true)
  response = await request(port, { method: 'POST', path: '/v1/hunyuan/stop', json: {} })
  assert.equal(response.status, 200)
  assert.equal(response.body.hunyuan.running, false)
  assert.equal(response.body.hunyuan.stopped, true)
  assert.deepEqual(service.calls.filter(call => call[0].startsWith('hunyuan-')), [['hunyuan-start'], ['hunyuan-stop']])

  response = await request(port, { method: 'POST', path: '/v1/jobs/job-1/clear-app', json: {} })
  assert.equal(response.status, 404)
  assert.equal(response.body.error, 'not_found')

  response = await request(port, { path: '/v1/jobs/missing' })
  assert.equal(response.status, 404)
  assert.equal(response.body.error, 'job_not_found')

  response = await request(port, { path: '/api/credentials/status' })
  assert.deepEqual(response.body, { ok: true, configured: false })
  response = await request(port, { method: 'POST', path: '/api/credentials', json: { appKey: 'k', appSecret: 's' } })
  assert.deepEqual(response.body, { ok: true, configured: true })
  assert.equal(service.calls.filter(call => call[0] === 'save').length, 1)
})

test('gateway rejects other origins and wrong methods', async t => {
  const gateway = createGatewayServer({
    port: 0,
    token: TEST_TOKEN,
    extensionOrigin: shared.chromeExtension.origin,
    service: fakeService(),
  })
  await gateway.start()
  t.after(() => gateway.stop())
  const port = gateway.port
  let response = await request(port, { origin: 'https://evil.example' })
  assert.equal(response.status, 403)
  assert.equal(response.body.error, 'origin_not_allowed')
  response = await request(port, { path: '/health', method: 'OPTIONS', token: false, origin: shared.chromeExtension.origin })
  assert.equal(response.status, 204)
  assert.match(response.headers['access-control-allow-headers'], /X-PTA-Protocol/)
  // OPTIONS without Origin must not throw or emit undefined header
  response = await request(port, { path: '/health', method: 'OPTIONS', token: false })
  assert.equal(response.status, 204)
  assert.equal(response.headers['access-control-allow-origin'], undefined)
  response = await request(port, { path: '/health', protocol: 1 })
  assert.equal(response.status, 426)
  assert.equal(response.body.error, 'protocol_mismatch')
  assert.equal(response.body.expectedProtocol, 2)
  assert.equal(response.body.receivedProtocol, 1)
  response = await request(port, { path: '/health', protocol: 99 })
  assert.equal(response.status, 426)
  assert.equal(response.body.error, 'protocol_mismatch')
  response = await request(port, { path: '/health', protocol: 'abc' })
  assert.equal(response.status, 426)
  assert.equal(response.body.error, 'protocol_mismatch')
  response = await request(port, { path: '/health', method: 'POST', json: {} })
  assert.equal(response.status, 405)
  response = await request(port, { path: '/v1/hunyuan/start', method: 'GET' })
  assert.equal(response.status, 405)
  response = await request(port, { path: '/v1/hunyuan/stop', method: 'GET' })
  assert.equal(response.status, 405)
  response = await request(port, { path: '/nope' })
  assert.equal(response.status, 404)
})

test('probeExistingGateway distinguishes sibling gateway from foreign listener', async t => {
  const gateway = createGatewayServer({
    port: 0,
    token: TEST_TOKEN,
    extensionOrigin: shared.chromeExtension.origin,
    version: '2.1.0',
    service: fakeService(),
  })
  await gateway.start()
  t.after(() => gateway.stop())

  const sibling = await probeExistingGateway({ host: '127.0.0.1', port: gateway.port, token: TEST_TOKEN })
  assert.equal(sibling.kind, 'sibling_gateway')
  assert.equal(sibling.version, '2.1.0')
  assert.equal(sibling.protocolVersion, 2)

  const foreign = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, service: 'something-else' }))
  })
  await new Promise(resolve => foreign.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => foreign.close(resolve)))
  const conflict = await probeExistingGateway({ host: '127.0.0.1', port: foreign.address().port, token: TEST_TOKEN })
  assert.equal(conflict.kind, 'port_conflict')
})
