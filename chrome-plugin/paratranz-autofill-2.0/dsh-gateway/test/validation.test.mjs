import assert from 'node:assert/strict'
import test from 'node:test'
import { extractProtected, validateCandidate } from '../validation.js'

const source = 'Enact the §Y Space Exploration Program §! decision on your capital.'
const draft = '在首都颁布§Y太空探索计划§!决议。'

test('accepts a candidate that keeps the protected spans in a different word order', () => {
  assert.equal(validateCandidate(source, draft).ok, true)
  const moved = '§Y太空探索计划§!决议在首都颁布。'
  assert.equal(validateCandidate(source, moved).ok, true)
})

test('rejects a missing, duplicated or invented protected span', () => {
  assert.throws(() => validateCandidate(source, '在首都颁布§Y太空探索计划决议。'), error => error.code === 'validation_failed')
  assert.throws(() => validateCandidate(source, draft + '§Y'), error => error.code === 'validation_failed')
  assert.throws(() => validateCandidate('Hello $NAME$.', '你好 $NAME$，$OTHER$。'), error => error.code === 'validation_failed')
  assert.throws(() => validateCandidate('Hello $NAME$.', '你好。'), error => error.code === 'validation_failed')
})

test('keeps backslash escapes literal and detects leftover Youdao sentinels', () => {
  const literal = 'Line one\\nLine two with $VALUE$.'
  assert.equal(validateCandidate(literal, '第一行\\n第二行$VALUE$。').ok, true)
  assert.throws(() => validateCandidate(literal, '第一行\n第二行$VALUE$。'), error => error.code === 'validation_failed')
  assert.throws(() => validateCandidate('Hello world.', '你好 {{0}}。'), error => error.code === 'validation_failed')
})

test('accepts the normative single-icon conversion and warns when the legacy form is left', () => {
  const legacy = 'Gain £energy and £unity today.'
  assert.equal(validateCandidate(legacy, '今日获得£energy£和£unity£。').warnings.length, 0)
  const left = validateCandidate(legacy, '今日获得£energy和£unity。')
  assert.equal(left.ok, true)
  assert.equal(left.warnings.length, 1)
  assert.match(left.warnings[0], /旧式单个/)
})

test('extracts repeated color and variable counts exactly', () => {
  const tokens = extractProtected('§G+1§!: $VALUE$ / $VALUE$ [Root.GetName] £icon£')
  assert.equal(tokens.get('§G'), 1)
  assert.equal(tokens.get('§!'), 1)
  assert.equal(tokens.get('$VALUE$'), 2)
  assert.equal(tokens.get('[Root.GetName]'), 1)
  assert.equal(tokens.get('£icon£'), 1)
})

test('empty results fail', () => {
  assert.throws(() => validateCandidate('Hello.', '   '), error => error.code === 'empty_candidate')
})
