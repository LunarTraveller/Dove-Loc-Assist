import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ReferenceLibrary, findWorkspaceRoot } from '../reference-library.js'

test('locates the real workspace and builds a bounded, project-scoped reference pack', () => {
  const root = findWorkspaceRoot()
  assert.equal(path.basename(root), 'Dove-Loc-Assist')
  const library = new ReferenceLibrary({ workspaceRoot: root })
  const context = library.buildContext({
    source: 'Research the Hyperspace Drive and complete the Ascent.',
    key: 'adastra_focus_130.hint:0',
    filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml',
  })
  assert.match(context.norms, /参考顺序/)
  assert.ok(context.confirmedTerms.some(row => row.term === 'Hyperspace Drive' && row.translation === '超空间引擎'))
  assert.ok(context.confirmedTerms.some(row => row.term === 'Ascent' && row.translation === '飞升'))
  assert.ok(context.confirmedTerms.every(row => row.project === 'Ad Astra – Origins'))
  assert.ok(context.baselineTerms.length <= 28)
  assert.ok(context.confirmedTerms.length <= 24)
})

test('Hunyuan packs include a few same-project plain examples but never the current source answer', () => {
  const library = new ReferenceLibrary({ workspaceRoot: findWorkspaceRoot() })
  const forDraft = library.buildHunyuanContext({
    source: 'Research the Hyperspace Drive and complete the Ascent.',
    key: 'adastra_focus_130.hint:0',
    filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml',
  })
  assert.ok(forDraft.examples.length >= 1 && forDraft.examples.length <= 2)
  for (const row of forDraft.examples) {
    assert.notEqual(row.source.trim().toLowerCase(), 'research the hyperspace drive and complete the ascent.')
    assert.doesNotMatch(row.source, /[§$£\[\]\\]/)
    assert.doesNotMatch(row.target, /[§$£\[\]\\]/)
  }

  const exact = '研究全部二十五项早期太空时代科技，为首次发射做好科学准备。'
  const memory = library.loadBase().translationMemory
  const hit = memory.find(row => typeof row.project === 'string' && row.project.includes('Ad Astra') && typeof row.source === 'string' &&
    row.source.length > 20 && !/[§$£\[\]\\]/.test(row.source) && row.target !== exact)
  assert.ok(hit)
  const repeated = library.buildHunyuanContext({
    source: hit.source, key: 'same-current-item', filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml',
  })
  assert.equal(repeated.examples.some(row => row.source.trim().toLowerCase() === hit.source.trim().toLowerCase()), false)
  const whitespaceVariant = hit.source.replace(/ /g, '  ').replace(/\n/g, '\r\n') + '  '
  const repeatedVariant = library.buildHunyuanContext({
    source: whitespaceVariant, key: 'same-current-item-variant', filePath: '集中汉化/Ad Astra Origins/adastra_l_english.yml',
  })
  assert.equal(repeatedVariant.examples.some(row => row.source.trim().replace(/\s+/g, ' ').toLowerCase() === hit.source.trim().replace(/\s+/g, ' ').toLowerCase()), false)
  assert.equal(repeatedVariant.translationMemory.some(row => String(row.source).trim().replace(/\s+/g, ' ').toLowerCase() === hit.source.trim().replace(/\s+/g, ' ').toLowerCase()), false)
})

test('does not apply project-specific confirmed terms when the project folder does not match', () => {
  const library = new ReferenceLibrary({ workspaceRoot: findWorkspaceRoot(), useReferenceTrees: false })
  const context = library.buildContext({
    source: 'Research the Hyperspace Drive and complete the Ascent.',
    key: 'some_other_key:0',
    filePath: '集中汉化/Some Other Mod/some_other_english.yml',
  })
  assert.equal(context.confirmedTerms.length, 0)
  assert.equal(context.translationMemory.length, 0)
  assert.ok(context.baselineTerms.some(row => row.term === 'Research' && row.translation === '研究'))
})

test('retrieves same-basename same-key references in the required precedence order', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pta2-ref-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, '翻译记忆'), { recursive: true })
  fs.mkdirSync(path.join(root, '汉化参考', '已有汉化', 'Some Mod'), { recursive: true })
  fs.mkdirSync(path.join(root, '汉化参考', '原版汉化'), { recursive: true })
  fs.writeFileSync(path.join(root, '翻译规范.txt'), '测试规范', 'utf8')
  fs.writeFileSync(path.join(root, '术语本.json'), JSON.stringify([{ term: 'Ascent', translation: '上升', variants: [] }]), 'utf8')
  fs.writeFileSync(path.join(root, '翻译记忆', '已确认译法.jsonl'), JSON.stringify({
    project: 'Some Mod', term: 'Ascent', translation: '飞升', variants: [], note: ''
  }) + '\n', 'utf8')
  fs.writeFileSync(path.join(root, '翻译记忆', '翻译记忆.jsonl'), JSON.stringify({
    project: 'Some Mod', source: 'Complete the Ascent.', target: '完成飞升。', context: '提示', notes: '本地化键：k:0'
  }) + '\n', 'utf8')
  fs.writeFileSync(path.join(root, '汉化参考', '已有汉化', 'Some Mod', 'mod_l_simp_chinese.yml'), 'k:0 "已有译文"\n', 'utf8')
  fs.writeFileSync(path.join(root, '汉化参考', '原版汉化', 'mod_l_simp_chinese.yml'), 'k:0 "原版译文"\n', 'utf8')
  const library = new ReferenceLibrary({ workspaceRoot: root })
  const context = library.buildContext({ source: 'Complete the Ascent.', key: 'k:0', filePath: '示例/Some Mod/mod_l_english.yml' })
  assert.equal(context.confirmedTerms[0].translation, '飞升')
  assert.equal(context.baselineTerms[0].translation, '上升')
  assert.equal(context.translationMemory[0].target, '完成飞升。')
  assert.equal(context.references.existing.layer, '已有汉化')
  assert.equal(context.references.existing.value, '已有译文')
  assert.equal(context.references.vanilla.layer, '原版汉化')
  assert.equal(context.references.vanilla.value, '原版译文')
})
