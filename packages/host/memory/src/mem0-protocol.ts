/** Validated messages exchanged with the local Mem0 indexing worker. @module */
import { z } from 'zod'

const indexedEntry = z.object({ id: z.string(), workspace: z.string(), content: z.string(), updatedAt: z.number() })

/** Worker configuration contains local paths and model identity, never credentials. */
export const mem0WorkerOptions = z.object({ directory: z.string(), model: z.string(), maxEntries: z.number().int().positive() })

/** Requests serialize reconciliation and retrieval in the worker. */
export const mem0Request = z.discriminatedUnion('kind', [
  z.object({ id: z.number().int(), kind: z.literal('sync'), entries: z.array(indexedEntry), reset: z.boolean() }),
  z.object({ id: z.number().int(), kind: z.literal('search'), workspace: z.string(), query: z.string(), limit: z.number().int().positive(), threshold: z.number().min(0).max(1) }),
  z.object({ id: z.number().int(), kind: z.literal('close') }),
  z.object({ id: z.number().int(), kind: z.literal('embedded'), values: z.array(z.number()).optional() }),
])

/** Responses report committed index size or scoped ranked identities. */
export const mem0Response = z.discriminatedUnion('kind', [
  z.object({ id: z.number().int(), kind: z.literal('synced'), count: z.number().int().nonnegative() }),
  z.object({ id: z.number().int(), kind: z.literal('matches'), ids: z.array(z.string()) }),
  z.object({ id: z.number().int(), kind: z.literal('closed') }),
  z.object({ id: z.number().int(), kind: z.literal('embed'), text: z.string() }),
  z.object({ id: z.number().int(), kind: z.literal('error'), message: z.string() }),
])

/** A worker request after validation. */
export type Mem0Request = z.infer<typeof mem0Request>
/** A worker response after validation. */
export type Mem0Response = z.infer<typeof mem0Response>
