/** Local memory persistence, settings, logged extraction, and conversation context. @module */
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import { createUserMessage, BlockAssembler, AssistantStreamAccumulator } from '@deepseek-ai/dsh-llm'
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-session-query'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { memoryDomain, memoryId, containsCredential, emptyLayers } from './storage.ts'
import { extractionInput, extractionInstructions, newReviewCounts, parseCandidates } from './extraction.ts'
import { classify, layeredRecall, localDay, memoryMarker, memoryTitle, rankedEntries, sceneId, scenesOf } from './layered.ts'
import { applyDream, canUndoDream, dreamPreviewDigest, planDream, undoDream, type DreamPlan, type EvidenceCheck } from './dreaming.ts'
import { Mem0Index } from './mem0.ts'
import { isResponsePreference, terms } from './recall.ts'
import { reviewSignal } from './trigger.ts'
import { openReviewLog } from './review-log.ts'
import type { DreamReport, MemoryEntry, MemoryEvidence, MemoryId, MemoryLayersSnapshot, MemorySnapshot, MemorySourceView } from './types.ts'

import { Fusion } from './fusion.ts'
import { archiveEvent, installLookup } from './fusion-dsh.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { memory: LocalMemory }
}

/** Deployment settings; all extraction and context limits are configurable. */
export interface Config {
  /** Whether saved memory participates in Agent requests and extraction. */
  enabled: Volatile<boolean>
  /** File-based DSH / Obsidian fusion instead of automatic semantic recall. */
  fusionEnabled: Volatile<boolean>
  /** Whether batched human turns and direct remember requests trigger a review. */
  autoExtract: Volatile<boolean>
  /** Completed human turns required before an automatic summary review. */
  autoExtractTurns: number
  /** Minimum model-assessed long-term value, from one to five. */
  minMemoryValue: number
  /** Maximum new or revised facts accepted from one summary review. */
  maxExtractionEntries: number
  /** Whether the local Mem0 semantic index is used for recall. */
  useMem0: Volatile<boolean>
  /** Local model and SQLite cache directory; empty uses DSH home/mem0. */
  mem0Directory: string
  /** Transformers.js model identifier for multilingual local embeddings. */
  embeddingModel: string
  /** Maximum duration of one local indexing or retrieval operation. */
  mem0TimeoutMs: number
  /** Maximum semantically retrieved facts per Agent step. */
  mem0RecallLimit: number
  /** Minimum Mem0 relevance score accepted for recall. */
  mem0Threshold: number
  /** Maximum number of retained memory entries. */
  maxEntries: number
  /** Maximum characters in one saved memory entry. */
  maxEntryCharacters: number
  /** Maximum characters sent to the extraction request. */
  maxInputCharacters: number
  /** Maximum text characters retained from one conversation message or tool result. */
  maxSourceMessageCharacters: number
  /** Maximum characters of saved facts added to an Agent request. */
  maxRecallCharacters: number
  /** Maximum generated tokens for one extraction request. */
  maxOutputTokens: number
  /** Maximum duration of one extraction request in milliseconds. */
  timeoutMs: number
  /** Maximum time a chat request waits for an already warm semantic index. */
  vectorWaitMs: number
  /** Maximum remembered rules and scene cards per request. */
  recallEntries: number
  recallScenes: number
  /** Characters reserved for confirmed scene pointers within the main limit. */
  pointerCharacters: number
  /** Counted use window and minimum heat for a promotion proposal. */
  heatDays: number
  promotionHeat: number
  /** Idle tail-review delay in milliseconds for short sessions with at least two turns (`0` disables). */
  idleExtractMs: number
  /** Base backoff in milliseconds after an automatic extraction error (`0` disables). */
  failureBackoffMs: number
  /** Calendar timezone used by event dates and the nightly review. */
  timeZone: string
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Memory attribution; recorded content remains readable without this plugin.
     * @persistenceAttribution
     */
    memory: { kind: 'memory' }
  }
}

/** Host-owned memory service; no external memory server is required. */
export class LocalMemory extends TypertRemoteService {
  static inject = ['settings', 'storageDomain', 'sessions', 'sessionPersistence', 'agents', 'llm']
  static Config = schema.object({
    enabled: schema.boolean().default(false).volatile(),
    fusionEnabled: schema.boolean().default(false).volatile(),
    autoExtract: schema.boolean().default(true).volatile(),
    autoExtractTurns: schema.number().step(1).min(1).max(100).default(5),
    minMemoryValue: schema.number().step(1).min(4).max(5).default(4),
    maxExtractionEntries: schema.number().step(1).min(1).max(20).default(3),
    useMem0: schema.boolean().default(true).volatile(),
    mem0Directory: schema.string().default(''),
    embeddingModel: schema.string().default('Xenova/paraphrase-multilingual-MiniLM-L12-v2'),
    mem0TimeoutMs: schema.number().step(1).min(1).max(2147483647).default(120000),
    mem0RecallLimit: schema.number().step(1).min(1).max(500).default(12),
    mem0Threshold: schema.number().min(0).max(1).default(0.25),
    maxEntries: schema.number().step(1).min(1).default(500),
    maxEntryCharacters: schema.number().step(1).min(1).default(800),
    maxInputCharacters: schema.number().step(1).min(1).default(16000),
    maxSourceMessageCharacters: schema.number().step(1).min(1).default(4000),
    maxRecallCharacters: schema.number().step(1).min(1).default(6000),
    maxOutputTokens: schema.number().step(1).min(1).default(1500),
    timeoutMs: schema.number().step(1).min(1).max(2147483647).default(60000),
    vectorWaitMs: schema.number().step(1).min(1).max(5000).default(200),
    recallEntries: schema.number().step(1).min(1).max(20).default(5),
    recallScenes: schema.number().step(1).min(0).max(10).default(2),
    pointerCharacters: schema.number().step(1).min(0).max(2000).default(500),
    heatDays: schema.number().step(1).min(1).max(365).default(90),
    promotionHeat: schema.number().step(1).min(1).max(100).default(8),
    idleExtractMs: schema.number().step(1).min(0).max(2147483647).default(180000),
    failureBackoffMs: schema.number().step(1).min(0).max(2147483647).default(60000),
    timeZone: schema.string().default(Intl.DateTimeFormat().resolvedOptions().timeZone),
  })

  private domain!: Domain<typeof memoryDomain>
  private settings: () => Omit<Config, 'enabled' | 'fusionEnabled' | 'autoExtract' | 'useMem0'> & { enabled: boolean; fusionEnabled: boolean; autoExtract: boolean; useMem0: boolean }
  private fusion: Fusion | undefined
  private fusionTurns = new WeakMap<Session, number>()
  private mem0: Mem0Index
  private writes: Promise<unknown> = Promise.resolve()
  private extractions: Promise<unknown> = Promise.resolve()
  private active: AbortController | undefined
  private stopped = false
  private generation = 0
  private pending = 0
  private error: string | null = null
  private reviewSessions = new WeakSet<Session>()
  private recalled = new WeakMap<Session, { turn: number; text: string | null; ids: MemoryId[] }>()
  private indexedEntries: MemoryEntry[] | undefined
  private indexing: Promise<void> | undefined
  private semantic: Promise<string[]> | undefined
  private dream: DreamPlan | undefined
  private scheduledRun: Promise<void> | undefined
  private idleTimers = new Map<SessionId, ReturnType<typeof setTimeout>>()
  private backoffs = new Map<SessionId, { failures: number; retryAfter: number }>()

  /**
   * @param ctx - owning Host context.
   * @param config - validated composition settings.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'memory')
    localDay(0, config.timeZone)
    this.settings = () => ({ ...config, enabled: config.enabled.get(), fusionEnabled: config.fusionEnabled.get(), autoExtract: config.autoExtract.get(),
      useMem0: config.useMem0.get() })
    this.mem0 = new Mem0Index({ directory: config.mem0Directory || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'mem0'),
      model: config.embeddingModel, maxEntries: config.maxEntries, timeoutMs: config.mem0TimeoutMs,
      limit: config.mem0RecallLimit, threshold: config.mem0Threshold })
  }

  private fusionStore(): Fusion {
    return this.fusion ??= new Fusion(process.env.DSH_HOME || join(homedir(), '.dsh'), this.settings().timeZone)
  }

  private activeFusion(): Fusion | undefined {
    const { enabled, fusionEnabled } = this.settings()
    return enabled && fusionEnabled && !this.stopped ? this.fusionStore() : undefined
  }

  /** Open local storage before publishing the service and drain its work on unload. */
  async* [Service.init](): AsyncGenerator<() => Promise<void>, void, void> {
    this.domain = await this.ctx.storageDomain.open(memoryDomain)
    yield async () => {
      this.stopped = true
      this.clearIdleTimers()
      this.active?.abort()
      await this.mem0.close()
      await Promise.allSettled([this.extractions, this.writes, this.scheduledRun])
      this.fusion?.close()
      await this.domain.close()
    }
    installLookup(this.ctx, () => this.activeFusion())
    const maintain = () => {
      try {
        const fusion = this.activeFusion()
        if (fusion) fusion.tick()
        else this.maybeScheduleDream()
      } catch (error) { this.error = 'Memory maintenance: ' + (error instanceof Error ? error.message : String(error)) }
    }
    this.ctx.effect(() => {
      const timer = setInterval(maintain, 60_000)
      timer.unref()
      maintain()
      return () => { clearInterval(timer) }
    }, 'memory nightly preview')
    this.ctx.on('session/event', (session, event) => {
      if (this.reviewSessions.has(session)) return
      const fusion = this.activeFusion()
      if (fusion) {
        try { archiveEvent(fusion, session, event) }
        catch (error) { this.error = 'Memory journal: ' + (error instanceof Error ? error.message : String(error)) }
        return
      }
      if (event.type === 'turn/start') {
        this.clearIdleTimer(session.id)
        this.recalled.set(session, { turn: event.data.turn, text: null, ids: [] })
      }
      if (event.type === 'user/message' && event.data.source.kind === 'memory') {
        const recall = this.recalled.get(session)
        if (recall !== undefined) recall.text = event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      }
      if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed' || !this.settings().enabled) return
      this.recordPresented(session, event.data.turn)
      this.recordRecallUse(session, event.data.turn)
      if (this.settings().autoExtract) {
        void this.schedule(session, true).catch(() => { this.error = 'Memory extraction failed. Retry from the Memory settings page.' })
        this.armIdleExtract(session)
      }
    })
    this.ctx.on('agent/pre-step', async ({ agent, turn }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || !this.settings().enabled) return decision
      const workspace = agent.session.header.cwd ?? `session:${agent.session.id}`
      const latestUser = decision.messages.findLast(message => message.source.kind === 'user')
        ?? agent.session.deriveMessages().findLast(message => message.role === 'user' && message.source.kind === 'user')
      const query = latestUser !== undefined
        ? latestUser.content.filter(block => block.type === 'text').map(block => block.text).join('\n') : ''
      const fusion = this.activeFusion()
      if (fusion) {
        if (this.fusionTurns.get(agent.session) === turn) return decision
        let text: string
        try { text = fusion.context(query) }
        catch (error) {
          this.error = 'L4: ' + (error instanceof Error ? error.message : String(error))
          text = 'L4 常驻记忆不可用。查证日期和知识库原文后回答，可用 memory_lookup 查阅索引。'
        }
        this.fusionTurns.set(agent.session, turn)
        return { ...decision, messages: [...decision.messages, createUserMessage({ source: { kind: 'memory' }, content: [{ type: 'text', text }] })] }
      }
      const recall = await this.recall(workspace, query)
      if (this.stopped || !this.settings().enabled) return decision
      const recalled = this.recalled.get(agent.session)
      const previous = agent.session.deriveMessages().findLast(message => message.source.kind === 'memory')
      const previousText = previous?.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      const text = recall.text || (previousText !== undefined
        ? 'Saved memory: no current references apply. Ignore older saved-memory blocks.' : '')
      if (text === '') return decision
      this.recalled.set(agent.session, { turn, text: recalled?.turn === turn ? recalled.text : null,
        ids: [...new Set([...(recalled?.turn === turn ? recalled.ids : []), ...recall.ids])] })
      if (previousText === text || (recalled?.turn === turn && recalled.text === text)) return decision
      return { ...decision, messages: [...decision.messages, createUserMessage({
        source: { kind: 'memory' },
        content: [{ type: 'text', text }],
      })] }
    })
  }

  /**
   * Return current preferences, stored facts, and extraction status.
   * @returns the current memory snapshot.
   */
  @Remote
  snapshot(): MemorySnapshot {
    let fusionStatus: MemorySnapshot['fusionStatus']
    try { fusionStatus = this.activeFusion()?.status() }
    catch (error) { this.error = 'Four-layer memory: ' + (error instanceof Error ? error.message : String(error)) }
    return {
      ...fusionStatus ? { fusionStatus } : {},
      enabled: this.settings().enabled, fusionEnabled: this.settings().fusionEnabled, autoExtract: this.settings().autoExtract, autoExtractTurns: this.settings().autoExtractTurns,
      entries: this.domain.global.get().entries.map(({ detail: _detail, ...entry }) => entry),
      extracting: this.pending > 0, error: this.error, lastReview: this.domain.global.get().lastReview,
      mem0: { ...this.mem0.snapshot(), enabled: this.settings().useMem0 },
    }
  }

  /**
   * Select local semantic recall; disabling retains the rebuildable index.
   * @param enabled - whether to use Mem0 for subsequent recall.
   * @returns committed preferences and current index readiness.
   */
  @Remote
  async mem0Preferences(enabled: boolean): Promise<MemorySnapshot> {
    await this.ctx.settings.update('memory', { useMem0: enabled })
    if (enabled) void this.syncIndex(true)
    return this.snapshot()
  }

  /**
   * Build or reconcile the local index from committed memories without model extraction.
   * @returns saved memories and the resulting index readiness.
   */
  @Remote
  async prepareMem0(): Promise<MemorySnapshot> {
    if (!this.settings().useMem0) throw new Error('Enable Mem0 before building its index.')
    await this.syncIndex(true)
    return this.snapshot()
  }

  /** Persist the selected recall and archival mode. */
  @Remote
  async fusionPreferences(enabled: boolean): Promise<MemorySnapshot> {
    if (enabled) {
      this.fusionStore().knowledge()
      this.clearIdleTimers()
      this.generation++
      this.active?.abort()
    }
    await this.ctx.settings.update('memory', { fusionEnabled: enabled })
    return this.snapshot()
  }

  private isActiveMem0(): boolean {
    return !this.settings().fusionEnabled && this.settings().useMem0 && !this.stopped
  }

  private async syncIndex(force = false): Promise<void> {
    if (!this.isActiveMem0()) return
    if (this.indexing !== undefined) await this.indexing
    if (!this.isActiveMem0()) return
    const entries = this.domain.global.get().entries
    if (!force && entries === this.indexedEntries) return
    this.indexedEntries = entries
    const work = this.mem0.sync(entries.filter(entry => !containsCredential(entry.content)))
      .catch(() => { /* The index reports its own failure. The durable write has already committed. */ })
    this.indexing = work
    try { await work }
    finally { if (this.indexing === work) this.indexing = undefined }
  }

  private async recall(workspace: string, query: string): Promise<{ text: string; ids: MemoryId[] }> {
    const config = this.settings()
    let vectors: string[] = []
    if (config.useMem0 && query.trim() !== '') {
      if (this.indexedEntries !== this.domain.global.get().entries) void this.syncIndex()
      else if (this.indexing === undefined && this.semantic === undefined && this.mem0.snapshot().status === 'ready') {
        const work = this.mem0.search(workspace, query.slice(0, config.maxSourceMessageCharacters)).catch(() => [])
        this.semantic = work
        void work.then(() => { if (this.semantic === work) this.semantic = undefined })
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          vectors = await Promise.race([work, new Promise<string[]>((resolve) => {
            timer = setTimeout(() => { resolve([]) }, config.vectorWaitMs)
          })])
        } finally { clearTimeout(timer) }
      }
    }
    if (this.stopped) return { text: '', ids: [] }
    const state = this.domain.global.get()
    const candidates = rankedEntries(state, workspace, query, this.settings().useMem0 ? vectors : [])
      .slice(0, config.recallEntries * 2)
    return layeredRecall(
      state, candidates, workspace, Date.now(), config.timeZone,
      config.maxRecallCharacters, config.recallEntries, config.recallScenes, config.pointerCharacters, config.heatDays,
    )
  }

  private clearIdleTimer(sessionId: SessionId): void {
    const timer = this.idleTimers.get(sessionId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.idleTimers.delete(sessionId)
  }

  private clearIdleTimers(): void {
    for (const timer of this.idleTimers.values()) clearTimeout(timer)
    this.idleTimers.clear()
  }

  private armIdleExtract(session: Session): void {
    this.clearIdleTimer(session.id)
    const delay = this.settings().idleExtractMs
    if (delay <= 0) return
    const timer = setTimeout(() => {
      this.idleTimers.delete(session.id)
      if (this.stopped || !this.settings().enabled || !this.settings().autoExtract) return
      void this.schedule(session, true, true).catch(() => {
        this.error = 'Memory extraction failed. Retry from the Memory settings page.'
      })
    }, delay)
    timer.unref()
    this.idleTimers.set(session.id, timer)
  }

  /** Keep a daily availability timestamp for archive protection without counting a citation. */
  private recordPresented(session: Session, turn: number): void {
    const recall = this.recalled.get(session)
    if (recall?.turn !== turn || !recall.ids.length) return
    const ids = new Set(recall.ids)
    void this.write(async () => {
      const state = this.domain.global.get()
      const layers = state.layers ?? emptyLayers()
      const now = Date.now()
      const today = localDay(now, this.settings().timeZone)
      const presented = { ...layers.presented }
      let changed = false
      for (const { id } of state.entries) {
        if (!ids.has(id) || localDay(presented[id] ?? 0, this.settings().timeZone) === today) continue
        presented[id] = now
        changed = true
      }
      if (changed) await this.domain.global.set({ ...state, layers: { ...layers, presented } })
    }).catch(() => { if (!this.stopped) this.error = 'Could not record memory presentation.' })
  }

  private recordRecallUse(session: Session, turn: number): void {
    const recalled = this.recalled.get(session)
    if (recalled?.turn !== turn || recalled.ids.length === 0) return
    // oxlint-disable-next-line typescript/no-deprecated -- The just-completed local turn supplies its exact citation receipts.
    const events = session.snapshotEvents()
    const start = events.findLastIndex(event => event.type === 'turn/start' && event.data.turn === turn)
    const turnSlice = events.slice(start + 1)
    const answer = turnSlice.findLast(event => event.type === 'assistant/message' && event.data.turn === turn)
    if (answer?.type !== 'assistant/message') return
    const text = answer.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    if (text.trim() === '') return
    const userText = turnSlice.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')
      .flatMap(event => event.type === 'user/message' ? event.data.content : [])
      .filter(block => block.type === 'text').map(block => block.text).join('\n')
    const turnTokens = terms(`${userText}\n${text}`)
    const explicitIds = new Set(recalled.ids.filter(id => text.includes(memoryMarker(id))))
    const recalledSet = new Set(recalled.ids)
    const receipt = memoryId(session.id, String(turn))
    void this.write(async () => {
      const state = this.domain.global.get()
      const implicitIds = new Set<MemoryId>()
      for (const entry of state.entries) {
        if (!recalledSet.has(entry.id) || explicitIds.has(entry.id)) continue
        if (isResponsePreference(entry)) {
          implicitIds.add(entry.id)
          continue
        }
        let shared = 0
        for (const token of terms(entry.content)) {
          if (turnTokens.has(token) && ++shared >= 2) {
            implicitIds.add(entry.id)
            break
          }
        }
      }
      if (explicitIds.size === 0 && implicitIds.size === 0) return
      const layers = state.layers ?? emptyLayers()
      const now = Date.now()
      const expires = now - this.settings().heatDays * 86_400_000
      const uses = layers.uses.filter(use => use.at >= expires)
      const cited = { ...layers.cited }
      for (const entry of state.entries) {
        const isExplicit = explicitIds.has(entry.id)
        if (!isExplicit && !implicitIds.has(entry.id)) continue
        cited[entry.id] = now
        const scene = sceneId(entry)
        const sceneReceipt = isExplicit ? receipt : memoryId(session.id, `session:${scene}`)
        if (!uses.some(use => use.scene === scene && use.receipt === sceneReceipt)) {
          uses.push({ scene, receipt: sceneReceipt, at: now })
        }
      }
      await this.domain.global.set({ ...state, layers: { ...layers, uses, cited } })
    }).catch(() => { if (!this.stopped) this.error = 'Could not record memory citations.' })
  }

  /**
   * Save the two independent preferences; disabling memory retains its data.
   * @param enabled - use memory in subsequent requests.
   * @param autoExtract - review batched turns or explicit requests while memory is enabled.
   * @returns committed settings and data.
   */
  @Remote
  async preferences(enabled: boolean, autoExtract: boolean): Promise<MemorySnapshot> {
    await this.ctx.settings.update('memory', { enabled, autoExtract })
    if (!enabled || !autoExtract) this.clearIdleTimers()
    this.backoffs.clear()
    this.generation++
    this.active?.abort()
    return this.snapshot()
  }

  /** @returns local settings projections without opening any source body. */
  layersSnapshot(): MemoryLayersSnapshot {
    const state = this.domain.global.get()
    const layers = state.layers ?? emptyLayers()
    const { heatDays, timeZone } = this.settings()
    return {
      lastReview: state.lastReview,
      entries: state.entries.filter(entry => !containsCredential(entry.content)),
      scenes: scenesOf(state, Date.now(), heatDays),
      archives: layers.archives.filter(item => !containsCredential(item.entry.content)),
      lastDream: layers.lastDream ?? null,
      canUndo: canUndoDream(state), scheduled: layers.scheduled ?? false,
      scheduledWorkspace: layers.scheduledWorkspace ?? '',
      timeZone, scheduledPreview: layers.scheduledPreview ?? null,
    }
  }

  /** Read a previously validated source locator attached to a saved fact. */
  async readSource(id: MemoryId, seq: number): Promise<MemorySourceView> {
    const state = this.domain.global.get()
    const entry = state.entries.find(item => item.id === id) ?? state.layers?.archives.find(item => item.entry.id === id)?.entry
    const locator = entry?.detail?.evidence.find(item => item.seq === seq)
    if (entry === undefined || locator === undefined) throw new Error('This memory has no source at that location.')
    const source = await this.checkSource(locator)
    if (source.status !== 'valid') {
      if (entry.workspace !== '' && entry.workspace === locator.workspace && locator.kind === 'user' && locator.excerpt && !containsCredential(locator.excerpt)) {
        return { evidence: locator, text: locator.excerpt, origin: 'saved' }
      }
      throw new Error('The original source is unavailable.')
    }
    return { evidence: source.evidence, text: source.text }
  }

  /** Build a workspace preview. No fact, pin or link is written. */
  async previewDream(workspace: string): Promise<DreamReport> {
    this.dream = await this.buildDream(workspace, Date.now())
    return this.dream.report
  }

  /** Commit only a known, current preview from this Host. */
  async confirmDream(id: string): Promise<MemoryLayersSnapshot> {
    const state = this.domain.global.get()
    if (state.layers?.lastDream?.id === id && state.layers.lastDream.undoneAt === undefined) return this.layersSnapshot()
    const nightly = state.layers?.scheduledPreview
    let plan = this.dream?.report.id === id ? this.dream : undefined
    if (plan === undefined && nightly?.id === id) plan = await this.buildDream(nightly.workspace, nightly.createdAt)
    if (plan === undefined || plan.report.id !== id) throw new Error('The preview expired. Preview Dreaming again.')
    const proposed = plan
    await this.write(async () => {
      const archives = proposed.report.actions.filter(action => action.kind === 'archive')
      if (archives.length) {
        const fresh = await this.buildDream(proposed.report.workspace, Date.now())
        const eligible = new Set(fresh.report.actions.filter(action => action.kind === 'archive').map(action => action.id))
        if (archives.some(action => !eligible.has(action.id))) throw new Error('Memory changed. Preview Dreaming again before applying.')
      }
      const current = this.domain.global.get()
      const next = applyDream(current, proposed, Date.now())
      if (current === next) return
      await this.domain.global.set(next)
    })
    void this.syncIndex()
    return this.layersSnapshot()
  }

  /** Undo the latest batch only if later edits and deletions are preserved. */
  async revertDream(id: string): Promise<MemoryLayersSnapshot> {
    await this.write(async () => {
      const state = this.domain.global.get()
      if (state.layers?.lastDream?.id !== id) throw new Error('Only the latest Dreaming batch can be undone.')
      await this.domain.global.set(undoDream(state))
    })
    void this.syncIndex()
    return this.layersSnapshot()
  }

  /** Enable an opt-in 03:00 preview for one workspace. Applying still requires confirmation. */
  async setDreamSchedule(enabled: boolean, workspace: string): Promise<MemoryLayersSnapshot> {
    await this.write(async () => {
      const state = this.domain.global.get()
      const layers = state.layers ?? emptyLayers()
      const sameScope = layers.scheduledWorkspace === workspace
      await this.domain.global.set({ ...state, layers: { ...layers, scheduled: enabled, scheduledWorkspace: workspace,
        scheduledDay: sameScope ? layers.scheduledDay : undefined, scheduledPreview: sameScope ? layers.scheduledPreview : undefined } })
    })
    this.maybeScheduleDream()
    return this.layersSnapshot()
  }

  private async checkSource(locator: MemoryEvidence): Promise<(EvidenceCheck & { status: 'valid'; text: string }) | { status: 'missing' | 'unavailable' }> {
    const query = this.ctx.get('sessionQuery')
    let event: SessionEvent | undefined
    if (query === undefined) {
      const session = this.ctx.sessions.get(locator.sessionId)
      if (session === undefined) return { status: 'unavailable' }
      if ((session.header.cwd ?? 'session:' + session.id) !== locator.workspace
        || locator.seq < session.inheritedEventCount) return { status: 'missing' }
      // oxlint-disable-next-line typescript/no-deprecated -- Fallback for minimal compositions without native Session Query.
      event = session.snapshotEvents()[locator.seq]
    } else {
      try {
        const result = await query.readEvent({ sessionId: locator.sessionId, seq: SessionSeq(locator.seq) }, AbortSignal.timeout(3000))
        if ((result.session.cwd ?? 'session:' + result.session.id) !== locator.workspace
          || locator.seq < result.inheritedEventCount) return { status: 'missing' }
        event = result.target
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
        return { status: code === 'SESSION_QUERY_SESSION_NOT_FOUND' || code === 'SESSION_QUERY_EVENT_NOT_FOUND' ? 'missing' : 'unavailable' }
      }
    }
    const message = locator.kind === 'user'
      ? event?.type === 'user/message' && event.data.source.kind === 'user' ? event.data : undefined
      : event?.type === 'tool/result' && !event.data.message.isError ? event.data.message : undefined
    if (event === undefined || event.seq !== locator.seq || message === undefined) return { status: 'missing' }
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    if (text.trim() === '' || containsCredential(text)) return { status: 'missing' }
    return { status: 'valid', evidence: { ...locator, time: event.time }, text: text.slice(0, this.settings().maxSourceMessageCharacters) }
  }

  private async buildDream(workspace: string, now: number): Promise<DreamPlan> {
    const state = this.domain.global.get()
    const entries = state.entries.filter(entry => entry.workspace === workspace && (entry.detail?.evidence.length ?? 0) > 0)
    const checks = new Map<MemoryId, EvidenceCheck[]>()
    for (let i = 0; i < entries.length && !this.stopped; i += 4) {
      await Promise.all(entries.slice(i, i + 4).map(async (entry) => {
        const results = await Promise.all((entry.detail?.evidence ?? []).map(async (locator) => {
          const result = await this.checkSource(locator)
          return result.status === 'valid' ? { status: 'valid' as const, evidence: result.evidence } : result
        }))
        checks.set(entry.id, results)
      }))
    }
    if (this.stopped) throw new Error('Memory service is stopping.')
    return planDream(state, workspace, now, this.settings(), checks)
  }

  private maybeScheduleDream(): void {
    if (this.settings().fusionEnabled || this.stopped || this.scheduledRun !== undefined || !this.settings().enabled) return
    const state = this.domain.global.get()
    const layers = state.layers
    if (layers?.scheduled !== true) return
    const now = Date.now()
    const { timeZone } = this.settings()
    const day = localDay(now, timeZone)
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now))
    if (hour < 3 || day === layers.scheduledDay) return
    const workspace = layers.scheduledWorkspace ?? ''
    const run = this.buildDream(workspace, now).then(async (plan) => {
      await this.write(async () => {
        const current = this.domain.global.get()
        const active = current.layers
        if (active?.scheduled !== true || active.scheduledDay === day || (active.scheduledWorkspace ?? '') !== workspace
          || dreamPreviewDigest(current, workspace) !== plan.digest) return
        await this.domain.global.set({ ...current, layers: { ...active, scheduledDay: day, scheduledPreview: plan.report } })
      })
    }).catch(() => { if (!this.stopped) this.error = 'The scheduled Dreaming preview failed. Try a manual preview.' })
    this.scheduledRun = run
    void run.then(() => { if (this.scheduledRun === run) this.scheduledRun = undefined })
  }

  /**
   * Add or edit one user-authored fact.
   * @param id - existing identity, or null to add.
   * @param workspace - project path, or empty for explicitly shared memory.
   * @param content - new fact text.
   * @returns committed snapshot.
   */
  @Remote
  async save(id: MemoryId | null, workspace: string, content: string): Promise<MemorySnapshot> {
    const text = z.string().trim().min(1).max(this.settings().maxEntryCharacters).parse(content)
    if (containsCredential(text)) throw new Error('Credentials cannot be saved as memory.')
    const changed = await this.write(async () => {
      const state = this.domain.global.get()
      const previous = id === null ? undefined : state.entries.find(item => item.id === id)
      if (id !== null && previous === undefined) throw new Error('Memory no longer exists. Refresh before editing.')
      if (previous?.workspace === workspace && previous.content === text) return false
      this.generation++
      this.active?.abort()
      const key = memoryId(workspace, text)
      const duplicate = state.entries.find(item => item.id !== id && memoryId(item.workspace, item.content) === key)
      if (duplicate !== undefined) {
        if (id === null) return false
        throw new Error('An identical memory already exists in this scope.')
      }
      const entries = state.entries.filter(item => item.id !== id)
      if (entries.length >= this.settings().maxEntries) throw new Error('Memory limit reached. Remove an existing memory first.')
      const now = Date.now()
      const item: MemoryEntry = {
        id: previous?.id ?? (randomUUID() as MemoryId), workspace, content: text, updatedAt: now,
        source: 'manual', sourceSession: null, sourceSeq: 0,
        detail: {
          title: memoryTitle(text), domain: classify(text),
          priority: 5, revision: (previous?.detail?.revision ?? (previous === undefined ? 0 : 1)) + 1,
          recordedAt: previous?.detail?.recordedAt ?? previous?.updatedAt ?? now,
          occurredOn: null, dateBasis: null, evidence: [], knowledge: [],
        },
      }
      const previousId = previous === undefined ? undefined : memoryId(previous.workspace, previous.content)
      const deleted = previousId === undefined || previousId === key
        ? state.deleted
        : [...new Set([...state.deleted, previousId])]
      await this.domain.global.set({ ...state, entries: [...entries, item], deleted })
      return true
    })
    if (changed) void this.syncIndex()
    return this.snapshot()
  }

  /**
   * Delete a fact and suppress automatic rediscovery of its content.
   * @param id - saved fact identity.
   * @returns committed snapshot.
   */
  @Remote('deleteEntry')
  async remove(id: MemoryId): Promise<MemorySnapshot> {
    this.generation++
    this.active?.abort()
    await this.write(async () => {
      const state = this.domain.global.get()
      const layers = state.layers
      const item = state.entries.find(entry => entry.id === id) ?? layers?.archives.find(row => row.entry.id === id)?.entry
      if (item === undefined) return
      await this.domain.global.set({ ...state, entries: state.entries.filter(entry => entry.id !== id),
        deleted: [...new Set([...state.deleted, memoryId(item.workspace, item.content)])],
        ...layers === undefined ? {} : { layers: { ...layers, undo: undefined, scheduledPreview: undefined,
          archives: layers.archives.filter(row => row.entry.id !== id), lastDream: layers.lastDream === undefined ? undefined : {
            ...layers.lastDream, actions: layers.lastDream.actions.filter(action => action.id !== id && action.target !== id),
          } } } })
    })
    void this.syncIndex()
    return this.snapshot()
  }

  /**
   * Reconsider recent loaded conversation evidence against existing memory.
   * @param sessionId - source conversation identity.
   * @returns the stored result and current extraction status.
   */
  @Remote
  async extract(sessionId: SessionId): Promise<MemorySnapshot> {
    if (!this.settings().enabled) throw new Error('Enable Memory before extracting memories.')
    const session = this.ctx.sessions.get(sessionId)
    if (session === undefined) throw new Error('Open the source conversation before extracting memory.')
    this.clearIdleTimer(sessionId)
    this.backoffs.delete(sessionId)
    await this.schedule(session, false)
    return this.snapshot()
  }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(() => {
      if (this.stopped) throw new Error('Memory service is stopping.')
      return operation()
    })
    this.writes = result.then(() => undefined, () => undefined)
    return result
  }

  private schedule(session: Session, automatic: boolean, idle = false): Promise<void> {
    this.pending++
    const result = this.extractions.then(async () => {
      if (this.settings().fusionEnabled || this.stopped || !this.settings().enabled || (automatic && !this.settings().autoExtract)) return
      await this.extractNow(session, automatic, idle)
    }).finally(() => { this.pending-- })
    this.extractions = result.then(() => undefined, () => undefined)
    return result
  }

  private async extractNow(session: Session, automatic: boolean, idle = false): Promise<void> {
    const config = this.settings()
    const generation = this.generation
    // oxlint-disable-next-line typescript/no-deprecated -- Existing extraction history read; migration deferred.
    const history = session.snapshotEvents().slice(session.inheritedEventCount)
    // A queued review can start after another turn has already begun.
    const events = automatic ? history.slice(0, history.findLastIndex(event => event.type === 'turn/end') + 1) : history
    const stateBefore = this.domain.global.get()
    const cursor = automatic ? stateBefore.cursors[session.id] ?? -1 : -1
    if (automatic) {
      const { turns, requested } = reviewSignal(events, cursor)
      const requiredTurns = idle ? Math.min(2, config.autoExtractTurns) : config.autoExtractTurns
      if (!requested && turns < requiredTurns) return
      const backoff = this.backoffs.get(session.id)
      if (!requested && backoff !== undefined && Date.now() < backoff.retryAfter) return
    }
    const workspace = session.header.cwd ?? `session:${session.id}`
    const evidence = extractionInput(events, cursor, workspace, stateBefore.entries, config)
    if (evidence === undefined) return
    const current = this.ctx.agents.get(session.id) as { model?: { current(): LlmCallConfig | undefined } } | undefined
    const route = current?.model?.current() ?? session.requestHeader()?.config
    if (route === undefined) throw new Error('Send a message before extracting memory so its model route is known.')
    const throughSeq = evidence.throughSeq
    const input = [createUserMessage({ source: { kind: 'memory' }, content: [{ type: 'text', text: evidence.text }] })]
    const stream = new AssistantStreamAccumulator()
    let modelSettled = false
    let reason: TurnEndReason = { kind: 'error', error: { code: 'MEMORY_REVIEW_FAILED', message: 'Memory review did not complete.' } }
    const controller = new AbortController()
    this.active = controller
    if (this.stopped || generation !== this.generation || !this.settings().enabled) controller.abort()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs)])
    const assembler = new BlockAssembler()
    let review: Awaited<ReturnType<typeof openReviewLog>> | undefined
    try {
      const call = await this.ctx.llm.prepareCall(
        { provider: route.provider, model: route.model, maxTokens: config.maxOutputTokens },
        signal,
        (controls, model) => {
          const efforts = model.reasoning?.efforts ?? []
          if (efforts.length === 0) return controls
          const capIndex = Math.max(0, efforts.findIndex(item => item.id === 'low'))
          const routeIndex = route.reasoningEffort === undefined
            ? -1 : efforts.findIndex(item => item.id === route.reasoningEffort)
          const effort = efforts[routeIndex >= 0 ? Math.min(routeIndex, capIndex) : capIndex]?.id
          return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
        },
      )
      review = await openReviewLog(this.ctx.sessions, this.ctx.sessionPersistence, session, call.config, extractionInstructions, input)
      this.reviewSessions.add(review.session)
      await this.ctx.sessions.flush(review.session)
      signal.throwIfAborted()
      for await (const chunk of call.stream({ ...call.config, system: extractionInstructions,
        messages: input, sessionId: review.session.id, signal })) {
        signal.throwIfAborted()
        stream.push({ time: Date.now(), chunk })
        assembler.push(chunk)
      }
      signal.throwIfAborted()
      if (assembler.finish.kind !== 'stop') {
        if (assembler.finish.kind === 'max-tokens') reason = { kind: 'max-tokens' }
        throw new Error(`Memory extraction stopped with ${assembler.finish.kind}; no memories were saved. Retry with a higher output budget or another model.`)
      }
      review.session.append('assistant/message', { turn: 1, step: 1,
        message: assembler.message({ provider: route.provider, model: route.model }), stream: [...stream.snapshot()],
        ...assembler.usage === undefined ? {} : { usage: assembler.usage } }, { surfaceOp: 'append' })
      modelSettled = true
      await this.ctx.sessions.flush(review.session)
      const output = assembler.blocks().filter(block => block.type === 'text').map(block => block.text).join('')
      const counts = newReviewCounts()
      let candidates: ReturnType<typeof parseCandidates>
      try {
        candidates = parseCandidates(output, config.maxEntryCharacters, config.maxEntries,
          config.minMemoryValue, config.maxExtractionEntries, evidence.sources, counts)
      } catch (error) {
        await this.write(async () => {
          signal.throwIfAborted()
          if (generation !== this.generation || !this.settings().enabled) return
          const state = this.domain.global.get()
          await this.domain.global.set({ ...state, lastReview: { ...counts, at: Date.now() } })
        })
        throw error
      }
      const committed = await this.write(async () => {
        signal.throwIfAborted()
        if (generation !== this.generation || !this.settings().enabled || (automatic && !this.settings().autoExtract)) return false
        const state = this.domain.global.get()
        let entries = state.entries
        const layers = state.layers ?? emptyLayers()
        const archives = [...layers.archives]
        const deleted = new Set(state.deleted)
        for (const candidate of candidates) {
          const target = candidate.scope === 'shared' ? '' : workspace
          const { content } = candidate
          const key = memoryId(target, content)
          if (containsCredential(content) || deleted.has(key)) { counts.protected++; continue }
          const replaced = candidate.replaces.map(value => evidence.supplied.find(item => item.id === value))
          if (replaced.some(item => item === undefined || (item.source === 'manual' && item.sourceSession === null)
            || item.workspace !== target)) { counts.protected++; continue }
          const replacedIds = new Set(candidate.replaces)
          const previous = entries.filter(item => replacedIds.has(item.id))
          if (previous.length !== replacedIds.size || previous.some(item => item.workspace !== target
            || (item.source === 'manual' && item.sourceSession === null))) { counts.protected++; continue }
          const sources = candidate.proof?.sources ?? []
          const latest = [...sources].sort((a, b) => Number(b.kind === 'user') - Number(a.kind === 'user') || b.time - a.time)[0]
          const stated = candidate.proof?.occurredOn
          const date = stated ?? (latest === undefined ? null : localDay(latest.time, config.timeZone))
          if (previous.some((item) => {
            const previousDate = item.detail?.occurredOn
            return previousDate != null && (date === null || date < previousDate)
          })) { counts.protected++; continue }
          if (previous.length === 0 && archives.some(item => memoryId(item.entry.workspace, item.entry.content) === key)) {
            counts.protected++
            continue
          }
          const duplicate = entries.find(item => memoryId(item.workspace, item.content) === key)
          if (duplicate !== undefined && previous.every(item => item.id === duplicate.id)) { counts.duplicate++; continue }
          const retained = entries.filter(item => !replacedIds.has(item.id) && item.id !== duplicate?.id)
          if (retained.length >= config.maxEntries) { counts.limit++; continue }
          const now = Date.now()
          const saved: MemoryEntry = duplicate ?? {
            id: randomUUID() as MemoryId, workspace: target, content, updatedAt: now,
            source: automatic ? 'automatic' : 'manual', sourceSession: session.id, sourceSeq: throughSeq,
            detail: {
              title: memoryTitle(content), domain: candidate.domain ?? classify(content), priority: candidate.value, revision: 1,
              recordedAt: now, occurredOn: date, dateBasis: stated !== undefined ? 'stated' : date === null ? null : 'event',
              evidence: sources.map((source) => {
                const original = target && source.kind === 'user' ? evidence.sources.find(row => row.seq === source.seq) : undefined
                const excerpt = original && !original.truncated && !containsCredential(original.text) ? original.text.trim().slice(0, 240) : ''
                return { ...source, sessionId: session.id, workspace, ...(excerpt ? { excerpt } : {}) }
              }),
              knowledge: candidate.proof?.knowledge ?? [],
            },
          }
          for (const old of previous) {
            if (old.id !== saved.id) archives.push({ entry: old, reason: 'superseded', at: now, target: saved.id })
          }
          entries = [...retained, saved]
          counts.saved++
        }
        await this.domain.global.set({ ...state, entries, lastReview: { ...counts, at: Date.now() }, deleted: [...deleted],
          ...archives.length === layers.archives.length ? {} : { layers: { ...layers, archives, undo: undefined } },
          cursors: { ...state.cursors, [session.id]: Math.max(state.cursors[session.id] ?? -1, throughSeq) } })
        return true
      })
      if (!committed) {
        controller.abort()
        signal.throwIfAborted()
      }
      this.clearIdleTimer(session.id)
      this.backoffs.delete(session.id)
      this.error = null
      void this.syncIndex()
      reason = { kind: 'completed' }
    } catch (error) {
      if (reason.kind !== 'max-tokens') reason = { kind: 'error', error: {
        code: controller.signal.aborted ? 'MEMORY_REVIEW_CANCELLED' : 'MEMORY_REVIEW_FAILED',
        message: error instanceof Error ? error.message : String(error),
      } }
      if (!controller.signal.aborted) {
        if (automatic && config.failureBackoffMs > 0) {
          const failures = (this.backoffs.get(session.id)?.failures ?? 0) + 1
          const delay = Math.min(config.failureBackoffMs * 30, config.failureBackoffMs * 2 ** (failures - 1))
          this.backoffs.set(session.id, { failures, retryAfter: Date.now() + delay })
        }
        this.error = 'Memory extraction failed. Check the model connection and retry.'
        throw error
      }
    } finally {
      try {
        if (review !== undefined) {
          if (!modelSettled) review.session.append('assistant/attempt', { turn: 1, step: 1, stream: [...stream.snapshot()] })
          review.session.append('step/end', { turn: 1, step: 1 })
          review.session.append('turn/end', { turn: 1, reason })
          await this.ctx.sessions.flush(review.session)
        }
      } finally {
        try { await review?.dispose() }
        finally { if (this.active === controller) this.active = undefined }
      }
    }
  }
}

export default LocalMemory
