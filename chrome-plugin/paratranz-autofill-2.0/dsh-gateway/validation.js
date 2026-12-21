import { GatewayError } from './errors.js'

// Mirrors the protected spans used by the Youdao draft tool. The final check
// is independent of Youdao so a model cannot silently drop or duplicate game
// markup while proofreading.
export const PROTECTED_SOURCE = String.raw`£[A-Za-z0-9_.-]+£|£[A-Za-z][A-Za-z0-9_.]*|\$[^$\r\n]*\$|\[[^\]\r\n]*\]|§[^\r\n]|\\[\s\S]|\r\n|\r|\n`

function canonicalProtected(literal) {
  if (/^£[A-Za-z][A-Za-z0-9_.]*$/.test(literal)) return literal + '£'
  return literal
}

function analyzeProtected(text) {
  const pattern = new RegExp(PROTECTED_SOURCE, 'g')
  const counts = new Map()
  let legacyCount = 0
  for (const match of String(text).matchAll(pattern)) {
    if (match[0].startsWith('£') && !match[0].endsWith('£')) legacyCount += 1
    const token = canonicalProtected(match[0])
    counts.set(token, (counts.get(token) || 0) + 1)
  }
  return { counts, legacyCount }
}

export function extractProtected(text) {
  return analyzeProtected(text).counts
}

function difference(left, right) {
  const result = []
  for (const [token, count] of left) {
    const delta = count - (right.get(token) || 0)
    for (let index = 0; index < delta; index += 1) result.push(token)
  }
  return result
}

/**
 * Hard structural check before any candidate can be placed into the page.
 * Comparison is by multiset, because Chinese word order can legitimately move
 * variables. This is not a proof of semantic correctness.
 */
export function validateCandidate(source, candidate) {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    throw new GatewayError('empty_candidate', '翻译结果为空，未填入', 422)
  }
  const sourceAnalysis = analyzeProtected(source)
  const candidateAnalysis = analyzeProtected(candidate)
  const sourceTokens = sourceAnalysis.counts
  const candidateTokens = candidateAnalysis.counts
  const missing = difference(sourceTokens, candidateTokens)
  const unexpected = difference(candidateTokens, sourceTokens)

  if (missing.length > 0 || unexpected.length > 0) {
    const sample = [...missing.slice(0, 8).map(token => '缺少 ' + JSON.stringify(token)),
      ...unexpected.slice(0, 8).map(token => '多出 ' + JSON.stringify(token))]
    throw new GatewayError(
      'validation_failed',
      '保护片段校验未通过：' + sample.join('、'),
      422,
      { missing: missing.slice(0, 30), unexpected: unexpected.slice(0, 30) },
    )
  }

  if ((candidate.includes('{{') || /<\s*ph\s+id/i.test(candidate)) &&
      !(source.includes('{{') || /<\s*ph\s+id/i.test(source))) {
    throw new GatewayError('validation_failed', '结果中残留翻译占位符，未填入', 422)
  }

  if (sourceAnalysis.legacyCount === 0 && candidateAnalysis.legacyCount > 0) {
    throw new GatewayError('validation_failed', '结果破坏了成对图标引用的结束符，未填入', 422)
  }

  const warnings = []
  if (sourceAnalysis.legacyCount > 0 && candidateAnalysis.legacyCount > 0) {
    warnings.push('检测到旧式单个 £XXX 图标引用；校对时请按规范补成 £XXX£。')
  }
  return { ok: true, warnings, protectedCount: [...sourceTokens.values()].reduce((sum, n) => sum + n, 0) }
}
