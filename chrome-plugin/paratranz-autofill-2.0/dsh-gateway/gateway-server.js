import http from 'node:http'
import { URL } from 'node:url'
import { GatewayError, errorPayload } from './errors.js'
import { SETTINGS_HTML } from './settings-page.js'

const MAX_BODY_BYTES = 128 * 1024
const SETTINGS_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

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
    version = '2.0.0',
    service,
    settingsHtml = SETTINGS_HTML,
  } = options
  if (!token) throw new Error('gateway token is required')
  if (!extensionOrigin) throw new Error('extension origin is required')
  if (!service) throw new Error('gateway service is required')

  let boundPort = port
  const isAllowedOrigin = origin => origin === undefined || origin === extensionOrigin ||
    origin === `http://${host}:${boundPort}` || origin === `http://localhost:${boundPort}`

  function sendJson(response, status, payload, origin) {
    const body = JSON.stringify(payload)
    response.statusCode = status
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Content-Length', Buffer.byteLength(body))
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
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
      response.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-PTA-Token',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
        'Cache-Control': 'no-store',
      })
      response.end()
      return
    }

    if (request.method === 'GET' && parsed.pathname === '/settings') {
      sendSettings(response)
      return
    }

    if (request.headers['x-pta-token'] !== token) {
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
    port,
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
          resolve()
          return
        }
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    },
  }
}
