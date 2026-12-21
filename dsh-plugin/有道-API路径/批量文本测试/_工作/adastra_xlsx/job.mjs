#!/usr/bin/env node
// 通过已安装插件导出的文档翻译函数操作真实有道任务。只从本机 DSH 凭据记录读取凭据，绝不打印值。

import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  downloadFileResults,
  refreshFileJob,
  resumeFileUploads,
  uploadFileBatch,
} from '../../../document.js'

const CREDENTIALS = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), '.credentials.yaml')

async function loadCredentials() {
  const lines = (await readFile(CREDENTIALS, 'utf8')).split(/\r?\n/)
  const start = lines.findIndex(line => /^  youdao-draft\/default:\s*$/.test(line))
  if (start < 0) throw new Error('credentials record youdao-draft/default not found')
  const values = {}
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]
    if (/^  \S/.test(line)) break
    const match = /^      (appKey|appSecret):\s*(.*?)\s*$/.exec(line)
    if (!match) continue
    let value = match[2]
    if (value.startsWith('"')) value = JSON.parse(value)
    else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replace(/''/g, "'")
    values[match[1]] = value
  }
  if (!values.appKey || !values.appSecret) throw new Error('incomplete Youdao credentials')
  return { appKey: values.appKey, appSecret: values.appSecret }
}

const [command, outputDir, ...rest] = process.argv.slice(2)
if (!command || !outputDir) {
  console.error('usage: job.mjs upload|status|download|resume OUTPUT_DIR [inputs...|waitMs]')
  process.exit(2)
}
const creds = await loadCredentials()
const signal = new AbortController().signal

function printSummary(summary, detail = true) {
  console.log(JSON.stringify({ command, outputDir: summary.outputDir, counts: summary.counts }, null, 2))
  if (detail) {
    for (const item of summary.items) {
      const bits = [
        `#${item.index}`,
        item.fileName,
        item.uploadState,
        `flow=${item.flownumber || '-'}`,
        `status=${item.status}`,
      ]
      if (item.resultPath) bits.push(`result=${item.resultPath}`)
      if (item.error) bits.push(`error=${item.error}`)
      console.log(bits.join(' | '))
    }
  }
}

try {
  let summary
  if (command === 'upload') {
    summary = await uploadFileBatch({
      inputPaths: rest.map(item => path.resolve(item)),
      outputDir: path.resolve(outputDir),
      ...creds,
      signal,
    })
  } else if (command === 'resume') {
    summary = await resumeFileUploads({ outputDir: path.resolve(outputDir), ...creds, signal })
  } else if (command === 'status') {
    summary = await refreshFileJob({
      outputDir: path.resolve(outputDir),
      waitMs: Number(rest[0] ?? 60000),
      ...creds,
      signal,
    })
  } else if (command === 'download') {
    summary = await downloadFileResults({ outputDir: path.resolve(outputDir), ...creds, signal })
  } else {
    throw new Error('unknown command: ' + command)
  }
  printSummary(summary, summary.items.length <= 30)
} catch (error) {
  console.error(`${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`)
  process.exit(1)
}
