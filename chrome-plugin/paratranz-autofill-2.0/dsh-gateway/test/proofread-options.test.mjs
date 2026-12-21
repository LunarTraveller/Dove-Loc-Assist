import assert from 'node:assert/strict'
import test from 'node:test'
import { createProofreadOptionsLoader } from '../proofread-options.js'

function fakeLlm() {
  let listCalls = 0
  let resolveCalls = 0
  return {
    get listCalls() { return listCalls },
    get resolveCalls() { return resolveCalls },
    async listModels(provider) {
      listCalls += 1
      assert.equal(provider, 'deepseek-account')
      return [
        { provider: 'deepseek-account', id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
        { provider: 'deepseek-account', id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ]
    },
    async resolveModelInfo(provider, model) {
      resolveCalls += 1
      assert.equal(provider, 'deepseek-account')
      return {
        provider,
        id: model,
        name: model === 'deepseek-flash' ? 'DeepSeek-V4.1-Flash' : 'DeepSeek-V4-Pro',
        reasoning: {
          defaultEffort: 'high',
          efforts: model === 'deepseek-flash'
            ? [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }]
            : [{ id: 'high', name: 'High' }],
        },
      }
    },
  }
}

test('loads model names, supported effort ids and the plugin default from DSH', async () => {
  const llm = fakeLlm()
  const getOptions = createProofreadOptionsLoader({ llm })
  const options = await getOptions()
  assert.deepEqual(options.default, {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    reasoningEffort: 'low',
  })
  assert.equal(options.models.length, 2)
  assert.equal(options.models[0].name, 'DeepSeek-V4.1-Flash')
  assert.deepEqual(options.models[0].efforts.map(item => item.id), ['off', 'low', 'high', 'max'])
  assert.equal(options.models[0].defaultEffort, 'high')
  assert.deepEqual(options.models[1].efforts.map(item => item.id), ['high'])
  assert.equal(llm.listCalls, 1)
  assert.equal(llm.resolveCalls, 2)
})

test('caches the catalog briefly and can force a refresh', async () => {
  let clock = 1000
  const llm = fakeLlm()
  const getOptions = createProofreadOptionsLoader({ llm, now: () => clock, ttlMs: 1000 })
  await getOptions()
  await getOptions()
  assert.equal(llm.listCalls, 1)
  clock += 1001
  await getOptions()
  assert.equal(llm.listCalls, 2)
  await getOptions({ refresh: true })
  assert.equal(llm.listCalls, 3)
})

test('catalog failures are reported explicitly and retain no fabricated models', async () => {
  const getOptions = createProofreadOptionsLoader({
    llm: {
      async listModels() { throw new Error('offline') },
      async resolveModelInfo() { throw new Error('must not be called') },
    },
  })
  await assert.rejects(getOptions(), error => error.code === 'proofread_catalog_unavailable' && /offline/.test(error.message))
})
