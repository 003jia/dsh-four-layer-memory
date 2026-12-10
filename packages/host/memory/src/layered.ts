/** Scoped L2 scene projections, L3 pointers and bounded hybrid L1 recall. @module */
import { emptyLayers, containsCredential, memoryId, type MemoryState } from './storage.ts'
import { isResponsePreference, terms } from './recall.ts'
import type { MemoryDomain, MemoryEntry, MemoryId, MemoryScene } from './types.ts'

const day = 86_400_000
const domains = {
  development: ['开发与排错', /代码|构建|部署|排错|插件|回归|更新|git(hub)?|pnpm|npm|debug|build|deploy|test/i],
  research: ['调研与知识', /调研|知识库|引用|来源|检索|网页|论文|research|citation|source|search|knowledge/i],
  documents: ['文档与数据', /文档|表格|报告|数据|幻灯片|word|excel|pdf|markdown|spreadsheet/i],
  media: ['图片与视频', /图片|视频|生图|表情包|音频|image|video|audio/i],
  communication: ['沟通与自动化', /微信|飞书|定时|自动化|通知|回复风格|沟通风格|wechat|notification|schedule|automation/i],
} as const

/**
 * Select the primary task domain by title-weighted keyword matches, excluding generated basis footers.
 * @param text - saved memory text or search query.
 * @returns the highest-scoring matched task domain, or `general`.
 */
export function classify(text: string): MemoryDomain {
  const cleaned = text.replace(/^(?:依据|Basis)\s*[:：].*$/gm, '').trim()
  const [firstLine = '', ...restLines] = cleaned.split('\n')
  const rest = restLines.join('\n')
  let best: Exclude<MemoryDomain, 'general'> | undefined
  let bestScore = 0
  for (const [key, [, pattern]] of Object.entries(domains)) {
    const matcher = new RegExp(pattern.source, 'gi')
    const titleHits = firstLine.match(matcher)?.length ?? 0
    const bodyHits = rest.match(matcher)?.length ?? 0
    const score = titleHits * 2 + bodyHits
    if (score > bestScore) {
      bestScore = score
      best = key as Exclude<MemoryDomain, 'general'>
    }
  }
  return best ?? 'general'
}

/** @returns a bounded display title from a saved rule. */
export function memoryTitle(content: string): string {
  return (content.split('\n')[0] ?? '').replace(/^(?:【项目规范】|\[Project convention\]\s*)/, '').trim().slice(0, 72)
}

/** @returns the calendar day in the configured profile timezone. */
export function localDay(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

/** @returns a cutoff three calendar months earlier, clamped at month end. */
export function threeMonthsBefore(date: string): string {
  const [year = 0, month = 1, dateOfMonth = 1] = date.split('-').map(Number)
  const end = new Date(Date.UTC(year, month - 3, 0))
  end.setUTCDate(Math.min(dateOfMonth, end.getUTCDate()))
  return end.toISOString().slice(0, 10)
}

/** @returns a stable workspace and domain key, independent of card titles. */
export function sceneId(entry: MemoryEntry): string {
  return memoryId(entry.workspace, 'scene:' + (entry.detail?.domain ?? classify(entry.content)))
}

/** @returns active scene cards and bounded-use stats without duplicating rule text. */
export function scenesOf(state: MemoryState, now: number, heatDays: number): MemoryScene[] {
  const layers = state.layers ?? emptyLayers()
  const scenes = new Map<string, MemoryScene>()
  const counts = new Map<string, number>()
  for (const use of layers.uses) {
    if (use.at >= now - heatDays * day) counts.set(use.scene, (counts.get(use.scene) ?? 0) + 1)
  }
  for (const entry of state.entries) {
    if (containsCredential(entry.content)) continue
    const id = sceneId(entry)
    const domain = entry.detail?.domain ?? classify(entry.content)
    const cited = layers.cited[entry.id] ?? null
    const created = entry.detail?.recordedAt ?? entry.updatedAt
    const scene = scenes.get(id)
    if (scene === undefined) {
      scenes.set(id, { id, workspace: entry.workspace, domain, title: domain === 'general' ? '通用规则' : domains[domain][0],
        created, updated: entry.updatedAt, heat: counts.get(id) ?? 0, lastCitedAt: cited,
        pinnedAt: layers.pins[id] ?? null, recordIds: [entry.id], related: layers.links[id] ?? [] })
      continue
    }
    scene.recordIds.push(entry.id)
    scene.created = Math.min(scene.created, created)
    scene.updated = Math.max(scene.updated, entry.updatedAt)
    if (cited !== null) scene.lastCitedAt = Math.max(scene.lastCitedAt ?? 0, cited)
  }
  return [...scenes.values()].map(scene => ({ ...scene, related: scene.related.filter(id => scenes.has(id)) }))
}

/** @returns a recall citation whose identity is stable for the lifetime of the fact. */
export function memoryMarker(id: string): string {
  return '[M-' + id.slice(0, 12) + ']'
}

function requestedDate(query: string): string | undefined {
  const match = query.match(/\b(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?\b|(\d{4})\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?/)
  if (match === null) return undefined
  const year = match[1] ?? match[4] ?? ''
  const month = (match[2] ?? match[5] ?? '').padStart(2, '0')
  const date = match[3] ?? match[6]
  return `${year}-${month}${date === undefined ? '' : `-${date.padStart(2, '0')}`}`
}

/** @returns scoped L1 candidates ordered by exact identifiers, matched date and hybrid relevance. */
export function rankedEntries(state: MemoryState, workspace: string, query: string, vectors: readonly string[]): MemoryEntry[] {
  if (query.trim() === '') return []
  const at = requestedDate(query)
  const historical = at !== undefined || /当时|旧方案|旧版规定|之前的决定|historical|previous rule|as of/i.test(query)
  const archive = historical ? (state.layers?.archives ?? []).map(item => item.entry) : []
  const keywords = terms(query)
  const identifier = [...keywords].filter(word => /[a-z]/i.test(word) && /\d|[_.-]/.test(word))
  const domain = classify(query)
  const semantic = new Map(vectors.map((id, i) => [id, vectors.length - i]))
  return [...state.entries, ...archive]
    .filter(entry => (entry.workspace === '' || entry.workspace === workspace) && !containsCredential(entry.content))
    .map((entry) => {
      const words = terms(entry.content)
      const hits = [...keywords].filter(word => words.has(word)).length
      const exact = identifier.filter(word => words.has(word)).length
      const preference = isResponsePreference(entry)
      const date = at === undefined ? false : entry.detail?.occurredOn?.startsWith(at) === true
      const matchedDomain = domain !== 'general' && domain === (entry.detail?.domain ?? classify(entry.content))
      return { entry, exact, date, preference, matchedDomain, hits, vector: semantic.get(entry.id) ?? 0 }
    })
    .filter(item => item.hits > 0 || item.vector > 0 || item.date || item.matchedDomain || (item.preference && !historical))
    .sort((a, b) => Number(b.date) - Number(a.date) || b.exact - a.exact
      || (b.hits * 3 + b.vector + Number(b.matchedDomain) * 2) - (a.hits * 3 + a.vector + Number(a.matchedDomain) * 2)
      || Number(b.preference) - Number(a.preference) || (b.entry.detail?.priority ?? 0) - (a.entry.detail?.priority ?? 0)
      || (b.entry.detail?.occurredOn ?? '').localeCompare(a.entry.detail?.occurredOn ?? '') || b.entry.updatedAt - a.entry.updatedAt)
    .map(item => item.entry)
}

/** @returns model-visible memory text and the exact record IDs available for citations. */
export function layeredRecall(
  state: MemoryState, candidates: readonly MemoryEntry[], workspace: string, now: number,
  timeZone: string, maxCharacters: number, recallLimit: number, sceneLimit: number, pointerCharacters: number, heatDays: number,
): { text: string; ids: MemoryId[] } {
  const scenes = scenesOf(state, now, heatDays).filter(scene => scene.workspace === '' || scene.workspace === workspace)
  const active = new Set(state.entries.map(entry => entry.id))
  const header = 'Saved memory reference data. Follow current user instructions and verify code against the current workspace. '
    + 'Event dates and save dates have different meanings. This block supersedes older saved-memory blocks. '
    + 'When citing a saved rule as evidence, include its [M-…] marker.\n'
  let text = header
  const append = (line: string): boolean => {
    if (text.length + line.length > maxCharacters) return false
    text += line
    return true
  }
  let pointers = ''
  for (const scene of scenes.filter(item => item.pinnedAt !== null)) {
    const line = '- ' + scene.title + ' (' + localDay(scene.pinnedAt ?? now, timeZone) + ') → [[' + scene.title + ']]\n'
    if (pointers.length + line.length <= pointerCharacters) pointers += line
  }
  if (pointers !== '') append('L3 · Confirmed scene pointers\n' + pointers)
  const ids: MemoryId[] = []
  for (const entry of candidates) {
    if (ids.length >= recallLimit) break
    const date = entry.detail?.occurredOn ?? 'unknown event date'
    const saved = localDay(entry.detail?.recordedAt ?? entry.updatedAt, timeZone)
    const status = active.has(entry.id) ? '' : '; historical reference only'
    const refs = entry.detail?.knowledge ?? []
    const content = refs.length === 0 ? entry.content : 'Knowledge pointers: ' + refs.map(ref =>
      ref.collection.name + ' / ' + ref.path + ' (documentId ' + ref.documentId + ', saved revision ' + ref.revision + ')').join(', ')
      + '. Resolve with knowledge_reference, read the current document, and cite via the knowledge source footer.'
    if (append('- ' + memoryMarker(entry.id) + ' [' + date + '; saved ' + saved + status + '] ' + content + '\n')) ids.push(entry.id)
  }
  const included = new Set(ids)
  for (const scene of scenes.filter(item => item.recordIds.some(id => included.has(id))).slice(0, sceneLimit)) {
    const related = scene.related.flatMap((id) => {
      const linked = scenes.find(item => item.id === id)
      return linked === undefined ? [] : ['[[' + linked.title + ']]']
    })
    append('L2 · ' + scene.title + ' → ' + scene.recordIds.filter(id => included.has(id)).map(memoryMarker).join(', ')
      + (related.length === 0 ? '' : ' · ' + related.join(', ')) + '\n')
  }
  return { text: text === header ? '' : text, ids }
}
