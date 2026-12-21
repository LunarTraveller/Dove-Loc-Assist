import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CREDENTIAL_KEY,
  credentialsStatus,
  readYoudaoCredentials,
  saveYoudaoCredentials
} from '../credentials.js'

function memoryCredentials(initial) {
  let record = initial
  return {
    peek: () => record,
    async readRecord(key) { assert.equal(key, CREDENTIAL_KEY); return record },
    async modifyRecord(key, mutate) {
      assert.equal(key, CREDENTIAL_KEY)
      record = await mutate(record)
      return record
    },
  }
}

test('reads only a complete grant record and reports configured without exposing values', async () => {
  const store = memoryCredentials({ kind: 'grant', payload: { appKey: '  k1  ', appSecret: ' s1 ' } })
  assert.deepEqual(await readYoudaoCredentials(store), { appKey: 'k1', appSecret: 's1' })
  assert.deepEqual(await credentialsStatus(store), { configured: true })
  assert.deepEqual(await credentialsStatus(memoryCredentials({ kind: 'grant', payload: { appKey: 'k1' } })), { configured: false })
  await assert.rejects(() => readYoudaoCredentials(memoryCredentials(undefined)), error => error.code === 'credentials_missing')
})

test('saves exactly appKey and appSecret to the existing DSH record key and verifies readback', async () => {
  const store = memoryCredentials(undefined)
  const result = await saveYoudaoCredentials(store, { appKey: ' k1 ', appSecret: ' s1 ', extra: 'ignored' })
  assert.deepEqual(result, { configured: true })
  assert.deepEqual(store.peek(), { kind: 'grant', payload: { appKey: 'k1', appSecret: 's1' } })
})

test('rejects blank, newline or oversized credential fields without touching the store', async () => {
  let touched = false
  const store = { modifyRecord: async () => { touched = true } }
  for (const input of [{}, { appKey: ' ', appSecret: 'x' }, { appKey: 'x', appSecret: 'a\nb' }, { appKey: 'a'.repeat(513), appSecret: 'x' }]) {
    await assert.rejects(() => saveYoudaoCredentials(store, input), error => error.code === 'invalid_credentials')
  }
  assert.equal(touched, false)
})

test('reports readback mismatch as a write verification failure without echoing secrets', async () => {
  const store = { modifyRecord: async () => ({ kind: 'grant', payload: { appKey: 'different', appSecret: 'other' } }) }
  await assert.rejects(() => saveYoudaoCredentials(store, { appKey: 'super-key-value', appSecret: 'super-secret-value' }),
    error => error.code === 'credential_verify_failed' && !JSON.stringify(error).includes('super-secret-value'))
})
