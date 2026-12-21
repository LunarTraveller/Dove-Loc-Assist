import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import {
  DEFAULT_STATUS_WAIT_MS,
  DOWNLOAD_ENDPOINT,
  FILE_DOMAIN,
  JOB_FILE_NAME,
  QUERY_ENDPOINT,
  UPLOAD_ENDPOINT,
  downloadDocument,
  downloadDocumentToFile,
  downloadFileResults,
  formatForFile,
  queryDocument,
  refreshFileJob,
  resumeFileUploads,
  uploadDocument,
  uploadFileBatch,
} from '../document.js'
import { YoudaoError, signV3 } from '../youdao.js'

const creds = { appKey: 'test-key', appSecret: 'test-secret' }

function jsonResponse(data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8')
  return {
    ok: true,
    status: 200,
    headers: {
      get: name => {
        const key = name.toLowerCase()
        if (key === 'content-type') return 'application/json; charset=utf-8'
        if (key === 'content-length') return String(body.length)
        return null
      },
    },
    json: async () => data,
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  }
}

function fileResponse(bytes, contentType = 'application/octet-stream') {
  return {
    ok: true,
    status: 200,
    headers: {
      get: name => {
        const key = name.toLowerCase()
        if (key === 'content-type') return contentType
        if (key === 'content-length') return String(bytes.length)
        return null
      },
    },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  }
}

function wordBytes(text) {
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text, 'utf8')])
}

function pdfBytes(text) {
  return Buffer.concat([Buffer.from('%PDF-1.4\n', 'latin1'), Buffer.from(text, 'utf8')])
}

function streamingFileResponse(source, contentType = 'application/octet-stream', declaredLength = null) {
  const body = Readable.toWeb(Readable.from(source))
  return {
    ok: true,
    status: 200,
    headers: {
      get: name => {
        const key = name.toLowerCase()
        if (key === 'content-type') return contentType
        if (key === 'content-length' && declaredLength !== null) return String(declaredLength)
        return null
      },
    },
    body,
  }
}

function fakeRouter(handler) {
  const calls = []
  const impl = async (url, init) => {
    const form = new URLSearchParams(init.body)
    calls.push({ url, form })
    return handler(url, form, calls.length)
  }
  return { calls, impl }
}

async function tempDir(t, prefix = 'youdao-file-test-') {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('document upload signs Base64(q), sets domain=0 (general) and uses the documented form', async t => {
  const directory = await tempDir(t)
  const filePath = path.join(directory, 'sample.docx')
  const bytes = Buffer.from('fake-docx-document-bytes')
  await writeFile(filePath, bytes)
  const fake = fakeRouter(() => jsonResponse({ errorCode: '0', flownumber: 'FLOW-UPLOAD-1' }))

  const result = await uploadDocument(filePath, { ...creds, fetchImpl: fake.impl, now: () => 1700000000000 })

  assert.equal(fake.calls.length, 1)
  const { url, form } = fake.calls[0]
  const q = bytes.toString('base64')
  assert.equal(url, UPLOAD_ENDPOINT)
  assert.equal(form.get('q'), q)
  assert.equal(form.get('fileName'), 'sample.docx')
  assert.equal(form.get('fileType'), 'docx')
  assert.equal(form.get('langFrom'), 'en')
  assert.equal(form.get('langTo'), 'zh-CHS')
  assert.equal(form.get('domain'), '0')
  assert.equal(FILE_DOMAIN, '0')
  assert.equal(form.get('docType'), 'json')
  assert.equal(form.get('signType'), 'v3')
  assert.equal(form.get('appKey'), creds.appKey)
  assert.equal(form.get('curtime'), '1700000000')
  assert.equal(form.get('sign'), signV3(creds.appKey, creds.appSecret, q, form.get('salt'), '1700000000'))
  assert.equal(form.has('llmOptions'), false)
  assert.equal(form.has('imageTrans'), false)
  assert.deepEqual(result, {
    flownumber: 'FLOW-UPLOAD-1',
    fileType: 'docx',
    downloadFileType: 'word',
    sizeBytes: bytes.length,
    encodedChars: q.length,
  })
})

test('document format mapping rejects YAML and maps supported formats to download types', () => {
  assert.equal(formatForFile('a.docx').downloadFileType, 'word')
  assert.equal(formatForFile('a.jpeg').fileType, 'jpg')
  assert.equal(formatForFile('a.PNG').downloadExtension, '.pdf')
  assert.equal(formatForFile('a.pptx').downloadFileType, 'ppt')
  assert.equal(formatForFile('a.xlsx').downloadFileType, 'xlsx')
  assert.throws(
    () => formatForFile('adastra_l_english.yml'),
    error => error instanceof YoudaoError && error.code === 'UNSUPPORTED_FILE_TYPE' && /YML/.test(error.message),
  )
})

test('query and download sign flownumber and parse progress or a file stream', async t => {
  const directory = await tempDir(t)
  const translated = wordBytes('translated-docx')
  const fake = fakeRouter((url) => {
    if (url === QUERY_ENDPOINT) {
      return jsonResponse({ errorCode: '0', status: '4', statusString: '翻译完成', pageCount: '2' })
    }
    if (url === DOWNLOAD_ENDPOINT) {
      return fileResponse(translated, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    }
    throw new Error('unexpected URL ' + url)
  })

  const progress = await queryDocument('FLOW-QUERY-1', { ...creds, fetchImpl: fake.impl, now: () => 1700000000000 })
  assert.deepEqual(progress, { status: 4, statusString: '翻译完成', pageCount: 2 })
  const queryCall = fake.calls[0]
  assert.equal(queryCall.url, QUERY_ENDPOINT)
  assert.equal(queryCall.form.get('flownumber'), 'FLOW-QUERY-1')
  assert.equal(queryCall.form.has('domain'), false)
  assert.equal(
    queryCall.form.get('sign'),
    signV3(creds.appKey, creds.appSecret, 'FLOW-QUERY-1', queryCall.form.get('salt'), '1700000000'),
  )

  const downloaded = await downloadDocument('FLOW-QUERY-1', 'word', {
    ...creds,
    fetchImpl: fake.impl,
    now: () => 1700000000000,
  })
  assert.deepEqual(downloaded.bytes, translated)
  assert.equal(downloaded.contentType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  const downloadCall = fake.calls[1]
  assert.equal(downloadCall.url, DOWNLOAD_ENDPOINT)
  assert.equal(downloadCall.form.get('flownumber'), 'FLOW-QUERY-1')
  assert.equal(downloadCall.form.get('downloadFileType'), 'word')
  assert.equal(downloadCall.form.has('domain'), false)
  assert.equal(
    downloadCall.form.get('sign'),
    signV3(creds.appKey, creds.appSecret, 'FLOW-QUERY-1', downloadCall.form.get('salt'), '1700000000'),
  )
})

test('document API JSON failures, including download failure, become readable Youdao errors', async t => {
  const directory = await tempDir(t)
  const filePath = path.join(directory, 'bad.docx')
  await writeFile(filePath, 'content')

  const uploadFailure = fakeRouter(() => jsonResponse({ errorCode: '18015', flownumber: '' }))
  await assert.rejects(
    uploadDocument(filePath, { ...creds, fetchImpl: uploadFailure.impl }),
    error => error instanceof YoudaoError && error.code === 'ERR_18015' && /不支持的文档类型/.test(error.message),
  )

  const downloadFailure = fakeRouter(() => jsonResponse(
    { errorCode: '18010' },
    'application/json; charset=utf-8',
  ))
  await assert.rejects(
    downloadDocument('FLOW-NOT-READY', 'pdf', { ...creds, fetchImpl: downloadFailure.impl }),
    error => error instanceof YoudaoError && error.code === 'ERR_18010' && /尚未翻译完成/.test(error.message),
  )
})

test('batch upload, polling and download persist a resumable manifest and skip finished files', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'source')
  const output = path.join(root, 'output')
  await mkdir(source)
  await writeFile(path.join(source, 'a.docx'), 'alpha-source')
  await writeFile(path.join(source, 'b.pdf'), 'beta-source')
  await writeFile(path.join(source, 'notes.yml'), 'l_english:\n key:0 "not accepted"')

  let clock = 1700000000000
  const queryCounts = new Map()
  const fake = fakeRouter((url, form) => {
    if (url === UPLOAD_ENDPOINT) {
      const fileName = form.get('fileName')
      return jsonResponse({
        errorCode: '0',
        flownumber: fileName === 'a.docx' ? 'FLOW-A' : 'FLOW-B',
      })
    }
    if (url === QUERY_ENDPOINT) {
      const flow = form.get('flownumber')
      const count = (queryCounts.get(flow) ?? 0) + 1
      queryCounts.set(flow, count)
      if (flow === 'FLOW-A' && count === 1) {
        return jsonResponse({ errorCode: '0', status: 3, statusString: '翻译中' })
      }
      return jsonResponse({ errorCode: '0', status: 4, statusString: '已完成', pageCount: 1 })
    }
    if (url === DOWNLOAD_ENDPOINT) {
      return form.get('flownumber') === 'FLOW-A'
        ? fileResponse(wordBytes('译文-A'), 'application/octet-stream')
        : fileResponse(pdfBytes('译文-B'), 'application/pdf')
    }
    throw new Error('unexpected URL ' + url)
  })

  const uploaded = await uploadFileBatch({
    inputPaths: [source],
    outputDir: output,
    ...creds,
    fetchImpl: fake.impl,
    now: () => clock,
  })
  assert.deepEqual(uploaded.counts, {
    total: 2,
    uploaded: 2,
    uploadFailed: 0,
    uncertain: 0,
    notUploaded: 0,
    completed: 0,
    translationFailed: 0,
    pending: 2,
    downloaded: 0,
    downloadFailed: 0,
  })
  assert.deepEqual(uploaded.items.map(item => item.fileName), ['a.docx', 'b.pdf'])
  assert.equal(fake.calls.filter(call => call.url === UPLOAD_ENDPOINT).length, 2)
  assert.ok(fake.calls.filter(call => call.url === UPLOAD_ENDPOINT).every(call => call.form.get('domain') === '0'))

  const manifestPath = path.join(output, JOB_FILE_NAME)
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.equal(manifest.version, 2)
  assert.equal(manifest.domain, '0')
  assert.deepEqual(manifest.skipped, [path.join(source, 'notes.yml')])
  assert.deepEqual(manifest.items.map(item => item.resultName), ['a.zh-CHS.docx', 'b.zh-CHS.pdf'])
  assert.deepEqual(manifest.items.map(item => item.flownumber), ['FLOW-A', 'FLOW-B'])

  const slept = []
  const polled = await refreshFileJob({
    outputDir: output,
    waitMs: 5000,
    pollIntervalMs: 1000,
    now: () => clock,
    sleep: async milliseconds => {
      slept.push(milliseconds)
      clock += milliseconds
    },
    ...creds,
    fetchImpl: fake.impl,
  })
  assert.deepEqual(slept, [1000])
  assert.equal(queryCounts.get('FLOW-A'), 2)
  assert.equal(queryCounts.get('FLOW-B'), 1)
  assert.equal(polled.counts.completed, 2)
  assert.equal(polled.counts.pending, 0)
  assert.equal(polled.items[0].statusString, '已完成')

  const downloaded = await downloadFileResults({ outputDir: output, ...creds, fetchImpl: fake.impl, now: () => clock })
  assert.equal(downloaded.counts.downloaded, 2)
  assert.equal(downloaded.counts.downloadFailed, 0)
  assert.ok((await readFile(path.join(output, 'a.zh-CHS.docx'))).toString('utf8').includes('译文-A'))
  assert.ok((await readFile(path.join(output, 'b.zh-CHS.pdf'))).toString('utf8').includes('译文-B'))
  assert.equal(fake.calls.filter(call => call.url === DOWNLOAD_ENDPOINT).length, 2)

  const saved = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.ok(saved.items.every(item =>
    item.resultPath && item.resultBytes > 0 && item.downloadedAt && /^[a-f0-9]{64}$/.test(item.resultSha256)))

  const callsBeforeRepeat = fake.calls.length
  const repeated = await downloadFileResults({ outputDir: output, ...creds, fetchImpl: fake.impl, now: () => clock })
  assert.equal(repeated.counts.downloaded, 2)
  assert.equal(fake.calls.length, callsBeforeRepeat)
})

test('a per-file upload failure is recorded while the rest of the batch continues', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'source')
  const output = path.join(root, 'output')
  await mkdir(source)
  await writeFile(path.join(source, 'bad.docx'), 'bad')
  await writeFile(path.join(source, 'good.pdf'), 'good')
  const fake = fakeRouter((_url, form) => {
    if (form.get('fileName') === 'bad.docx') return jsonResponse({ errorCode: '18011', flownumber: '' })
    return jsonResponse({ errorCode: '0', flownumber: 'FLOW-GOOD' })
  })

  const result = await uploadFileBatch({
    inputPaths: [source],
    outputDir: output,
    ...creds,
    fetchImpl: fake.impl,
    now: () => 1700000000000,
  })
  assert.equal(fake.calls.length, 2)
  assert.equal(result.counts.uploaded, 1)
  assert.equal(result.counts.uploadFailed, 1)
  assert.equal(result.counts.notUploaded, 0)
  assert.match(result.items[0].error, /文档转换失败/)
  assert.equal(result.items[1].flownumber, 'FLOW-GOOD')
  const manifest = JSON.parse(await readFile(path.join(output, JOB_FILE_NAME), 'utf8'))
  assert.equal(manifest.items[0].uploadState, 'failed')
  assert.equal(manifest.items[0].uploadError.code, 'ERR_18011')

  const retry = fakeRouter((_url, form) => {
    assert.equal(form.get('fileName'), 'bad.docx')
    return jsonResponse({ errorCode: '0', flownumber: 'FLOW-BAD-RETRY' })
  })
  const resumed = await resumeFileUploads({
    outputDir: output,
    retryFailed: true,
    ...creds,
    fetchImpl: retry.impl,
    now: () => 1700000001000,
  })
  assert.equal(retry.calls.length, 1)
  assert.equal(resumed.counts.uploaded, 2)
  assert.equal(resumed.counts.uploadFailed, 0)
  assert.equal(resumed.items[0].flownumber, 'FLOW-BAD-RETRY')
})

test('a fresh job avoids overwriting an existing file in the task directory', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'source.docx')
  const output = path.join(root, 'output')
  await mkdir(output)
  await writeFile(source, 'new source')
  await writeFile(path.join(output, 'source.zh-CHS.docx'), 'existing local file')
  const fake = fakeRouter((url) => {
    if (url === UPLOAD_ENDPOINT) return jsonResponse({ errorCode: '0', flownumber: 'FLOW-COLLISION' })
    if (url === QUERY_ENDPOINT) return jsonResponse({ errorCode: '0', status: 4, statusString: '已完成', pageCount: 1 })
    if (url === DOWNLOAD_ENDPOINT) return fileResponse(wordBytes('new translation'), 'application/octet-stream')
    throw new Error('unexpected URL ' + url)
  })

  const uploaded = await uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl: fake.impl })
  assert.equal(uploaded.items[0].resultName, 'source.zh-CHS-2.docx')
  await refreshFileJob({ outputDir: output, waitMs: 0, ...creds, fetchImpl: fake.impl })
  const downloaded = await downloadFileResults({ outputDir: output, ...creds, fetchImpl: fake.impl })
  assert.equal(downloaded.counts.downloaded, 1)
  assert.equal(await readFile(path.join(output, 'source.zh-CHS.docx'), 'utf8'), 'existing local file')
  assert.ok((await readFile(path.join(output, 'source.zh-CHS-2.docx'))).toString('utf8').includes('new translation'))
})

test('invalid batch input and an existing job are rejected before any network request', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'source')
  const output = path.join(root, 'output')
  await mkdir(source)
  await writeFile(path.join(source, 'only.yml'), 'l_english: {}')
  const empty = path.join(root, 'empty.docx')
  await writeFile(empty, '')
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return jsonResponse({ errorCode: '0', flownumber: 'SHOULD-NOT-HAPPEN' })
  }

  await assert.rejects(
    uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl }),
    error => error instanceof YoudaoError && error.code === 'NO_SUPPORTED_FILES',
  )
  await assert.rejects(
    uploadFileBatch({ inputPaths: [path.join(source, 'only.yml')], outputDir: output, ...creds, fetchImpl }),
    error => error instanceof YoudaoError && error.code === 'UNSUPPORTED_FILE_TYPE',
  )
  await assert.rejects(
    uploadFileBatch({ inputPaths: [empty], outputDir: output, ...creds, fetchImpl }),
    error => error instanceof YoudaoError && error.code === 'EMPTY_FILE',
  )
  assert.equal(calls, 0)

  const valid = path.join(root, 'valid.docx')
  await writeFile(valid, 'valid')
  const first = fakeRouter(() => jsonResponse({ errorCode: '0', flownumber: 'FLOW-ONCE' }))
  await uploadFileBatch({ inputPaths: [valid], outputDir: output, ...creds, fetchImpl: first.impl })
  assert.equal(first.calls.length, 1)
  await assert.rejects(
    uploadFileBatch({ inputPaths: [valid], outputDir: output, ...creds, fetchImpl }),
    error => error instanceof YoudaoError && error.code === 'JOB_EXISTS',
  )
  assert.equal(calls, 0)
})

test('a pre-aborted upload creates no task, and uncertain upload outcomes are never auto-retried', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'source')
  const output = path.join(root, 'output')
  await mkdir(source)
  await writeFile(path.join(source, 'a.docx'), 'a')
  await writeFile(path.join(source, 'b.docx'), 'b')
  await writeFile(path.join(source, 'c.pdf'), 'c')
  let calls = 0
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    uploadFileBatch({
      inputPaths: [source],
      outputDir: output,
      ...creds,
      signal: aborted.signal,
      fetchImpl: async () => {
        calls += 1
        return jsonResponse({ errorCode: '0', flownumber: 'SHOULD-NOT-HAPPEN' })
      },
    }),
    error => error instanceof YoudaoError && error.code === 'ABORTED',
  )
  assert.equal(calls, 0)
  await assert.rejects(access(output))

  const first = fakeRouter((_url, form) => {
    if (form.get('fileName') === 'b.docx') throw new Error('socket hang up')
    return jsonResponse({ errorCode: '0', flownumber: 'FLOW-A' })
  })
  const stopped = await uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl: first.impl })
  assert.equal(first.calls.length, 2)
  assert.deepEqual(stopped.items.map(item => item.uploadState), ['uploaded', 'uncertain', 'queued'])
  assert.equal(stopped.counts.uploaded, 1)
  assert.equal(stopped.counts.uncertain, 1)
  assert.equal(stopped.counts.notUploaded, 1)
  assert.equal(stopped.counts.uploadFailed, 0)
  assert.deepEqual((await readdir(output)).filter(name => name.endsWith('.lock')), [])

  const resume = fakeRouter((_url, form) => {
    assert.equal(form.get('fileName'), 'c.pdf')
    return jsonResponse({ errorCode: '0', flownumber: 'FLOW-C' })
  })
  const resumed = await resumeFileUploads({
    outputDir: output,
    retryFailed: true,
    ...creds,
    fetchImpl: resume.impl,
  })
  assert.equal(resume.calls.length, 1)
  assert.deepEqual(resumed.items.map(item => item.flownumber), ['FLOW-A', '', 'FLOW-C'])
  assert.equal(resumed.counts.uncertain, 1)
  assert.equal(resumed.counts.notUploaded, 0)

  let extraCalls = 0
  const again = await resumeFileUploads({
    outputDir: output,
    retryFailed: true,
    ...creds,
    fetchImpl: async () => {
      extraCalls += 1
      return jsonResponse({ errorCode: '0', flownumber: 'SHOULD-NOT-HAPPEN' })
    },
  })
  assert.equal(extraCalls, 0)
  assert.equal(again.items[1].uploadState, 'uncertain')
})

test('timeouts and caller cancellation while reading a response body stay TIMEOUT/ABORTED', async t => {
  const root = await tempDir(t)
  const filePath = path.join(root, 'sample.docx')
  await writeFile(filePath, 'content')

  const pendingBody = (init, property, contentType) => ({
    ok: true,
    status: 200,
    headers: { get: name => name.toLowerCase() === 'content-type' ? contentType : null },
    [property]: () => new Promise((resolve, reject) => {
      const fail = () => reject(Object.assign(new Error('aborted while reading'), { name: 'AbortError' }))
      if (init.signal.aborted) fail()
      else init.signal.addEventListener('abort', fail, { once: true })
    }),
  })
  const hangingUpload = async (_url, init) => pendingBody(init, 'json', 'application/json')
  await assert.rejects(
    uploadDocument(filePath, { ...creds, fetchImpl: hangingUpload, timeoutMs: 20 }),
    error => error instanceof YoudaoError && error.code === 'TIMEOUT' && !/无法解析/.test(error.message),
  )

  const hangingDownload = async (_url, init) => pendingBody(init, 'arrayBuffer', 'application/octet-stream')
  await assert.rejects(
    downloadDocument('FLOW-SLOW', 'word', { ...creds, fetchImpl: hangingDownload, timeoutMs: 20 }),
    error => error instanceof YoudaoError && error.code === 'TIMEOUT',
  )

  const controller = new AbortController()
  const pending = uploadDocument(filePath, {
    ...creds,
    fetchImpl: hangingUpload,
    timeoutMs: 5000,
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(pending, error => error instanceof YoudaoError && error.code === 'ABORTED')
})

test('a file appearing after manifest creation is never adopted or overwritten', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'a.docx')
  const output = path.join(root, 'output')
  await writeFile(source, 'source')
  const fake = fakeRouter((url) => {
    if (url === UPLOAD_ENDPOINT) return jsonResponse({ errorCode: '0', flownumber: 'FLOW-LATE' })
    if (url === QUERY_ENDPOINT) return jsonResponse({ errorCode: '0', status: 4, statusString: '已完成', pageCount: 1 })
    if (url === DOWNLOAD_ENDPOINT) return fileResponse(wordBytes('server translation'), 'application/octet-stream')
    throw new Error('unexpected URL ' + url)
  })
  await uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl: fake.impl })
  await refreshFileJob({ outputDir: output, waitMs: 0, ...creds, fetchImpl: fake.impl })
  await writeFile(path.join(output, 'a.zh-CHS.docx'), 'unrelated local data')

  const result = await downloadFileResults({ outputDir: output, ...creds, fetchImpl: fake.impl })
  assert.equal(result.counts.downloaded, 1)
  assert.equal(result.counts.downloadFailed, 0)
  assert.equal(result.items[0].resultName, 'a.zh-CHS-2.docx')
  assert.equal(await readFile(path.join(output, 'a.zh-CHS.docx'), 'utf8'), 'unrelated local data')
  assert.ok((await readFile(path.join(output, 'a.zh-CHS-2.docx'))).toString('utf8').includes('server translation'))
  const manifest = JSON.parse(await readFile(path.join(output, JOB_FILE_NAME), 'utf8'))
  assert.equal(manifest.items[0].resultPath, path.join(output, 'a.zh-CHS-2.docx'))
  assert.equal(manifest.items[0].resultBytes, wordBytes('server translation').length)
  assert.equal(fake.calls.filter(call => call.url === DOWNLOAD_ENDPOINT).length, 1)
})

test('download rejects JSON/HTML/text masquerading as a translated document', async t => {
  const jsonError = fakeRouter(() => fileResponse(Buffer.from('{"errorCode":"18010"}'), 'text/plain'))
  await assert.rejects(
    downloadDocument('FLOW-MIME', 'pdf', { ...creds, fetchImpl: jsonError.impl }),
    error => error instanceof YoudaoError && error.code === 'ERR_18010',
  )
  const html = fakeRouter(() => fileResponse(Buffer.from('<!doctype html><title>gateway</title>'), 'text/html'))
  await assert.rejects(
    downloadDocument('FLOW-MIME', 'pdf', { ...creds, fetchImpl: html.impl }),
    error => error instanceof YoudaoError && error.code === 'BAD_RESPONSE' && /文本或 HTML/.test(error.message),
  )
  const wrongMagic = fakeRouter(() => fileResponse(Buffer.from('not really a document'), 'application/octet-stream'))
  await assert.rejects(
    downloadDocument('FLOW-MIME', 'pdf', { ...creds, fetchImpl: wrongMagic.impl }),
    error => error instanceof YoudaoError && error.code === 'BAD_RESPONSE' && /不是预期的 pdf/.test(error.message),
  )
})

test('the status wait budget includes time spent querying multiple documents', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'source')
  const output = path.join(root, 'output')
  await mkdir(source)
  await writeFile(path.join(source, 'a.docx'), 'a')
  await writeFile(path.join(source, 'b.docx'), 'b')
  let clock = 1700000000000
  const uploadFake = fakeRouter((_url, form) =>
    jsonResponse({ errorCode: '0', flownumber: form.get('fileName') === 'a.docx' ? 'FLOW-1' : 'FLOW-2' }))
  await uploadFileBatch({
    inputPaths: [source],
    outputDir: output,
    ...creds,
    fetchImpl: uploadFake.impl,
    now: () => clock,
  })
  let queryCalls = 0
  const slowQuery = async () => {
    queryCalls += 1
    clock += 60000
    return jsonResponse({ errorCode: '0', status: 3, statusString: '翻译中' })
  }
  const result = await refreshFileJob({
    outputDir: output,
    waitMs: 50000,
    pollIntervalMs: 1000,
    now: () => clock,
    sleep: async () => {
      throw new Error('the consumed budget must not sleep again')
    },
    ...creds,
    fetchImpl: slowQuery,
  })
  assert.equal(queryCalls, 1)
  assert.equal(result.counts.pending, 2)
  assert.equal(result.items[0].status, 3)
  assert.equal(result.items[1].status, 0)
})

test('a task directory rejects overlapping calls instead of losing manifest updates', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'a.docx')
  const output = path.join(root, 'output')
  await writeFile(source, 'source')
  const uploadFake = fakeRouter(() => jsonResponse({ errorCode: '0', flownumber: 'FLOW-LOCK' }))
  await uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl: uploadFake.impl })

  let releaseQuery
  let enteredResolve
  const entered = new Promise(resolve => {
    enteredResolve = resolve
  })
  const slowFetch = async () => {
    enteredResolve()
    await new Promise(resolve => {
      releaseQuery = resolve
    })
    return jsonResponse({ errorCode: '0', status: 4, statusString: '已完成', pageCount: 1 })
  }
  const first = refreshFileJob({ outputDir: output, waitMs: 0, ...creds, fetchImpl: slowFetch })
  await entered
  await assert.rejects(
    refreshFileJob({ outputDir: output, waitMs: 0, ...creds, fetchImpl: slowFetch }),
    error => error instanceof YoudaoError && error.code === 'JOB_BUSY',
  )
  releaseQuery()
  const completed = await first
  assert.equal(completed.counts.completed, 1)
  assert.deepEqual((await readdir(output)).filter(name => name.endsWith('.lock')), [])
})

test('document downloads stream chunks into a hashed temporary file and clean up interrupted transfers', async t => {
  const root = await tempDir(t)
  const tempPath = path.join(root, '.download-stream.part')
  const complete = Buffer.concat([wordBytes('streamed-part-'), Buffer.from('and-final-part')])
  const chunks = [complete.subarray(0, 4), complete.subarray(4, 20), complete.subarray(20)]
  const fake = async () => streamingFileResponse(chunks, 'application/octet-stream', 4)
  const result = await downloadDocumentToFile('FLOW-STREAM', 'word', tempPath, { ...creds, fetchImpl: fake })
  assert.equal(result.sizeBytes, complete.length)
  assert.equal(result.sha256, createHash('sha256').update(complete).digest('hex'))
  assert.equal(result.fileExtension, '.docx')
  assert.deepEqual(await readFile(tempPath), complete)

  const interruptedPath = path.join(root, '.download-interrupted.part')
  const broken = async function* () {
    yield wordBytes('partial-data')
    throw new Error('connection reset while streaming')
  }
  await assert.rejects(
    downloadDocumentToFile('FLOW-BROKEN', 'word', interruptedPath, {
      ...creds,
      fetchImpl: async () => streamingFileResponse(broken(), 'application/octet-stream'),
    }),
    error => error instanceof YoudaoError && error.code === 'DOWNLOAD_IO' && /connection reset/.test(error.message),
  )
  await assert.rejects(access(interruptedPath))
})

test('the download byte limit is enforced while streaming even when Content-Length is absent or false', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'a.docx')
  const output = path.join(root, 'output')
  await writeFile(source, 'source')
  const uploadAndQuery = fakeRouter((url) => {
    if (url === UPLOAD_ENDPOINT) return jsonResponse({ errorCode: '0', flownumber: 'FLOW-LIMIT' })
    if (url === QUERY_ENDPOINT) return jsonResponse({ errorCode: '0', status: 4, statusString: '已完成', pageCount: 1 })
    throw new Error('unexpected URL ' + url)
  })
  await uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl: uploadAndQuery.impl })
  await refreshFileJob({ outputDir: output, waitMs: 0, ...creds, fetchImpl: uploadAndQuery.impl })

  const tooLarge = wordBytes('X'.repeat(200))
  const limited = await downloadFileResults({
    outputDir: output,
    maxDownloadBytes: 32,
    ...creds,
    fetchImpl: async () => streamingFileResponse([tooLarge.subarray(0, 20), tooLarge.subarray(20)], 'application/octet-stream', 4),
  })
  assert.equal(limited.counts.downloaded, 0)
  assert.equal(limited.counts.downloadFailed, 1)
  assert.match(limited.items[0].error, /超过插件设置的下载上限/)
  const names = await readdir(output)
  assert.equal(names.includes('a.zh-CHS.docx'), false)
  assert.deepEqual(names.filter(name => name.startsWith('.download-')), [])
  const manifest = JSON.parse(await readFile(path.join(output, JOB_FILE_NAME), 'utf8'))
  assert.equal(manifest.items[0].downloadError.code, 'DOWNLOAD_TOO_LARGE')
  assert.equal(manifest.items[0].resultPath, '')

  const retry = await downloadFileResults({
    outputDir: output,
    ...creds,
    fetchImpl: async () => streamingFileResponse([wordBytes('properly saved')], 'application/octet-stream'),
  })
  assert.equal(retry.counts.downloaded, 1)
  assert.equal(retry.counts.downloadFailed, 0)
  assert.ok((await readFile(path.join(output, 'a.zh-CHS.docx'))).toString('utf8').includes('properly saved'))
})

test('a live owner lock is not stolen by age, and only the matching token can be released', async t => {
  const root = await tempDir(t)
  const source = path.join(root, 'a.docx')
  const output = path.join(root, 'output')
  await writeFile(source, 'source')
  const uploadFake = fakeRouter((url) => {
    if (url === UPLOAD_ENDPOINT) return jsonResponse({ errorCode: '0', flownumber: 'FLOW-LOCK-OWNER' })
    if (url === QUERY_ENDPOINT) return jsonResponse({ errorCode: '0', status: 4, statusString: '已完成', pageCount: 1 })
    throw new Error('unexpected URL ' + url)
  })
  await uploadFileBatch({ inputPaths: [source], outputDir: output, ...creds, fetchImpl: uploadFake.impl })
  await refreshFileJob({ outputDir: output, waitMs: 0, ...creds, fetchImpl: uploadFake.impl })
  const lockPath = path.join(output, '.youdao-file-job.lock')
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, token: 'another-live-owner', createdAt: '2000-01-01T00:00:00.000Z' }))
  await utimes(lockPath, new Date('2000-01-01T00:00:00.000Z'), new Date('2000-01-01T00:00:00.000Z'))
  await assert.rejects(
    downloadFileResults({ outputDir: output, ...creds, fetchImpl: uploadFake.impl }),
    error => error instanceof YoudaoError && error.code === 'JOB_BUSY',
  )
  await rm(lockPath)

  let releaseDownload
  let enteredResolve
  const entered = new Promise(resolve => {
    enteredResolve = resolve
  })
  const downloadFake = async () => {
    enteredResolve()
    await new Promise(resolve => {
      releaseDownload = resolve
    })
    return fileResponse(wordBytes('owned result'), 'application/octet-stream')
  }
  const first = downloadFileResults({ outputDir: output, ...creds, fetchImpl: downloadFake })
  await entered
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, token: 'replacement-owner' }))
  releaseDownload()
  const completed = await first
  assert.equal(completed.counts.downloaded, 1)
  const remainingLock = JSON.parse(await readFile(lockPath, 'utf8'))
  assert.equal(remainingLock.token, 'replacement-owner', 'the older owner must not delete a replacement lock')
})

test('the default status wait is a bounded positive duration', () => {
  assert.equal(DEFAULT_STATUS_WAIT_MS, 60000)
  assert.ok(DEFAULT_STATUS_WAIT_MS < 300000)
})
