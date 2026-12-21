import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const shared = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'config.json'), 'utf8'))
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'chrome-extension', 'manifest.json'), 'utf8'))

test('product name, versions, ports and tokens agree across manifests', () => {
  assert.equal(manifest.name, 'ParaTranz-autofill-2.0')
  assert.equal(manifest.version, shared.version)
  assert.equal(manifest.version, '2.0.0')
  const chromeConfig = require('../chrome-extension/src/config.js')
  assert.equal(chromeConfig.vscode.base, `http://${shared.vscodeBridge.host}:${shared.vscodeBridge.port}`)
  assert.equal(chromeConfig.vscode.token, shared.vscodeBridge.token)
  assert.equal(chromeConfig.dsh.base, `http://${shared.dshGateway.host}:${shared.dshGateway.port}`)
  assert.equal(chromeConfig.dsh.token, shared.dshGateway.token)
  assert.deepEqual(manifest.host_permissions.sort(), [
    `http://${shared.vscodeBridge.host}:${shared.vscodeBridge.port}/*`,
    `http://${shared.dshGateway.host}:${shared.dshGateway.port}/*`,
  ].sort())
  assert.notEqual(shared.vscodeBridge.token, shared.dshGateway.token)
  assert.equal(shared.vscodeBridge.token.length, 48)
  assert.equal(shared.dshGateway.token.length, 48)
})

test('the pinned Chrome public key derives the pinned extension id used by both gateways', () => {
  const der = Buffer.from(manifest.key, 'base64')
  const canonical = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }).export({ format: 'der', type: 'spki' })
  const digest = crypto.createHash('sha256').update(canonical).digest()
  let id = ''
  for (let index = 0; index < 16; index += 1) {
    id += String.fromCharCode(97 + (digest[index] >> 4))
    id += String.fromCharCode(97 + (digest[index] & 15))
  }
  assert.equal(id, shared.chromeExtension.id)
  assert.equal('chrome-extension://' + id, shared.chromeExtension.origin)
})

test('all distributable packages carry the 2.0 version and gateway publishes its required resources', () => {
  const vscode = JSON.parse(fs.readFileSync(path.join(root, 'vscode-bridge', 'package.json'), 'utf8'))
  const gateway = JSON.parse(fs.readFileSync(path.join(root, 'dsh-gateway', 'package.json'), 'utf8'))
  assert.equal(vscode.version, '2.0.0')
  assert.equal(gateway.version, '2.0.0')
  assert.equal(gateway.name, '@local/paratranz-autofill-gateway')
  assert.equal(vscode.publisher, 'local-tools')
  for (const relative of ['index.js', 'gateway-server.js', 'translation-service.js', 'hunyuan-prompt.js', 'hunyuan-server.js', 'hunyuan-translator.js',
    'youdao-app.js', 'proofreader.js', 'proofread-options.js', 'reference-library.js',
    'validation.js', 'credentials.js', 'youdao.js', 'settings-page.js', 'cordis.patch.yml', 'icon.svg',
    'locale/zh.json', 'locale/en.json', 'docs/DETAIL.md']) {
    assert.equal(fs.existsSync(path.join(root, 'dsh-gateway', relative)), true, relative)
  }
  for (const file of ['icon.svg', 'locale/zh.json', 'locale/en.json', 'docs/DETAIL.md']) {
    const allowed = gateway.files.some(pattern => {
      if (pattern === file) return true
      if (pattern === 'locale/*.json' && file.startsWith('locale/')) return true
      if (pattern === 'docs' && file.startsWith('docs/')) return true
      return false
    })
    assert.equal(allowed, true, `gateway files must include ${file}`)
  }
  const zh = JSON.parse(fs.readFileSync(path.join(root, 'dsh-gateway', 'locale', 'zh.json'), 'utf8'))
  const en = JSON.parse(fs.readFileSync(path.join(root, 'dsh-gateway', 'locale', 'en.json'), 'utf8'))
  assert.match(zh.meta.title, /ParaTranz自动装弹机/)
  assert.match(en.meta.title, /ParaTranz-autofill-2\.0/)
  assert.equal(vscode.displayName, 'ParaTranz自动装弹机 2.0 桥接')
  const panelSource = fs.readFileSync(path.join(root, 'chrome-extension', 'src', 'panel.js'), 'utf8')
  assert.match(panelSource, /'ParaTranz自动装弹机'/)
  assert.match(panelSource, /\['app', 'APP 模式'/)
  assert.match(panelSource, /data-theme="light"/)
  assert.match(panelSource, /theme-toggle/)
  assert.match(panelSource, /模型与思考强度/)
  assert.match(panelSource, /proofreadModel/)
  assert.match(panelSource, /混元（MT3）初译 → DSH 校对 → 填入/)
  assert.match(panelSource, /confirmAction/)
  assert.doesNotMatch(panelSource, /button\.disabled = true/)
  const controllerSource = fs.readFileSync(path.join(root, 'chrome-extension', 'src', 'controller.js'), 'utf8')
  assert.match(controllerSource, /const MODES = \['api', 'app', 'document', 'small'\]/)
  assert.match(controllerSource, /\/v1\/hunyuan\/start/)
  assert.match(controllerSource, /\/v1\/hunyuan\/stop/)
  assert.match(controllerSource, /start-hunyuan/)
  assert.match(controllerSource, /stop-hunyuan/)
  assert.match(controllerSource, /\/v1\/proofread-options/)
  assert.doesNotMatch(controllerSource, /clear-app/)
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'dsh-gateway', 'gateway-server.js'), 'utf8'), /clear-app/)
  assert.equal(gateway.files.includes('youdao-app.js'), true)
  assert.equal(gateway.files.includes('hunyuan-prompt.js'), true)
  assert.equal(gateway.files.includes('hunyuan-server.js'), true)
  assert.equal(gateway.files.includes('hunyuan-translator.js'), true)
})

test('Chrome content scripts exist in manifest order and background has no arbitrary remote endpoint', () => {
  const scripts = manifest.content_scripts[0].js
  assert.deepEqual(scripts, ['src/config.js', 'src/page-adapter.js', 'src/panel.js', 'src/controller.js', 'content.js'])
  for (const script of scripts) assert.equal(fs.existsSync(path.join(root, 'chrome-extension', script)), true, script)
  const background = fs.readFileSync(path.join(root, 'chrome-extension', 'background.js'), 'utf8')
  assert.match(background, /startsWith\(RUNTIME_CONFIG\.dsh\.base \+ '\/settings#token='\)/)
  assert.match(background, /TAB_SESSION_PREFIX/)
  assert.match(background, /chrome\.tabs\.onRemoved/)
  assert.doesNotMatch(background, /storage\.session\.get\(message\.defaults/)
  assert.doesNotMatch(background, /openapi\.youdao\.com/)
})

test('VS Code config resolves shared/config.json from the installed VSIX layout as well as source', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta2-installed-layout-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  fs.mkdirSync(path.join(temp, 'src'), { recursive: true })
  fs.mkdirSync(path.join(temp, 'shared'), { recursive: true })
  fs.copyFileSync(path.join(root, 'vscode-bridge', 'src', 'config.js'), path.join(temp, 'src', 'config.js'))
  fs.copyFileSync(path.join(root, 'shared', 'config.json'), path.join(temp, 'shared', 'config.json'))
  const installed = require(path.join(temp, 'src', 'config.js'))
  assert.equal(installed.PORT, shared.vscodeBridge.port)
  assert.equal(installed.TOKEN, shared.vscodeBridge.token)
  assert.equal(installed.VERSION, shared.version)
})
