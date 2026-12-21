import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'
import { YoudaoError } from '../youdao.js'

test('the plugin registers the text tool and all three document batch tools', () => {
  const definitions = new Map()
  apply({
    tools: { register: definition => definitions.set(definition.name, definition) },
    credentials: { readRecord: async () => undefined },
  })

  assert.deepEqual([...definitions.keys()], [
    'youdao_draft',
    'youdao_file_upload',
    'youdao_file_status',
    'youdao_file_download',
  ])
  const upload = definitions.get('youdao_file_upload')
  assert.deepEqual(upload.parameters.required, ['outputDir'])
  assert.ok(upload.description.includes('domain=0'))
  assert.ok(upload.parameters.properties.resume)
  assert.ok(upload.parameters.properties.retryFailed)
  assert.ok(upload.description.includes('uncertain'))
  assert.equal(upload.host, undefined, 'file tools operate on the local filesystem only')
  assert.equal(definitions.get('youdao_draft').host, 'independent')
  assert.equal(definitions.get('youdao_file_status').parameters.properties.waitMs.maximum, 300000)
  assert.equal(definitions.get('youdao_file_status').parameters.properties.waitMs.default, undefined)
  assert.equal(typeof definitions.get('youdao_file_download').output.render, 'function')
  assert.ok(definitions.get('youdao_file_download').description.includes('SHA-256'))
})

test('tool boundaries reject malformed arguments before reading credentials or using the network', async () => {
  const definitions = new Map()
  let credentialReads = 0
  apply({
    tools: { register: definition => definitions.set(definition.name, definition) },
    credentials: {
      readRecord: async () => {
        credentialReads += 1
        return undefined
      },
    },
  })
  const exec = { signal: new AbortController().signal }
  const status = definitions.get('youdao_file_status')
  const upload = definitions.get('youdao_file_upload')
  const draft = definitions.get('youdao_draft')
  for (const [definition, args] of [
    [status, null],
    [status, {}],
    [status, { outputDir: 'C:\\tmp\\job', waitMs: -1 }],
    [status, { outputDir: 'C:\\tmp\\job', extra: true }],
    [upload, { outputDir: 'C:\\tmp\\job' }],
    [upload, { outputDir: 'C:\\tmp\\job', inputPaths: 'not-an-array', resume: false }],
    [upload, { outputDir: 'C:\\tmp\\job', inputPaths: [], retryFailed: true }],
    [draft, null],
    [draft, { text: 123 }],
  ]) {
    await assert.rejects(
      definition.execute(args, exec),
      error => error instanceof YoudaoError && error.code === 'INVALID_ARGS',
    )
  }
  assert.equal(credentialReads, 0)
})
