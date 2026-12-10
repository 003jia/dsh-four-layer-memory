/** Durable memory records and extraction cursors over the configured domain backend. @module */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DreamReport, MemoryDomain, MemoryEntry, MemoryId } from './types.ts'

const id = z.string().transform(value => value as MemoryId)
const sessionId = z.string().transform(value => value as SessionId)
const instant = z.number().int().nonnegative().max(8.64e15)
const domain = z.enum(['development', 'research', 'documents', 'media', 'communication', 'general']) satisfies z.ZodType<MemoryDomain>
const entry = z.object({
  id,
  workspace: z.string(), content: z.string(), updatedAt: z.number(),
  source: z.enum(['manual', 'automatic']), sourceSession: sessionId.nullable(), sourceSeq: z.number().int(),
  detail: z.object({
    title: z.string(), domain, priority: z.number().int().min(1).max(5), revision: z.number().int().positive(),
    recordedAt: instant, occurredOn: z.string().nullable(), dateBasis: z.enum(['event', 'stated']).nullable(),
    evidence: z.array(z.object({
      sessionId, workspace: z.string(), seq: z.number().int().nonnegative(), time: instant, kind: z.enum(['user', 'code', 'knowledge', 'artifact']),
      excerpt: z.string().max(240).optional(),
    })),
    knowledge: z.array(z.object({
      collection: z.object({ id: z.string(), name: z.string() }), documentId: z.string(), path: z.string(), revision: z.string(),
    })),
  }).optional(),
}) satisfies z.ZodType<MemoryEntry>

const report = z.object({
  id: z.string(), workspace: z.string(), createdAt: instant, undoneAt: instant.optional(),
  actions: z.array(z.object({
    kind: z.enum(['correct', 'review', 'promote', 'archive', 'merge', 'link']), id: z.string(), title: z.string(), target: z.string().optional(),
  })),
}) satisfies z.ZodType<DreamReport>

const pins = z.record(z.string(), instant)
const links = z.record(z.string(), z.array(z.string()))
const layers = z.object({
  archives: z.array(z.object({
    entry, reason: z.enum(['archive', 'merge', 'superseded']), at: instant, target: id.optional(),
  })),
  pins, links,
  uses: z.array(z.object({ scene: z.string(), receipt: z.string(), at: instant })),
  cited: z.record(z.string(), instant),
  presented: z.record(z.string(), instant).optional(),
  lastDream: report.optional(),
  undo: z.object({
    digest: z.string(), entries: z.array(entry), removedFromArchive: z.array(id), pins, links,
  }).optional(),
  scheduled: z.boolean().optional(),
  scheduledWorkspace: z.string().optional(),
  scheduledDay: z.string().optional(),
  scheduledPreview: report.optional(),
})

/** Additive fields keep the released v1 file readable without changing legacy facts. */
const stateSchema = z.object({
  entries: z.array(entry),
  cursors: z.record(z.string(), z.number().int()),
  deleted: z.array(z.string()),
  lastReview: z.object({
    at: instant, proposed: z.number().int().nonnegative(), saved: z.number().int().nonnegative(),
    duplicate: z.number().int().nonnegative(), lowValue: z.number().int().nonnegative(), invalid: z.number().int().nonnegative(),
    unsupported: z.number().int().nonnegative(), protected: z.number().int().nonnegative(), limit: z.number().int().nonnegative(),
  }).optional(),
  layers: layers.optional(),
})

export type MemoryState = z.infer<typeof stateSchema>
export type LayerState = z.infer<typeof layers>

/** @returns empty local projections and maintenance state. */
export function emptyLayers(): LayerState {
  return { archives: [], pins: {}, links: {}, uses: [], cited: {} }
}

/** Local memory state; cursors and facts commit in the same durable write. */
const initialMemoryState: MemoryState = {
  entries: [], cursors: {}, deleted: [],
}

/** Durable facts, deletion tombstones, and extraction cursors. */
export const memoryDomain = defineDomain({
  name: 'memory', version: 1, tables: {},
  global: {
    schema: stateSchema,
    initial: initialMemoryState,
  },
})

/**
 * Derive a stable content identity for duplicate and deletion suppression.
 * @param workspace - project path, or an empty string for shared memory.
 * @param content - saved fact.
 * @returns branded digest independent of capitalization and whitespace.
 */
export function memoryId(workspace: string, content: string): MemoryId {
  return createHash('sha256').update(JSON.stringify([workspace, content.trim().replace(/\s+/g, ' ').toLowerCase()])).digest('hex') as MemoryId
}

/**
 * Detect common credential payloads before they enter saved memory.
 * @param content - candidate fact.
 * @returns whether the candidate contains a credential marker or private key.
 */
export function containsCredential(content: string): boolean {
  const privateKey = /-----BEGIN .*PRIVATE KEY-----/.test(content)
  const token = /\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[-A-Za-z0-9_]{12,}/.test(content)
  const marker = /(?:api[_ -]?key|password|access[_ -]?token|密码|密钥|验证码)\s*[:：=]/i.test(content)
  return privateKey || token || marker
}
