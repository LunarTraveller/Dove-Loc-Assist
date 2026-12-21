import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HUNYUAN_RULE_CARD,
  buildHunyuanPrompt,
  maskProtected,
  restoreProtected,
  selectHunyuanTerms,
} from '../hunyuan-prompt.js'

test('masks protected spans with stable ZH tokens and restores them without guessing', () => {
  const source = 'Use §YGold§! at $VALUE$ with [Root.GetName], £icon£ and \\n done.'
  const { masked, tokens } = maskProtected(source)
  assert.equal(masked, 'Use [[ZH_A]]Gold[[ZH_B]] at [[ZH_C]] with [[ZH_D]], [[ZH_E]] and [[ZH_F]] done.')
  assert.equal(tokens.length, 6)
  assert.deepEqual(tokens.map(item => item.literal), ['§Y', '§!', '$VALUE$', '[Root.GetName]', '£icon£', '\\n'])

  const restored = restoreProtected('在 [[ZH_D]] 处用 [[ZH_C]] 于 [[ZH_A]]黄金[[ZH_B]]、[[ZH_E]]和[[ZH_F]] 完成。', tokens)
  assert.equal(restored.translation, '在[Root.GetName]处用$VALUE$于§Y黄金§!、£icon£和\\n完成。')
  assert.deepEqual(restored.missing, [])
  assert.deepEqual(restored.unexpected, [])
})

test('reports missing, malformed and extra placeholders instead of repairing them', () => {
  const { tokens } = maskProtected('A §Yone§! B $TWO$')
  const missing = restoreProtected('甲 [[ZH_A]] [[ZH_B]] 乙', tokens)
  assert.deepEqual(missing.missing, ['[[ZH_C]]'])
  assert.deepEqual(missing.unexpected, [])
  const extra = restoreProtected('[[zh_A]] [[ZH_B]] [[ZH_C]] [[ZH_D]]', tokens)
  assert.deepEqual(extra.missing, ['[[ZH_A]]'])
  assert.deepEqual(extra.unexpected, ['[[ZH_D]]'])
  assert.deepEqual(restoreProtected('', tokens).missing, ['[[ZH_A]]', '[[ZH_B]]', '[[ZH_C]]'])
})

test('builds a compact live prompt with confirmed terms, safe optional terms and no current-item answer leakage', () => {
  const source = 'Enact §YAscent§! Research Fleet power world subject vessel policy.'
  const context = {
    norms: '完整规范',
    confirmedTerms: [
      { term: 'Ascent', matched: 'Ascent', translation: '飞升', project: 'Ad Astra – Origins' },
    ],
    baselineTerms: [
      { term: 'Research', matched: 'Research', translation: '研究', note: '原版与群星通用' },
      { term: 'Fleet', matched: 'Fleet', translation: '舰队', note: '群星原版' },
      { term: 'subject', matched: 'subject', translation: '附属国', note: '群星原版' },
      { term: 'world', matched: 'world', translation: '世界', note: '群星原版' },
      { term: 'vessel', matched: 'vessel', translation: '容器', note: '某个模组' },
      { term: 'power', matched: 'power', translation: '力量；权力', note: '群星原版' },
      { term: 'policy', matched: 'policy', translation: '政策', note: '仅限特定语境' },
    ],
    examples: [{ source: 'Complete the Ascent.', target: '完成飞升。' }],
    translationMemory: [{ source, target: '本词条自己的确认译文绝不能泄露' }],
    references: { existing: { layer: '已有汉化', value: '同键参考译文也绝不能泄露' } },
  }
  const prepared = buildHunyuanPrompt({
    source, key: 'adastra.focus.1', filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml', project: 'Ad Astra – Origins', context,
  })
  assert.equal(prepared.ruleCard, HUNYUAN_RULE_CARD)
  assert.match(prepared.prompt, /已确认术语（必须统一使用）[\s\S]*Ascent 翻译成 飞升/)
  assert.match(prepared.prompt, /基础术语参考[\s\S]*Research 翻译成 研究[\s\S]*Fleet 翻译成 舰队/)
  assert.doesNotMatch(prepared.prompt, /subject 翻译成|world 翻译成|vessel 翻译成|power 翻译成|policy 翻译成/)
  assert.match(prepared.prompt, /例1 英文：Complete the Ascent\.[\s\S]*例1 中文：完成飞升。/)
  assert.doesNotMatch(prepared.prompt, /本词条自己的确认译文绝不能泄露|同键参考译文也绝不能泄露/)
  assert.doesNotMatch(prepared.prompt, /Enact §YAscent§!/)
  assert.match(prepared.prompt, /Enact \[\[ZH_A\]\]Ascent\[\[ZH_B\]\] Research Fleet/)
  assert.match(prepared.prompt, /只输出译文/)
  assert.equal(prepared.exampleCount, 1)
  assert.deepEqual(prepared.terms.confirmed.map(row => row.surface), ['Ascent'])
  assert.deepEqual(prepared.terms.optional.map(row => row.surface), ['Research', 'Fleet'])
  assert.match(prepared.prompt, /将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释：\n\nEnact/)
})

test('deduplicates term surfaces and never promotes an optional base entry as confirmed', () => {
  const selected = selectHunyuanTerms({
    confirmedTerms: [
      { term: 'Ascent', matched: 'Ascent', translation: '飞升' },
      { term: 'Ascent', matched: 'Ascent', translation: '重复项' },
    ],
    baselineTerms: [
      { term: 'Ascent', matched: 'Ascent', translation: '上升', note: '群星原版' },
      { term: 'Unity', matched: 'unity', translation: 'Unity', note: '群星原版' },
    ],
  })
  assert.deepEqual(selected.confirmed, [{ surface: 'Ascent', translation: '飞升' }])
  assert.deepEqual(selected.optional, [])
})

test('excludes a current-item example even when only line endings or repeated whitespace differ', () => {
  const current = 'Complete the Ascent.'
  const prepared = buildHunyuanPrompt({
    source: current,
    context: {
      confirmedTerms: [], baselineTerms: [],
      examples: [{ source: '  Complete   the\r\nAscent.  ', target: '同词条译文绝不能作为参考' }],
      translationMemory: [{ source: current.replace(/ /g, '  '), target: '同词条记忆译文绝不能作为参考' }],
    },
  })
  assert.equal(prepared.exampleCount, 0)
  assert.doesNotMatch(prepared.prompt, /同词条译文绝不能作为参考|同词条记忆译文绝不能作为参考/)
})
