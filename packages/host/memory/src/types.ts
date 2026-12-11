/** Wire values for local user and project memory. @module */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { Message, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Identity that survives edits to a saved memory. */
export type MemoryId = Branded<'MemoryId'>

/** Domain identifiers shared with the capability catalog. */
export type MemoryDomain = 'development' | 'research' | 'documents' | 'media' | 'communication' | 'general'

/** A source event whose content remains in the native Session log. */
export interface MemoryEvidence {
  sessionId: SessionId
  workspace: string
  seq: number
  time: number
  kind: 'user' | 'code' | 'knowledge' | 'artifact'
  /** Short local excerpt retained with a project fact. Shared facts omit it. */
  excerpt?: string | undefined
}

/** Verified knowledge pointer captured from the existing knowledge_reference tool. */
export interface MemoryKnowledge {
  collection: { id: string; name: string }
  documentId: string
  path: string
  revision: string
}

/** Additive metadata. Legacy entries have no claimed event date or evidence location. */
export interface MemoryDetail {
  title: string
  domain: MemoryDomain
  priority: number
  revision: number
  recordedAt: number
  occurredOn: string | null
  dateBasis: 'event' | 'stated' | null
  evidence: MemoryEvidence[]
  knowledge: MemoryKnowledge[]
}

/** The existing settings and persona projection of a saved fact. */
export interface MemoryListEntry {
  id: MemoryId
  workspace: string
  content: string
  updatedAt: number
  source: 'manual' | 'automatic'
  sourceSession: SessionId | null
  sourceSeq: number
}

/** A saved fact; an empty workspace denotes an explicitly shared user memory. */
export interface MemoryEntry extends MemoryListEntry {
  detail?: MemoryDetail | undefined
}

/** A projected scene. Its text is assembled from the current referenced memories. */
export interface MemoryScene {
  id: string
  workspace: string
  domain: MemoryDomain
  title: string
  created: number
  updated: number
  heat: number
  lastCitedAt: number | null
  pinnedAt: number | null
  recordIds: MemoryId[]
  related: string[]
}

/** Typed, content-free audit rows for one maintenance preview or committed batch. */
export interface DreamAction {
  kind: 'correct' | 'review' | 'promote' | 'archive' | 'merge' | 'link'
  id: string
  title: string
  target?: string | undefined
}

/** A server-owned maintenance preview or receipt. */
export interface DreamReport {
  id: string
  workspace: string
  createdAt: number
  actions: DreamAction[]
  undoneAt?: number | undefined
}

/** Settings projection for the optional layered section. */
export interface MemoryLayersSnapshot {
  lastReview?: MemorySnapshot['lastReview']
  entries: MemoryEntry[]
  scenes: MemoryScene[]
  archives: { entry: MemoryEntry; reason: 'archive' | 'merge' | 'superseded'; at: number; target?: MemoryId | undefined }[]
  lastDream: DreamReport | null
  canUndo: boolean
  scheduled: boolean
  scheduledWorkspace: string
  timeZone: string
  scheduledPreview: DreamReport | null
}

/** A bounded L0 read returned only to the settings page. */
export interface MemorySourceView {
  evidence: MemoryEvidence
  text: string
  origin?: 'saved' | undefined
}

/** Content-free counts for the last committed extraction. */
export interface MemoryReviewCounts {
  proposed: number
  saved: number
  duplicate: number
  lowValue: number
  invalid: number
  unsupported: number
  protected: number
  limit: number
}

/** Settings and durable memories visible to a trusted local settings client. */
export interface MemorySnapshot {
  /** Selected portable memory / knowledge retrieval mode. */
  fusionEnabled?: boolean
  fusionStatus?: { entries: number; characters: number; p0: number; p1: number; p2: number; daily: number; weekly: number; monthly: number; obsidian: boolean }
  enabled: boolean
  autoExtract: boolean
  /** Completed human turns required for an automatic summary batch. */
  autoExtractTurns: number
  entries: MemoryListEntry[]
  extracting: boolean
  error: string | null
  lastReview?: (MemoryReviewCounts & { at: number }) | undefined
  mem0: Mem0Snapshot
}

/** Real local index readiness, distinct from the configured preference. */
export interface Mem0Snapshot {
  enabled: boolean
  status: 'idle' | 'indexing' | 'ready' | 'failed'
  indexed: number
  error: string | null
}

/** Exact auxiliary request, recorded before dispatch to the selected model. */
export interface MemoryExtractionRequest {
  provider: string
  model: string
  system: string
  messages: Message[]
  maxTokens: number
  throughSeq: number
}

/** Retained payload type for reading extraction outcomes written by older plugins. */
export interface MemoryExtractionResult {
  requestSeq: number
  status: 'saved' | 'cancelled' | 'failed'
  count: number
  usage?: TokenUsage
}
