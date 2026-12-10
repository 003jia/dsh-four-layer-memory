/** Mem0 OSS and SQLite run in a worker; the Host supplies local embedding vectors. @module */
import { parentPort, workerData } from 'node:worker_threads'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Memory } from 'mem0ai/oss'
import { mem0Request, mem0WorkerOptions, type Mem0Request, type Mem0Response } from './mem0-protocol.ts'

const options = mem0WorkerOptions.parse(workerData)
const port = parentPort
if (port === null) throw new Error('Mem0 must run in its owning worker.')
const send = port.postMessage.bind(port)
const owner = 'dsh-memory'
const modelKey = createHash('sha256').update(options.model).digest('hex').slice(0, 16)
await mkdir(options.directory, { recursive: true, mode: 0o700 })
let memory: Memory | undefined
let nextEmbedding = 0
const embeddings = new Map<number, { resolve: (values: number[]) => void; reject: (error: Error) => void }>()

async function embed(text: string): Promise<number[]> {
  const id = ++nextEmbedding
  return await new Promise<number[]>((resolve, reject) => {
    embeddings.set(id, { resolve, reject })
    send({ kind: 'embed', id, text } satisfies Mem0Response)
  })
}

function engine(): Memory {
  memory ??= new Memory({
    embedder: { provider: 'langchain', config: { model: {
      embedQuery: embed,
      embedDocuments: async (texts: string[]) => {
        const vectors: number[][] = []
        for (const text of texts) vectors.push(await embed(text))
        return vectors
      },
    } } },
    vectorStore: { provider: 'memory', config: { dbPath: join(options.directory, `vectors-${modelKey}.db`) } },
    // DSH owns extraction, corrections, tombstones and author protection.
    // Every insertion below supplies already validated facts with infer:false.
    llm: { provider: 'langchain', config: { model: {
      invoke: () => { throw new Error('Memory extraction is owned by DSH; Mem0 indexes validated facts only.') },
    } } },
    disableHistory: true,
  })
  return memory
}

async function run(request: Exclude<Mem0Request, { kind: 'embedded' }>): Promise<Mem0Response> {
  if (request.kind === 'close') {
    return { id: request.id, kind: 'closed' }
  }
  const sdk = engine()
  if (request.kind === 'sync') {
    if (request.entries.length > options.maxEntries) throw new Error('Mem0 index exceeds the configured memory limit.')
    if (request.reset) await sdk.deleteAll({ userId: owner })
    const existing = await sdk.getAll({ filters: { user_id: owner }, topK: options.maxEntries + 1 })
    const wanted = new Map(request.entries.map(entry => [entry.id, entry]))
    const indexed = new Set<string>()
    for (const item of existing.results) {
      const id: unknown = item.metadata?.dshId
      const entry = typeof id === 'string' ? wanted.get(id) : undefined
      if (entry === undefined || item.memory !== entry.content || item.metadata?.workspace !== entry.workspace || indexed.has(entry.id)) {
        await sdk.delete(item.id)
      } else indexed.add(entry.id)
    }
    for (const entry of request.entries) {
      if (indexed.has(entry.id)) continue
      const saved = await sdk.add(entry.content, { userId: owner, infer: false,
        metadata: { dshId: entry.id, workspace: entry.workspace, savedAt: entry.updatedAt } })
      if (saved.results.length !== 1) throw new Error('Mem0 did not persist the supplied fact.')
    }
    return { id: request.id, kind: 'synced', count: request.entries.length }
  }
  const matches = await sdk.search(request.query, { topK: request.limit, threshold: request.threshold,
    filters: { user_id: owner, OR: [{ workspace: '' }, { workspace: request.workspace }] } })
  const ids: string[] = []
  for (const match of matches.results) {
    const id: unknown = match.metadata?.dshId
    if (typeof id === 'string' && !ids.includes(id)) ids.push(id)
  }
  return { id: request.id, kind: 'matches', ids }
}

let work = Promise.resolve()
port.on('message', (value: unknown) => {
  const parsed = mem0Request.safeParse(value)
  if (!parsed.success) { port.close(); return }
  const request = parsed.data
  if (request.kind === 'embedded') {
    const pending = embeddings.get(request.id)
    embeddings.delete(request.id)
    if (request.values === undefined) pending?.reject(new Error('The local embedding model is unavailable.'))
    else pending?.resolve(request.values)
    return
  }
  work = work.then(async () => {
    try { port.postMessage(await run(request)) }
    catch (error) {
      // Paths, model names and secrets from upstream errors stay in the worker.
      port.postMessage({ id: request.id, kind: 'error', message: error instanceof Error && error.message === 'Mem0 did not persist the supplied fact.'
        ? error.message : 'The local Mem0 index or embedding model is unavailable. Retry indexing from Memory settings.' } satisfies Mem0Response)
    }
  })
})
