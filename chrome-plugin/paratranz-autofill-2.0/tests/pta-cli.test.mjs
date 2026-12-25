import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  buildPairingPayload,
  ensureLocalConfig,
  isValidToken,
  readLocalConfig,
  rotateTokens,
} from '../shared/local-config.mjs'
import { scanExportDirectory, upsertCordisPatch } from '../scripts/pta-cli.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cliPath = path.join(projectRoot, 'scripts', 'pta-cli.mjs')
const chromeLocalPath = path.join(projectRoot, 'chrome-extension', 'src', 'config.local.js')

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
}

function makeTempDataRepo(baseDir, dataVersion = '1.0.0') {
  const dir = path.join(baseDir, 'data-repo')
  fs.mkdirSync(path.join(dir, '翻译记忆'), { recursive: true })
  fs.mkdirSync(path.join(dir, '汉化参考', '已有汉化'), { recursive: true })
  fs.mkdirSync(path.join(dir, '汉化参考', '原版汉化'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'data-manifest.json'), JSON.stringify({
    schemaVersion: 1,
    dataVersion,
    updatedAt: '2026-12-25',
    minProgramVersion: '2.0.0',
    description: 'temp test data repo',
  }, null, 2), 'utf8')
  fs.writeFileSync(path.join(dir, '翻译规范.txt'), '测试规范\n', 'utf8')
  fs.writeFileSync(path.join(dir, '术语本.json'), '[]\n', 'utf8')
  fs.writeFileSync(path.join(dir, '翻译记忆', '已确认译法.jsonl'), '', 'utf8')
  fs.writeFileSync(path.join(dir, '翻译记忆', '翻译记忆.jsonl'), '', 'utf8')
  return dir
}

function makeTempProfile(baseDir) {
  const profileDir = path.join(baseDir, 'dsh-profile')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'package.json'), JSON.stringify({
    name: 'test-profile',
    private: true,
    dependencies: {},
  }, null, 2), 'utf8')
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '- id: existing-plugin\n  name: \'existing-pkg\'\n  config:\n    foo: "bar"\n', 'utf8')
  return profileDir
}

function backupExistingChromeLocal() {
  if (!fs.existsSync(chromeLocalPath)) return null
  return fs.readFileSync(chromeLocalPath, 'utf8')
}

function restoreChromeLocal(previous) {
  if (previous === null) {
    if (fs.existsSync(chromeLocalPath)) fs.unlinkSync(chromeLocalPath)
  } else {
    fs.writeFileSync(chromeLocalPath, previous, 'utf8')
  }
}

test('ensureLocalConfig creates 0o600 file with distinct 48-hex tokens and converges on re-read', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-local-cfg-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const cfgPath = path.join(temp, 'nested', 'local-config.json')

  const first = ensureLocalConfig({ filePath: cfgPath })
  assert.equal(first.created, true)
  assert.equal(isValidToken(first.config.vscodeBridge.token), true)
  assert.equal(isValidToken(first.config.dshGateway.token), true)
  assert.notEqual(first.config.vscodeBridge.token, first.config.dshGateway.token)
  if (process.platform !== 'win32') {
    const mode = fs.statSync(cfgPath).mode & 0o777
    assert.equal(mode, 0o600)
  }

  const second = ensureLocalConfig({ filePath: cfgPath })
  assert.equal(second.created, false)
  assert.equal(second.config.vscodeBridge.token, first.config.vscodeBridge.token)
  assert.equal(second.config.dshGateway.token, first.config.dshGateway.token)

  const rotated = rotateTokens({ filePath: cfgPath })
  assert.notEqual(rotated.config.vscodeBridge.token, first.config.vscodeBridge.token)
  assert.notEqual(rotated.config.dshGateway.token, first.config.dshGateway.token)

  const pairing = buildPairingPayload(rotated.config)
  assert.equal(pairing.vscodeBridge.token, rotated.config.vscodeBridge.token)
  assert.equal(pairing.dshGateway.token, rotated.config.dshGateway.token)
  assert.equal('dataRepoPath' in pairing, false)
})

test('upsertCordisPatch preserves existing entries and updates gateway config cleanly', () => {
  const initial = "- id: other-plugin\n  name: 'other'\n  config:\n    keep: true\n"
  const added = upsertCordisPatch(initial, 'paratranz-autofill-gateway', '@local/paratranz-autofill-gateway', {
    workspaceRoot: '/tmp/data-repo',
  })
  assert.match(added, /id: other-plugin/)
  assert.match(added, /keep: true/)
  assert.match(added, /id: paratranz-autofill-gateway/)
  assert.match(added, /workspaceRoot: "\/tmp\/data-repo"/)

  const updated = upsertCordisPatch(added, 'paratranz-autofill-gateway', '@local/paratranz-autofill-gateway', {
    hunyuanDir: '/tmp/hunyuan',
  })
  assert.match(updated, /workspaceRoot: "\/tmp\/data-repo"/)
  assert.match(updated, /hunyuanDir: "\/tmp\/hunyuan"/)
  assert.equal((updated.match(/id: paratranz-autofill-gateway/g) || []).length, 1)
})

test('pta-cli setup, pairing, and doctor --json work end-to-end in isolated temp paths', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-cli-setup-'))
  const prevLocal = backupExistingChromeLocal()
  t.after(() => {
    restoreChromeLocal(prevLocal)
    fs.rmSync(temp, { recursive: true, force: true })
  })

  const cfgPath = path.join(temp, 'local-config.json')
  const dataRepo = makeTempDataRepo(temp, '1.0.0')
  const profileDir = makeTempProfile(temp)
  const env = { PTA_LOCAL_CONFIG: cfgPath, PTA_DSH_PROFILE: profileDir }

  const setupRes = runCli(['setup', '--data-repo', dataRepo, '--dsh-profile', profileDir, '--skip-vsix'], env)
  assert.equal(setupRes.status, 0, setupRes.stderr + setupRes.stdout)
  assert.equal(fs.existsSync(cfgPath), true)
  assert.equal(fs.existsSync(chromeLocalPath), true)

  const linkPath = path.join(profileDir, 'node_modules', '@local', 'paratranz-autofill-gateway')
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true)

  const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'))
  assert.equal(pkg.dependencies['@local/paratranz-autofill-gateway'].startsWith('link:'), true)

  const patch = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /existing-plugin/)
  assert.match(patch, /paratranz-autofill-gateway/)

  const pairingRes = runCli(['pairing', '--json'], env)
  assert.equal(pairingRes.status, 0, pairingRes.stderr)
  const pairing = JSON.parse(pairingRes.stdout)
  assert.equal(isValidToken(pairing.vscodeBridge.token), true)
  assert.equal(isValidToken(pairing.dshGateway.token), true)

  const doctorRes = runCli(['doctor', '--json', '--dsh-profile', profileDir, '--skip-probes'], env)
  assert.equal(doctorRes.status, 0, doctorRes.stderr + doctorRes.stdout)
  const report = JSON.parse(doctorRes.stdout)
  assert.equal(report.sharedConfig.gitTokensEmpty, true)
  assert.equal(report.localConfig.exists, true)
  assert.equal(report.chromeLocalConfig.parityOk, true)
  assert.equal(report.dataRepo.versionOk, true)
  assert.equal(report.dshGatewayLink.linkState, 'linked')
  assert.deepEqual(report.errors, [])
})

test('link-gateway loudly flags a copied directory instead of overwriting it', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-cli-copied-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const cfgPath = path.join(temp, 'local-config.json')
  const profileDir = makeTempProfile(temp)
  const pkgPath = path.join(profileDir, 'package.json')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const pkgBefore = fs.readFileSync(pkgPath)
  const patchBefore = fs.readFileSync(patchPath)

  const copiedDir = path.join(profileDir, 'node_modules', '@local', 'paratranz-autofill-gateway')
  fs.mkdirSync(copiedDir, { recursive: true })
  fs.writeFileSync(path.join(copiedDir, 'index.js'), '// fake copied dir\n', 'utf8')
  const filesBefore = fs.readdirSync(profileDir).sort()

  const res = runCli(['link-gateway', '--dsh-profile', profileDir, '--repair'], { PTA_LOCAL_CONFIG: cfgPath })
  assert.notEqual(res.status, 0)
  assert.match(res.stdout + res.stderr, /普通复制目录/)
  assert.equal(fs.lstatSync(copiedDir).isSymbolicLink(), false)
  assert.equal(Buffer.compare(fs.readFileSync(pkgPath), pkgBefore), 0)
  assert.equal(Buffer.compare(fs.readFileSync(patchPath), patchBefore), 0)
  assert.deepEqual(fs.readdirSync(profileDir).sort(), filesBefore)
})

test('update records failed data repo git pull loudly in local-config.json', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-cli-update-'))
  const prevLocal = backupExistingChromeLocal()
  t.after(() => {
    restoreChromeLocal(prevLocal)
    fs.rmSync(temp, { recursive: true, force: true })
  })
  const cfgPath = path.join(temp, 'local-config.json')
  const fakeCodeRepo = path.join(temp, 'fake-code-repo')
  fs.mkdirSync(fakeCodeRepo, { recursive: true })
  const nonGitDataRepo = makeTempDataRepo(temp, '1.0.0')
  const profileDir = makeTempProfile(temp)
  const env = { PTA_LOCAL_CONFIG: cfgPath, PTA_DSH_PROFILE: profileDir }

  const res = runCli([
    'update',
    '--code-repo', fakeCodeRepo,
    '--data-repo', nonGitDataRepo,
    '--skip-build',
    '--skip-vsix',
    '--skip-probes',
  ], env)
  assert.notEqual(res.status, 0)
  const saved = readLocalConfig({ filePath: cfgPath })
  assert.equal(saved.dataSync.lastPullStatus, 'failed')
  assert.equal(typeof saved.dataSync.lastPullAt, 'string')
  assert.ok(saved.dataSync.lastPullError.length > 0)
})

test('export-public dry-run passes and temp export stays clean; scanner catches leaked token & personal path', t => {
  const dryRes = runCli(['export-public', '--dry-run'])
  assert.equal(dryRes.status, 0, dryRes.stderr + dryRes.stdout)
  assert.match(dryRes.stdout, /隐私\/密钥扫描通过/)

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-cli-export-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const outDir = path.join(temp, 'public-out')

  const expRes = runCli(['export-public', '--out', outDir, '--init-git'])
  assert.equal(expRes.status, 0, expRes.stderr + expRes.stdout)
  assert.equal(fs.existsSync(path.join(outDir, 'LICENSE')), true)
  assert.equal(fs.existsSync(path.join(outDir, '.git')), true)
  assert.equal(fs.existsSync(path.join(outDir, 'chrome-plugin', 'paratranz-autofill-2.0', '验证记录.md')), false)
  assert.equal(fs.existsSync(path.join(outDir, 'chrome-plugin', 'paratranz-autofill-2.0', 'chrome-extension', 'src', 'config.local.js')), false)

  // Negative test: inject a leaked personal path & fake GitHub token and verify scanner fails loudly
  const leakDir = path.join(temp, 'leak-check')
  fs.mkdirSync(leakDir, { recursive: true })
  fs.writeFileSync(path.join(leakDir, 'bad.md'), `path=${['C:', '\\Users\\', 'ASUS'].join('')} tok=ghp_${'A'.repeat(24)}\n`, 'utf8')
  const findings = scanExportDirectory(leakDir)
  assert.ok(findings.some(f => f.includes('敏感路径')))
  assert.ok(findings.some(f => f.includes('github_classic_token')))
})

test('pta-cli executes properly when invoked through a symlinked directory path', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-cli-symlink-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const linkDir = path.join(temp, 'repo-link')
  fs.symlinkSync(projectRoot, linkDir, process.platform === 'win32' ? 'junction' : 'dir')
  const symlinkCli = path.join(linkDir, 'scripts', 'pta-cli.mjs')
  const res = spawnSync(process.execPath, [symlinkCli, '--help'], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /ParaTranz-autofill-2\.0 CLI/)
})
