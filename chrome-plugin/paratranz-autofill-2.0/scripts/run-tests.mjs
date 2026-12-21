import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const files = []
for (const directory of ['chrome-extension/test', 'vscode-bridge/test', 'dsh-gateway/test', 'tests']) {
  const absolute = path.join(root, directory)
  if (!fs.existsSync(absolute)) continue
  for (const name of fs.readdirSync(absolute).sort()) {
    if (/\.test\.(?:mjs|js)$/.test(name)) files.push(path.join(absolute, name))
  }
}
const result = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
