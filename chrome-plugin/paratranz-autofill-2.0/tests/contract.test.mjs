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

const LEGACY_TOKEN_SHA256 = new Set([
  'e504f53c3982c53eafd56f3a9c8095739c582806f00247fd1bd07175c8cb5d51',
  '8ab2e7e30adf9853c2d6dbd3f6b78a306944f031b8ea3c6e69b1b77907b5cc5b',
  '1d8698965390141d1a9d65906790cfc8dff8a48f921359bfd333698bfcc6f83b',
])

const FORBIDDEN_PERSONAL_STRINGS = [
  ['C:', '\\Users\\', 'ASUS'].join(''),
  ['C:', '/Users/', 'ASUS'].join(''),
  ['D:', '\\', '软件'].join(''),
  ['D:', '/', '软件'].join(''),
  ['E:', '\\', '群星汉化'].join(''),
  ['E:', '/', '群星汉化'].join(''),
  ['Lunar', 'Traveller', '/Dove-Loc-Assist'].join(''),
]

test('product name, versions, protocol, ports, licenses and empty git tokens agree across manifests', () => {
  assert.equal(manifest.name, 'ParaTranz-autofill-2.0')
  assert.equal(manifest.version, shared.version)
  assert.equal(shared.version, '2.1.0')
  assert.equal(shared.protocolVersion, 2)
  assert.equal(shared.minProtocolVersion, 2)
  assert.equal(shared.minDataVersion, '1.0.0')
  assert.equal(shared.requiredDshEngine, '^0.3.0-rc.4')
  assert.equal(shared.vscodeBridge.token, '')
  assert.equal(shared.dshGateway.token, '')

  const chromeConfig = require('../chrome-extension/src/config.js')
  assert.equal(chromeConfig.version, shared.version)
  assert.equal(chromeConfig.protocolVersion, shared.protocolVersion)
  assert.equal(chromeConfig.minProtocolVersion, shared.minProtocolVersion)
  assert.equal(chromeConfig.vscode.base, `http://${shared.vscodeBridge.host}:${shared.vscodeBridge.port}`)
  assert.equal(chromeConfig.vscode.token, '')
  assert.equal(chromeConfig.dsh.base, `http://${shared.dshGateway.host}:${shared.dshGateway.port}`)
  assert.equal(chromeConfig.dsh.token, '')
  assert.deepEqual(manifest.host_permissions.sort(), [
    `http://${shared.vscodeBridge.host}:${shared.vscodeBridge.port}/*`,
    `http://${shared.dshGateway.host}:${shared.dshGateway.port}/*`,
  ].sort())

  const vscodePkg = JSON.parse(fs.readFileSync(path.join(root, 'vscode-bridge', 'package.json'), 'utf8'))
  const gatewayPkg = JSON.parse(fs.readFileSync(path.join(root, 'dsh-gateway', 'package.json'), 'utf8'))
  assert.equal(vscodePkg.version, shared.version)
  assert.equal(gatewayPkg.version, shared.version)
  assert.equal(vscodePkg.license, 'LicenseRef-MITNC-1.0')
  assert.equal(gatewayPkg.license, 'LicenseRef-MITNC-1.0')
  assert.equal(gatewayPkg.engines.dsh, shared.requiredDshEngine)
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

test('gateway publishes its required resources and minimal data repo example exists', () => {
  const vscode = JSON.parse(fs.readFileSync(path.join(root, 'vscode-bridge', 'package.json'), 'utf8'))
  const gateway = JSON.parse(fs.readFileSync(path.join(root, 'dsh-gateway', 'package.json'), 'utf8'))
  assert.equal(gateway.name, '@local/paratranz-autofill-gateway')
  assert.equal(vscode.publisher, 'local-tools')
  for (const relative of [
    'index.js', 'gateway-server.js', 'translation-service.js', 'hunyuan-prompt.js',
    'hunyuan-server.js', 'hunyuan-translator.js', 'youdao-app.js', 'proofreader.js',
    'proofread-options.js', 'reference-library.js', 'validation.js', 'credentials.js',
    'youdao.js', 'settings-page.js', 'cordis.patch.yml', 'icon.svg',
    'locale/zh.json', 'locale/en.json', 'docs/DETAIL.md', 'defaults.json', 'local-config.js',
  ]) {
    assert.equal(fs.existsSync(path.join(root, 'dsh-gateway', relative)), true, relative)
  }
  for (const file of ['icon.svg', 'locale/zh.json', 'locale/en.json', 'docs/DETAIL.md', 'defaults.json', 'local-config.js']) {
    const allowed = gateway.files.some(pattern => {
      if (pattern === file) return true
      if (pattern === 'locale/*.json' && file.startsWith('locale/')) return true
      if (pattern === 'docs' && file.startsWith('docs/')) return true
      return false
    })
    assert.equal(allowed, true, `gateway files must include ${file}`)
  }

  for (const exampleRel of [
    'examples/minimal-data-repo/data-manifest.json',
    'examples/minimal-data-repo/翻译规范.txt',
    'examples/minimal-data-repo/术语本.json',
    'examples/minimal-data-repo/翻译记忆/已确认译法.jsonl',
    'examples/minimal-data-repo/翻译记忆/翻译记忆.jsonl',
    'examples/minimal-data-repo/汉化参考/已有汉化/.gitkeep',
    'examples/minimal-data-repo/汉化参考/原版汉化/.gitkeep',
  ]) {
    assert.equal(fs.existsSync(path.join(root, exampleRel)), true, exampleRel)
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
})

test('Chrome content scripts exist in manifest order and background has no arbitrary remote endpoint', () => {
  const scripts = manifest.content_scripts[0].js
  assert.deepEqual(scripts, ['src/config.js', 'src/page-adapter.js', 'src/panel.js', 'src/controller.js', 'content.js'])
  for (const script of scripts) assert.equal(fs.existsSync(path.join(root, 'chrome-extension', script)), true, script)
  assert.equal(scripts.includes('src/config.local.js'), false)
  const background = fs.readFileSync(path.join(root, 'chrome-extension', 'background.js'), 'utf8')
  assert.match(background, /config\.local\.js/)
  assert.match(background, /TAB_SESSION_PREFIX/)
  assert.match(background, /chrome\.tabs\.onRemoved/)
  assert.match(background, /X-PTA-Protocol/)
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
  assert.equal(installed.VERSION, shared.version)
  assert.equal(installed.PROTOCOL_VERSION, shared.protocolVersion)
})

test('paratranz-autofill-2.0 source, tests and public docs contain no legacy tokens or personal paths', () => {
  const textExts = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.yml', '.yaml', '.py'])
  const violations = []
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(root, full).split(path.sep).join('/')
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '验证截图' || entry.name === 'config.local.js' || rel === '验证记录.md') {
        continue
      }
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!textExts.has(path.extname(entry.name).toLowerCase())) continue
      const content = fs.readFileSync(full, 'utf8')
      const lower = content.toLowerCase()
      for (const bad of FORBIDDEN_PERSONAL_STRINGS) {
        if (lower.includes(bad.toLowerCase())) violations.push(`${rel}: contains personal path/repo string "${bad}"`)
      }
      const hexMatches = content.match(/\b[0-9a-f]{48}\b/gi) || []
      for (const candidate of new Set(hexMatches.map(m => m.toLowerCase()))) {
        const digest = crypto.createHash('sha256').update(candidate).digest('hex')
        if (LEGACY_TOKEN_SHA256.has(digest)) violations.push(`${rel}: contains legacy static token`)
      }
    }
  }
  walk(root)
  assert.deepEqual(violations, [])
})
