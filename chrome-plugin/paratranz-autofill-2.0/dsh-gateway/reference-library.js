import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAX_BASELINE_TERMS = 28
const MAX_CONFIRMED_TERMS = 24
const MAX_MEMORY = 5
const MAX_HUNYUAN_EXAMPLES = 2
const SIMILARITY_STOPWORDS = new Set([
  'a', 'about', 'after', 'again', 'all', 'also', 'an', 'and', 'any', 'are', 'as',
  'at', 'be', 'because', 'been', 'before', 'being', 'between', 'both', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'each', 'even', 'for', 'from', 'had', 'has',
  'have', 'he', 'her', 'here', 'him', 'his', 'how', 'if', 'in', 'into', 'is', 'it',
  'its', 'just', 'may', 'more', 'most', 'no', 'not', 'now', 'of', 'on', 'one',
  'only', 'or', 'other', 'our', 'out', 'over', 'own', 'same', 'she', 'should', 'so',
  'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'to', 'too', 'under', 'up', 'very', 'was',
  'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'will', 'with',
  'would', 'you', 'your', 'still', 'ever', 'every', 'much', 'many',
])

export function findWorkspaceRoot(start = HERE) {
  let current = path.resolve(start)
  for (let depth = 0; depth < 10; depth += 1) {
    if (fs.existsSync(path.join(current, '翻译规范.txt')) && fs.existsSync(path.join(current, '翻译记忆'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  throw new Error('无法定位包含翻译规范.txt 和翻译记忆的工作区根目录')
}

function normalizeProject(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  const rows = []
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    try { rows.push(JSON.parse(line)) } catch { /* one malformed line must not hide others */ }
  }
  return rows
}

function includesPhrase(sourceLower, phrase) {
  if (typeof phrase !== 'string') return false
  const value = phrase.trim().toLowerCase()
  if (value.length < 2 || !/[\p{L}\p{N}]/u.test(value)) return false
  return sourceLower.includes(value)
}

function similarityTokens(text) {
  const result = new Set()
  for (let word of String(text || '').toLowerCase().match(/[a-z][a-z0-9']+/g) || []) {
    if (word.length < 3 || SIMILARITY_STOPWORDS.has(word)) continue
    if (word.length > 4 && word.endsWith('ies')) word = word.slice(0, -3) + 'y'
    else if (word.length > 4 && word.endsWith('es')) word = word.slice(0, -2)
    else if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1)
    result.add(word)
  }
  return result
}

function normalizeSourceForComparison(value) {
  return String(value || '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US')
}

function parseReferenceText(text) {
  const entries = new Map()
  const lines = String(text).split(/\r\n|\n|\r/)
  for (let index = 0; index < lines.length; index += 1) {
    let line = index === 0 ? lines[index].replace(/^\uFEFF/, '') : lines[index]
    line = line.trimStart()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    if (line.startsWith('- ')) line = line.slice(2).trimStart()
    const openingQuote = line.indexOf('"')
    if (openingQuote <= 0) continue
    const key = line.slice(0, openingQuote).trim()
    if (!key || /\s/.test(key) || entries.has(key)) continue
    let value = ''
    let closed = false
    for (let cursor = openingQuote + 1; cursor < line.length; cursor += 1) {
      const character = line[cursor]
      if (character === '\\') {
        if (cursor + 1 < line.length) {
          value += character + line[cursor + 1]
          cursor += 1
        } else value += character
      } else if (character === '"') {
        closed = true
        break
      } else value += character
    }
    if (closed) entries.set(key, { value, line: index + 1 })
  }
  return entries
}

/**
 * Loads only the references relevant to one entry. The large reference trees
 * are never put into a prompt wholesale.
 */
export class ReferenceLibrary {
  constructor(options = {}) {
    this.workspaceRoot = options.workspaceRoot || findWorkspaceRoot()
    this.useReferenceTrees = options.useReferenceTrees !== false
    this.cache = null
    this.referenceFileCache = new Map()
  }

  loadBase() {
    if (this.cache) return this.cache
    const normsPath = path.join(this.workspaceRoot, '翻译规范.txt')
    const norms = fs.existsSync(normsPath) ? fs.readFileSync(normsPath, 'utf8') : ''
    if (!norms.trim()) throw new Error('未找到翻译规范.txt，无法按现有工作流校对')

    const termsPath = path.join(this.workspaceRoot, '术语本.json')
    let baselineTerms = []
    if (fs.existsSync(termsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(termsPath, 'utf8'))
        if (Array.isArray(parsed)) baselineTerms = parsed
      } catch { /* termbook is optional reference data; norms remain authoritative */ }
    }
    const memoryDir = path.join(this.workspaceRoot, '翻译记忆')
    this.cache = {
      norms,
      baselineTerms,
      confirmedTerms: readJsonl(path.join(memoryDir, '已确认译法.jsonl')),
      translationMemory: readJsonl(path.join(memoryDir, '翻译记忆.jsonl')),
    }
    return this.cache
  }

  projectHints(filePath) {
    return String(filePath || '')
      .replace(/\\/g, '/')
      .split('/')
      .slice(0, -1)
      .filter(Boolean)
      .map(normalizeProject)
      .filter(hint => hint.length >= 3)
  }

  projectMatches(project, hints) {
    const normalized = normalizeProject(project)
    if (!normalized) return false
    return hints.some(hint => normalized === hint || normalized.includes(hint) || hint.includes(normalized))
  }

  matchingTerms(sourceLower, rows, options = {}) {
    const matches = []
    for (const row of rows) {
      const phrases = [row.term, ...(Array.isArray(row.variants) ? row.variants : [])]
      let hit = null
      for (const phrase of phrases) {
        if (includesPhrase(sourceLower, phrase)) {
          hit = phrase
          break
        }
      }
      if (!hit) continue
      const translation = typeof row.translation === 'string' ? row.translation.trim() : ''
      if (!translation || translation === hit) continue
      matches.push({
        term: row.term,
        matched: hit,
        translation,
        ...(row.note ? { note: row.note } : {}),
        ...(options.withProject ? { project: row.project, context: row.context } : {}),
      })
    }
    matches.sort((left, right) => String(right.matched).length - String(left.matched).length)
    return matches.slice(0, options.limit || MAX_BASELINE_TERMS)
  }

  listReferenceFiles(layerName) {
    if (this.referenceFileCache.has(layerName)) return this.referenceFileCache.get(layerName)
    const layerRoot = path.join(this.workspaceRoot, '汉化参考', layerName)
    const files = []
    if (fs.existsSync(layerRoot)) {
      const walk = directory => {
        let entries
        try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue
          const absolute = path.join(directory, entry.name)
          if (entry.isDirectory()) walk(absolute)
          else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
            files.push({
              absolute,
              relative: path.relative(layerRoot, absolute).replace(/\\/g, '/'),
              name: entry.name,
            })
          }
        }
      }
      walk(layerRoot)
    }
    this.referenceFileCache.set(layerName, files)
    return files
  }

  referenceByKey(layerName, localBase, key, hints) {
    if (!this.useReferenceTrees || !localBase) return undefined
    const lowerBase = localBase.toLowerCase()
    const candidates = this.listReferenceFiles(layerName)
      .filter(file => file.name.toLowerCase() === lowerBase)
      .map(file => {
        const parts = file.relative.split('/').slice(0, -1).map(normalizeProject)
        const score = parts.reduce((sum, part) => sum + (hints.includes(part) ? 1 : 0), 0)
        return { ...file, score }
      })
      .sort((left, right) => right.score - left.score || left.relative.localeCompare(right.relative))

    for (const file of candidates.slice(0, 5)) {
      try {
        const entries = parseReferenceText(fs.readFileSync(file.absolute, 'utf8'))
        const entry = entries.get(key)
        if (entry && entry.value) {
          return { layer: layerName, relativePath: file.relative, value: entry.value }
        }
      } catch { /* reference lookup is best effort */ }
    }
    return undefined
  }

  buildContext({ source, key, filePath }) {
    const base = this.loadBase()
    const sourceLower = String(source || '').toLowerCase()
    const hints = this.projectHints(filePath)
    const baseline = this.matchingTerms(sourceLower, base.baselineTerms, { limit: MAX_BASELINE_TERMS })
    const confirmed = this.matchingTerms(
      sourceLower,
      base.confirmedTerms.filter(row => this.projectMatches(row.project, hints)),
      { withProject: true, limit: MAX_CONFIRMED_TERMS },
    )

    const memory = []
    for (const row of base.translationMemory) {
      if (typeof row.source !== 'string' || typeof row.target !== 'string') continue
      const sameSource = row.source.toLowerCase() === sourceLower
      const sameKey = key && typeof row.notes === 'string' && row.notes.includes(key)
      const projectMatches = this.projectMatches(row.project, hints)
      if (!sameSource || (!projectMatches && !sameKey)) continue
      memory.push({
        project: row.project,
        source: row.source,
        target: row.target,
        ...(row.context ? { context: row.context } : {}),
        ...(row.notes ? { notes: row.notes } : {}),
      })
      if (memory.length >= MAX_MEMORY) break
    }

    const localBaseMatch = /^(.*)_english\.yml$/i.exec(path.basename(String(filePath || '').replace(/\\/g, '/')))
    const localBase = localBaseMatch ? localBaseMatch[1] + '_simp_chinese.yml' : ''
    const references = {}
    if (localBase && key) {
      const existing = this.referenceByKey('已有汉化', localBase, key, hints)
      if (existing) references.existing = existing
      const vanilla = this.referenceByKey('原版汉化', localBase, key, hints)
      if (vanilla) references.vanilla = vanilla
    }

    return {
      norms: base.norms,
      projectHints: hints,
      confirmedTerms: confirmed,
      baselineTerms: baseline,
      translationMemory: memory,
      references,
    }
  }

  /**
   * Additional plain-text style examples for 混元 only. Exact source matches
   * are deliberately excluded: a current entry's own reference answer must
   * never be fed back to the draft model, and markup-free examples avoid
   * confusing its placeholder vocabulary with real protected spans.
   */
  similarExamples({ source, filePath }) {
    const base = this.loadBase()
    const hints = this.projectHints(filePath)
    const normalizedSource = normalizeSourceForComparison(source)
    const wanted = similarityTokens(source)
    if (wanted.size === 0) return []
    const ranked = []
    let order = 0
    for (const row of base.translationMemory) {
      order += 1
      if (typeof row.source !== 'string' || typeof row.target !== 'string') continue
      if (!this.projectMatches(row.project, hints)) continue
      const rowSource = row.source.trim()
      const rowTarget = row.target.trim()
      if (!rowSource || !rowTarget || normalizeSourceForComparison(rowSource) === normalizedSource) continue
      if (rowSource.length > 650 || rowTarget.length > 650) continue
      if (/[§$£\[\]\\]/.test(row.source) || /[§$£\[\]\\]/.test(row.target)) continue
      let score = 0
      for (const token of similarityTokens(rowSource)) if (wanted.has(token)) score += 1
      if (score > 0) ranked.push({ score, order, source: rowSource, target: rowTarget })
    }
    ranked.sort((left, right) => right.score - left.score || left.order - right.order)
    return ranked.slice(0, MAX_HUNYUAN_EXAMPLES).map(({ score, source: exampleSource, target }) => ({
      score, source: exampleSource, target,
    }))
  }

  buildHunyuanContext({ source, key, filePath }) {
    const base = this.buildContext({ source, key, filePath })
    const normalizedSource = normalizeSourceForComparison(source)
    return {
      ...base,
      translationMemory: base.translationMemory.filter(row =>
        normalizeSourceForComparison(row.source) !== normalizedSource),
      examples: this.similarExamples({ source, filePath }),
    }
  }
}
