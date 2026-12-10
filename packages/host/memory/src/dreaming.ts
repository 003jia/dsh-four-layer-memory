/** Reviewable Dreaming changes over one committed Memory state. @module */
import { createHash } from 'node:crypto'
import { emptyLayers, containsCredential, memoryId, type MemoryState } from './storage.ts'
import { classify, localDay, memoryTitle, sceneId, scenesOf, threeMonthsBefore } from './layered.ts'
import { terms } from './recall.ts'
import type { DreamAction, DreamReport, MemoryEntry, MemoryEvidence, MemoryId } from './types.ts'

export type EvidenceCheck = { status: 'valid'; evidence: MemoryEvidence } | { status: 'missing' | 'unavailable' }
export type DreamPlan = { report: DreamReport; digest: string; evidence: Map<MemoryId, MemoryEvidence[]> }
type DreamOptions = { timeZone: string; heatDays: number; promotionHeat: number }

/** @returns a stable guard against edits, deletes, archives or pointer changes after preview. */
export function dreamDigest(state: MemoryState): string {
  const layers = state.layers ?? emptyLayers()
  const ordered = (_key: string, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value
  return createHash('sha256').update(JSON.stringify(
    [state.entries, state.deleted, layers.archives, layers.pins, layers.links], ordered)).digest('hex')
}

function manual(entry: MemoryEntry): boolean {
  return entry.source === 'manual' && entry.sourceSession === null
}

/** Guard maintenance decisions while keeping the independent undo guard stable.
 * @param state - current durable memory.
 * @param workspace - workspace under maintenance.
 * @returns digest of content and use signals affecting its decisions.
 */
export function dreamPreviewDigest(state: MemoryState, workspace: string): string {
  const entries = state.entries.filter(entry => entry.workspace === workspace)
  const activity = entries.map(({ id }) => [id, state.layers?.cited[id] ?? null, state.layers?.presented?.[id] ?? null])
  const scenes = new Set(entries.map(sceneId))
  const uses = state.layers?.uses.filter(use => scenes.has(use.scene)) ?? []
  return createHash('sha256').update(JSON.stringify([dreamDigest(state), activity, uses])).digest('hex')
}

function comparableTerms(content: string): Set<string> {
  return terms(content.replace(/^(?:依据|Basis)\s*[:：].*$/gm, '').trim())
}

function jaccardSimilarity(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size < 6 || right.size < 6) return 0
  let intersection = 0
  for (const token of left) {
    if (right.has(token)) intersection++
  }
  const union = left.size + right.size - intersection
  return union === 0 ? 0 : intersection / union
}

/** @returns an idempotent, workspace-scoped maintenance proposal. */
export function planDream(state: MemoryState, workspace: string, now: number, options: DreamOptions,
  checks: ReadonlyMap<MemoryId, readonly EvidenceCheck[]>): DreamPlan {
  const layers = state.layers ?? emptyLayers()
  const digest = dreamPreviewDigest(state, workspace)
  const entries = state.entries.filter(item => item.workspace === workspace && !containsCredential(item.content))
  const entryById = new Map(entries.map(item => [item.id, item]))
  const cutoff = threeMonthsBefore(localDay(now, options.timeZone))
  const actions: DreamAction[] = []
  const changedEvidence = new Map<MemoryId, MemoryEvidence[]>()
  const caution = new Set<MemoryId>()
  for (const entry of entries) {
    const result = checks.get(entry.id)
    if (result === undefined || entry.detail === undefined) continue
    if (result.some(item => item.status !== 'valid')) {
      actions.push({ kind: 'review', id: entry.id, title: memoryTitle(entry.content), target: 'L0 evidence requires review' })
      caution.add(entry.id)
      continue
    }
    const verified = result.flatMap(item => item.status === 'valid' ? [item.evidence] : [])
    const event = [...verified].sort((a, b) => Number(b.kind === 'user') - Number(a.kind === 'user') || b.time - a.time)[0]
    if (entry.detail.dateBasis !== 'event' || event === undefined) continue
    const date = localDay(event.time, options.timeZone)
    if (date === entry.detail.occurredOn) continue
    actions.push({ kind: 'correct', id: entry.id, title: memoryTitle(entry.content), target: date })
    changedEvidence.set(entry.id, verified)
  }
  const scenes = scenesOf(state, now, options.heatDays).filter(scene => scene.workspace === workspace)
  const stale = new Set(entries.filter(entry => !manual(entry) && !caution.has(entry.id)
    && localDay(Math.max(entry.updatedAt, entry.detail?.recordedAt ?? 0,
      layers.cited[entry.id] ?? 0, layers.presented?.[entry.id] ?? 0), options.timeZone) <= cutoff)
    .map(entry => entry.id))
  for (const scene of scenes) {
    const hasEligibleRecord = scene.recordIds.some((id) => {
      if (caution.has(id)) return false
      const item = entryById.get(id)
      if (item === undefined) return false
      if ((item.detail?.evidence.length ?? 0) === 0) return true
      return checks.get(id)?.some(result => result.status === 'valid') === true
    })
    if (scene.heat < options.promotionHeat || scene.pinnedAt !== null || !hasEligibleRecord) continue
    if (scene.recordIds.some(id => stale.has(id))) continue
    actions.push({ kind: 'promote', id: scene.id, title: scene.title })
  }
  for (const entry of entries) {
    if (!stale.has(entry.id) || layers.pins[sceneId(entry)] !== undefined) continue
    const verified = checks.get(entry.id)?.some(check => check.status === 'valid') === true
    if (layers.cited[entry.id] !== undefined && layers.presented?.[entry.id] !== undefined && verified) {
      actions.push({ kind: 'archive', id: entry.id, title: memoryTitle(entry.content) })
    } else {
      actions.push({ kind: 'review', id: entry.id, title: memoryTitle(entry.content), target: 'retention-review' })
      caution.add(entry.id)
    }
  }
  const excluded = new Set(actions.filter(action => action.kind === 'archive' || action.kind === 'correct').map(action => action.id))
  const seenExact = new Map<string, MemoryId>()
  const retainedByDomain = new Map<string, { id: MemoryId; tokens: Set<string> }[]>()
  for (const entry of entries.toSorted((a, b) => Number(manual(b)) - Number(manual(a)) || b.updatedAt - a.updatedAt)) {
    if (excluded.has(entry.id) || caution.has(entry.id)) continue
    const exactKey = memoryId(workspace, entry.content)
    const exactKeep = seenExact.get(exactKey)
    if (exactKeep !== undefined) {
      if (!manual(entry)) actions.push({ kind: 'merge', id: entry.id, title: memoryTitle(entry.content), target: exactKeep })
      continue
    }
    const domain = entry.detail?.domain ?? classify(entry.content)
    const tokens = comparableTerms(entry.content)
    const bucket = retainedByDomain.get(domain) ?? []
    const nearKeep = bucket.find(candidate => jaccardSimilarity(candidate.tokens, tokens) >= 0.82)?.id
    if (nearKeep !== undefined && !manual(entry)) {
      actions.push({ kind: 'merge', id: entry.id, title: memoryTitle(entry.content), target: nearKeep })
      continue
    }
    seenExact.set(exactKey, entry.id)
    bucket.push({ id: entry.id, tokens })
    retainedByDomain.set(domain, bucket)
  }
  const activeIds = new Set(actions.filter(action => action.kind === 'archive' || action.kind === 'merge').map(action => action.id))
  for (const scene of scenes) {
    const others = scenes.filter(other => scene.id < other.id && !(layers.links[scene.id] ?? []).includes(other.id))
    const touches = (from: typeof scene, to: typeof scene) => entries.some(entry => from.recordIds.includes(entry.id)
      && !activeIds.has(entry.id) && classify(entry.content.split('\n').slice(1).join(' ')) === to.domain)
    for (const other of others) {
      if (scene.recordIds.every(id => activeIds.has(id)) || other.recordIds.every(id => activeIds.has(id))) continue
      if (touches(scene, other) || touches(other, scene)) {
        actions.push({ kind: 'link', id: scene.id, title: scene.title + ' ↔ ' + other.title, target: other.id })
      }
    }
  }
  const id = createHash('sha256').update(JSON.stringify([workspace, localDay(now, options.timeZone), digest, actions])).digest('hex')
  return { digest, report: { id, workspace, createdAt: now, actions }, evidence: changedEvidence }
}

/** @returns a single atomic Dreaming commit. Repeated application is a no-op. */
export function applyDream(state: MemoryState, plan: DreamPlan, now: number): MemoryState {
  const previous = state.layers ?? emptyLayers()
  if (previous.lastDream?.id === plan.report.id && previous.lastDream.undoneAt === undefined) return state
  if (dreamPreviewDigest(state, plan.report.workspace) !== plan.digest) throw new Error('Memory changed. Preview Dreaming again before applying.')
  const next = { ...previous, pins: { ...previous.pins }, links: { ...previous.links }, archives: [...previous.archives],
    lastDream: plan.report, undo: undefined }
  const touched: MemoryEntry[] = []
  const removed: MemoryId[] = []
  const changes = new Map(plan.report.actions.filter(action => action.kind === 'correct' || action.kind === 'archive'
    || action.kind === 'merge').map(action => [action.id, action]))
  const entries = state.entries.flatMap((entry) => {
    const action = changes.get(entry.id)
    if (action === undefined) return [entry]
    touched.push(entry)
    if (action.kind === 'correct' && entry.detail !== undefined && action.target !== undefined) {
      return [{ ...entry, updatedAt: now, detail: { ...entry.detail, occurredOn: action.target,
        evidence: plan.evidence.get(entry.id) ?? entry.detail.evidence, revision: entry.detail.revision + 1 } }]
    }
    if (action.kind === 'archive' || action.kind === 'merge') {
      next.archives.push({
        entry, at: now, reason: action.kind,
        ...action.target === undefined ? {} : { target: action.target as MemoryId },
      })
      removed.push(entry.id)
      return []
    }
    return [entry]
  })
  for (const action of plan.report.actions) {
    if (action.kind === 'promote') next.pins[action.id] = now
    if (action.kind === 'link' && action.target !== undefined) {
      next.links[action.id] = [...new Set([...(next.links[action.id] ?? []), action.target])]
      next.links[action.target] = [...new Set([...(next.links[action.target] ?? []), action.id])]
    }
  }
  const applied = { ...state, entries, layers: next }
  if (touched.length > 0 || plan.report.actions.some(action => action.kind === 'promote' || action.kind === 'link')) {
    return { ...applied, layers: { ...next, undo: { digest: dreamDigest(applied), entries: touched,
      removedFromArchive: removed, pins: previous.pins, links: previous.links } } }
  }
  return applied
}

/** @returns true while a rollback can be applied without overwriting edits or deletions. */
export function canUndoDream(state: MemoryState): boolean {
  const undo = state.layers?.undo
  return undo !== undefined && undo.digest === dreamDigest(state)
}

/** @returns the previous entries, pointers and links while preserving concurrent usage receipts. */
export function undoDream(state: MemoryState, now = Date.now()): MemoryState {
  const layers = state.layers
  const undo = layers?.undo
  if (layers === undefined || undo === undefined || !canUndoDream(state)) throw new Error('Memory changed. This batch can no longer be undone safely.')
  const restored = new Map(undo.entries.map(entry => [entry.id, entry]))
  const entries = state.entries.map((entry) => {
    const original = restored.get(entry.id)
    restored.delete(entry.id)
    return original ?? entry
  })
  const removed = new Set(undo.removedFromArchive)
  return { ...state, entries: [...entries, ...restored.values()], layers: { ...layers, pins: undo.pins, links: undo.links,
    archives: layers.archives.filter(item => !removed.has(item.entry.id)), undo: undefined,
    lastDream: layers.lastDream === undefined ? undefined : { ...layers.lastDream, undoneAt: now } } }
}
