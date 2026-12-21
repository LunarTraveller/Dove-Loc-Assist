import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
  callYoudao,
  draftTranslate,
  inputForSign,
  makeProtection,
  signV3,
  tryRestore,
  YoudaoError,
} from '../youdao.js'

const creds = { appKey: 'test-key', appSecret: 'test-secret' }

function fakeFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    const form = new URLSearchParams(init.body)
    calls.push({ url, init, form })
    const data = await handler(form, calls.length)
    return { ok: true, status: 200, json: async () => data }
  }
  return { impl, calls }
}

test('sign input follows the documented truncation rule', () => {
  assert.equal(inputForSign('short text'), 'short text')
  const q = '0123456789abcdefghij12345'
  assert.equal(inputForSign(q), '0123456789' + q.length + 'fghij12345')
  assert.equal(signV3('key', 'secret', q, 'salt', '123'), createHash('sha256').update('key' + inputForSign(q) + 'salt' + '123' + 'secret').digest('hex'))
})

test('protection round-trips all documented markup', () => {
  const source = '§G+1§! $job_academic$ Job per $VALUE$ Pops [Root.GetRulerName] £energy£ £society\\nNext'
  const plan = makeProtection(source)
  assert.equal(plan.literals.length, 8)
  assert.ok(!plan.masked.includes('§G'))
  assert.ok(!plan.masked.includes('$job_academic$'))
  assert.ok(!plan.masked.includes('[Root.GetRulerName]'))
  assert.ok(!plan.masked.includes('£energy£'))
  assert.deepEqual(tryRestore(plan.masked, plan), { ok: true, text: source, reordered: false })
  assert.equal(tryRestore('placeholder lost', plan).ok, false)
})

test('a successful primary call sends the signed v3 form and restores protected spans', async () => {
  const text = 'Discovering §YHyperspace Drive§! completes [Root.GetName].'
  const fake = fakeFetch((form) => ({ errorCode: '0', translation: ['译文：' + form.get('q').replace('completes', '完成')] }))
  const result = await draftTranslate({ ...creds, text, fetchImpl: fake.impl, now: () => 1700000000000 })
  assert.equal(fake.calls.length, 1)
  const { url, form } = fake.calls[0]
  assert.ok(form.get('q').includes('{{0}}Hyperspace Drive{{1}}'))
  assert.ok(form.get('q').includes('{{2}}.'))
  assert.equal(url, 'https://openapi.youdao.com/api')
  assert.equal(form.get('from'), 'en')
  assert.equal(form.get('to'), 'zh-CHS')
  assert.equal(form.get('strict'), 'true')
  assert.equal(form.get('signType'), 'v3')
  assert.equal(form.get('appKey'), creds.appKey)
  assert.equal(form.get('curtime'), '1700000000')
  assert.equal(form.get('sign'), signV3(creds.appKey, creds.appSecret, form.get('q'), form.get('salt'), '1700000000'))
  assert.equal(result.translation, '译文：Discovering §YHyperspace Drive§! 完成 [Root.GetName].')
  assert.deepEqual(result.warnings, [])
})

test('API error codes become readable failures', async () => {
  const fake = fakeFetch(() => ({ errorCode: '202', translation: [] }))
  await assert.rejects(
    callYoudao('hello', { ...creds, fetchImpl: fake.impl }),
    error => error instanceof YoudaoError && error.code === 'ERR_202' && /签名校验失败/.test(error.message),
  )
})

test('lost sentinels trigger a per-segment fallback that preserves markup', async () => {
  const text = 'Hello $NAME$, welcome to §Gthe fleet§!.'
  const fake = fakeFetch((form) => {
    const q = form.get('q')
    if (q.includes('{{') || q.includes('<ph')) {
      return { errorCode: '0', translation: ['你好，欢迎来到舰队。'] }
    }
    const map = new Map([
      ['Hello', '你好'],
      [', welcome to', '，欢迎来到'],
      ['the fleet', '舰队'],
      ['.', '。'],
    ])
    return { errorCode: '0', translation: [map.get(q.trim()) ?? q] }
  })
  const result = await draftTranslate({ ...creds, text, fetchImpl: fake.impl })
  assert.ok(fake.calls.length > 1)
  assert.equal(result.translation, '你好 $NAME$，欢迎来到 §G舰队§!。')
  assert.ok(result.warnings.some(warning => warning.includes('分段初译')))
})

test('tag placeholders retry with whitespace and curly-quote normalization', async () => {
  const text = 'Discovering the §YHyperspace Drive§! completes the Ascent.'
  const fake = fakeFetch((form) => {
    const q = form.get('q')
    if (q.includes('{{')) return { errorCode: '0', translation: ['发现超空间引擎完成上升。'] }
    const withSpacedTags = q.replace(/<ph id="(\d+)"\/>/g, '< ph id = “$1” / >')
    return {
      errorCode: '0',
      translation: [withSpacedTags.replace('Discovering the ', '发现').replace('Hyperspace Drive', '超空间引擎').replace(' completes the Ascent.', '完成上升。')],
    }
  })
  const result = await draftTranslate({ ...creds, text, fetchImpl: fake.impl })
  assert.equal(fake.calls.length, 2)
  assert.ok(fake.calls[0].form.get('q').includes('{{0}}'))
  assert.ok(fake.calls[1].form.get('q').includes('<ph id="0"/>'))
  assert.equal(result.translation, '发现§Y超空间引擎§!完成上升。')
  assert.deepEqual(result.warnings, [])
})

test('empty and overlong text fail before any network request', async () => {
  const fake = fakeFetch(() => ({ errorCode: '0', translation: ['x'] }))
  await assert.rejects(draftTranslate({ ...creds, text: '   ', fetchImpl: fake.impl }), /待译文本为空/)
  await assert.rejects(draftTranslate({ ...creds, text: 'a'.repeat(5001), fetchImpl: fake.impl }), /超过有道单次/)
  assert.equal(fake.calls.length, 0)
})
