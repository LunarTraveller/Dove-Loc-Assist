import crypto from 'node:crypto'
import http from 'node:http'
import { URL } from 'node:url'
import { GatewayError, errorPayload } from './errors.js'
import { SETTINGS_HTML } from './settings-page.js'

const MAX_BODY_BYTES = 128 * 1024
const SETTINGS_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false
  const left = crypto.createHash('sha256').update(provided, 'utf8').digest()
  const right = crypto.createHash('sha256').update(expected, 'utf8').digest()
  return crypto.timingSafeEqual(left, right)
}

export async function probeExistingGateway({ host = '127.0.0.1', port, token, timeoutMs = 1500, fetchImpl = globalThis.fetch } = {}) {
  if (!port || typeof fetchImpl !== 'function') return { kind: 'port_conflict', reason: 'probe_unavailable' }
  const probeHost = host === '0.0.0.0' ? '127.0.0.1' : host
  try {
    const response = await fetchImpl(`http://${probeHost}:${port}/health`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(token ? { 'X-PTA-Token': token } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return { kind: 'port_conflict', status: response.status }
    const data = await response.json()
    if (data && data.ok === true && data.service === 'paratranz-autofill-dsh-gateway') {
      return { kind: 'sibling_gateway', version: data.version || null, protocolVersion: data.protocolVersion || null }
    }
    return { kind: 'port_conflict', reason: 'unexpected_service' }
  } catch {
    return { kind: 'port_conflict', reason: 'unreachable' }
  }
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    request.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new GatewayError('body_too_large', '请求内容过大', 413))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (size === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new GatewayError('invalid_json', '请求内容必须是 JSON 对象', 400))
          return
        }
        resolve(parsed)
      } catch {
        reject(new GatewayError('invalid_json', '请求内容不是有效 JSON', 400))
      }
    })
    request.on('error', reject)
  })
}

/**
 * Loopback HTTP gateway. `service` owns translation jobs and credentials;
 * this module owns transport, authentication, origin checks and JSON shapes.
 */
export function createGatewayServer(options) {
  const {
    host = '127.0.0.1',
    port = 17655,
    token,
    extensionOrigin,
    version = '2.1.0',
    protocolVersion = 2,
    minProtocolVersion = 2,
    requiredDshEngine = '^0.3.0-rc.4',
    installMode = 'linked',
    installWarnings = [],
    service,
    settingsHtml = SETTINGS_HTML,
  } = options
  if (!token) throw new Error('gateway token is required')
  if (!extensionOrigin) throw new Error('extension origin is required')
  if (!service) throw new Error('gateway service is required')

  let boundPort = port
  const isAllowedOrigin = origin => origin === undefined || origin === extensionOrigin ||
    origin === `http://${host}:${boundPort}` || origin === `http://localhost:${boundPort}`

  function setProtocolHeaders(response) {
    response.setHeader('X-PTA-Protocol', String(protocolVersion))
    response.setHeader('X-PTA-Version', String(version))
    response.setHeader('Access-Control-Expose-Headers', 'X-PTA-Protocol, X-PTA-Version')
  }

  function sendJson(response, status, payload, origin) {
    const body = JSON.stringify(payload)
    response.statusCode = status
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Content-Length', Buffer.byteLength(body))
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    setProtocolHeaders(response)
    if (origin && isAllowedOrigin(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Vary', 'Origin')
    }
    response.end(body)
  }

  function sendSettings(response) {
    const body = Buffer.from(settingsHtml, 'utf8')
    response.statusCode = 200
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.setHeader('Content-Length', body.length)
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', SETTINGS_CSP)
    setProtocolHeaders(response)
    response.end(body)
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin
    let parsed
    try {
      parsed = new URL(request.url, `http://${host}:${boundPort}`)
    } catch {
      sendJson(response, 400, { ok: false, error: 'bad_request', message: '请求地址无效' })
      return
    }

    if (!isAllowedOrigin(origin)) {
      sendJson(response, 403, { ok: false, error: 'origin_not_allowed', message: '请求来源不允许' })
      return
    }

    if (request.method === 'OPTIONS') {
      const headers = {
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-PTA-Token, X-PTA-Protocol, X-PTA-Client-Version',
        'Access-Control-Expose-Headers': 'X-PTA-Protocol, X-PTA-Version',
        'Access-Control-Max-Age': '600',
        'X-PTA-Protocol': String(protocolVersion),
        'X-PTA-Version': String(version),
        'Cache-Control': 'no-store',
      }
      if (origin) {
        headers['Access-Control-Allow-Origin'] = origin
        headers.Vary = 'Origin'
      }
      response.writeHead(204, headers)
      response.end()
      return
    }

    if (request.method === 'GET' && parsed.pathname === '/settings') {
      sendSettings(response)
      return
    }

    const rawProtocol = request.headers['x-pta-protocol']
    if (rawProtocol !== undefined) {
      const trimmedProtocol = String(rawProtocol).trim()
      const parsedProtocol = /^\d+$/.test(trimmedProtocol) ? Number(trimmedProtocol) : NaN
      if (!Number.isInteger(parsedProtocol) || parsedProtocol < minProtocolVersion || parsedProtocol > protocolVersion) {
        sendJson(response, 426, {
          ok: false,
          error: 'protocol_mismatch',
          message: `网关协议版本不匹配（收到 ${trimmedProtocol || '空'}，需要 ${minProtocolVersion}–${protocolVersion}），请更新三端并重载扩展与 DSH。`,
          expectedProtocol: protocolVersion,
          minProtocolVersion,
          receivedProtocol: Number.isInteger(parsedProtocol) ? parsedProtocol : trimmedProtocol,
        }, origin)
        return
      }
    }

    if (!timingSafeTokenEqual(request.headers['x-pta-token'], token)) {
      sendJson(response, 403, { ok: false, error: 'unauthorized', message: '网关鉴权失败' }, origin)
      return
    }

    try {
      const pathname = parsed.pathname
      if (request.method === 'GET' && (pathname === '/health' || pathname === '/v1/status')) {
        const status = await service.status()
        sendJson(response, 200, {
          ok: true,
          service: 'paratranz-autofill-dsh-gateway',
          version,
          protocolVersion,
          minProtocolVersion,
          requiredDshEngine,
          installMode,
          installWarnings,
          platform: process.platform,
          ...status,
          settingsUrl: `http://${host}:${boundPort}/settings#token=${encodeURIComponent(token)}`,
        }, origin)
        return
      }

      if (request.method === 'GET' && pathname === '/v1/proofread-options') {
        const options = await service.proofreadOptions()
        sendJson(response, 200, { ok: true, ...options }, origin)
        return
      }

      if (request.method === 'POST' && pathname === '/v1/hunyuan/start') {
        await readJsonBody(request)
        const hunyuan = await service.startHunyuan()
        sendJson(response, 200, { ok: true, hunyuan }, origin)
        return
      }

      if (request.method === 'POST' && pathname === '/v1/hunyuan/stop') {
        await readJsonBody(request)
        const hunyuan = await service.stopHunyuan()
        sendJson(response, 200, { ok: true, hunyuan }, origin)
        return
      }

      if (request.method === 'POST' && pathname === '/v1/jobs') {
        const input = await readJsonBody(request)
        const job = await service.createJob(input)
        sendJson(response, 202, { ok: true, job }, origin)
        return
      }

      const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(pathname)
      if (jobMatch && request.method === 'GET') {
        const job = await service.getJob(decodeURIComponent(jobMatch[1]))
        sendJson(response, 200, { ok: true, job }, origin)
        return
      }

      const cancelMatch = /^\/v1\/jobs\/([^/]+)\/cancel$/.exec(pathname)
      if (cancelMatch && request.method === 'POST') {
        await readJsonBody(request)
        const job = await service.cancelJob(decodeURIComponent(cancelMatch[1]))
        sendJson(response, 200, { ok: true, job }, origin)
        return
      }

      if (request.method === 'GET' && pathname === '/api/credentials/status') {
        const status = await service.credentialsStatus()
        sendJson(response, 200, { ok: true, ...status }, origin)
        return
      }

      if (request.method === 'POST' && pathname === '/api/credentials') {
        const body = await readJsonBody(request)
        const result = await service.saveCredentials(body)
        sendJson(response, 200, { ok: true, ...result }, origin)
        return
      }

      const knownPaths = pathname === '/health' || pathname === '/v1/status' || pathname === '/v1/jobs' ||
        pathname === '/v1/proofread-options' || jobMatch || cancelMatch ||
        pathname === '/v1/hunyuan/start' || pathname === '/v1/hunyuan/stop' ||
        pathname === '/api/credentials/status' || pathname === '/api/credentials'
      if (knownPaths) {
        sendJson(response, 405, { ok: false, error: 'method_not_allowed', message: '请求方法不允许' }, origin)
        return
      }
      sendJson(response, 404, { ok: false, error: 'not_found', message: '未知的网关接口' }, origin)
    } catch (error) {
      const mapped = errorPayload(error)
      sendJson(response, mapped.status, mapped.body, origin)
    }
  })

  return {
    server,
    host,
    get port() {
      return boundPort
    },
    start() {
      return new Promise((resolve, reject) => {
        const onError = error => {
          server.removeListener('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          server.removeListener('error', onError)
          const address = server.address()
          boundPort = typeof address === 'object' && address ? address.port : port
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, host)
      })
    },
    stop() {
      return new Promise(resolve => {
        if (!server.listening) {
          try { server.close() } catch {}
          resolve()
          return
        }
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}
