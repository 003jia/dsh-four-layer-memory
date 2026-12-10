/** Lifecycle-owned worker for the rebuildable local Mem0 index. @module */
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import type { FeatureExtractionPipeline } from '@huggingface/transformers'
import type { MemoryEntry, Mem0Snapshot } from './types.ts'
import { mem0Response, type Mem0Response } from './mem0-protocol.ts'

/** Local index deployment choices. */
export interface Mem0Options {
  directory: string
  model: string
  maxEntries: number
  timeoutMs: number
  limit: number
  threshold: number
}

/** One serialized request to the worker. */
type Operation = { kind: 'sync'; entries: readonly MemoryEntry[]; reset: boolean }
  | { kind: 'search'; workspace: string; query: string; limit: number; threshold: number }
  | { kind: 'close' }

/** Mem0 never owns the canonical facts; reconciliation can recover a partial index write. */
export class Mem0Index {
  private worker: Worker | undefined
  private nextId = 0
  private work: Promise<unknown> = Promise.resolve()
  private stopped = false
  private extractor: Promise<FeatureExtractionPipeline> | undefined
  private embeddingWork: Promise<unknown> = Promise.resolve()
  private pending = new Map<number, { resolve: (response: Mem0Response) => void; reject: (error: Error) => void }>()
  private current: Mem0Snapshot = { enabled: true, status: 'idle', indexed: 0, error: null }

  /** @param options - validated local model, storage and retrieval settings. */
  constructor(private readonly options: Mem0Options) {}

  /**
   * Read actual worker readiness independently of the preference.
   * @returns current worker outcome; enabling alone does not imply readiness.
   */
  snapshot(): Mem0Snapshot { return { ...this.current } }

  /**
   * Reconcile the derived index against the committed facts, including deletions.
   * @param entries - canonical facts at the time of the request.
   * @param reset - delete this index before rebuilding; canonical facts remain intact.
   * @returns once reconciliation commits.
   */
  async sync(entries: readonly MemoryEntry[], reset = false): Promise<void> {
    const result = await this.request({ kind: 'sync', entries: [...entries], reset })
    if (result.kind !== 'synced') throw new Error('Unexpected Mem0 reconciliation response.')
    this.current = { enabled: true, status: 'ready', indexed: result.count, error: null }
  }

  /**
   * Retrieve identities in semantic rank order without crossing project scope.
   * @param workspace - exact current project path.
   * @param query - current direct user text.
   * @returns ranked canonical memory identities.
   */
  async search(workspace: string, query: string): Promise<string[]> {
    if (query.trim() === '') return []
    const result = await this.request({ kind: 'search', workspace, query, limit: this.options.limit, threshold: this.options.threshold })
    if (result.kind !== 'matches') throw new Error('Unexpected Mem0 retrieval response.')
    return result.ids
  }

  /** Terminate the database worker, drain local inference and dispose the embedding pipeline. */
  async close(): Promise<void> {
    this.stopped = true
    const worker = this.worker
    this.worker = undefined
    this.rejectPending(new Error('Mem0 index is stopping.'))
    if (worker !== undefined) await worker.terminate()
    await this.work
    await this.embeddingWork
    if (this.extractor !== undefined) await (await this.extractor).dispose()
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }

  private start(): Worker {
    if (this.worker !== undefined) return this.worker
    const worker = new Worker(new URL('./mem0-worker.js', import.meta.url), {
      workerData: this.options, env: { ...process.env, MEM0_TELEMETRY: 'false' }, execArgv: [],
    })
    this.worker = worker
    worker.on('message', (value: unknown) => {
      const response = mem0Response.safeParse(value)
      if (!response.success) { this.rejectPending(new Error('Invalid Mem0 worker response.')); return }
      if (response.data.kind === 'embed') {
        const request = response.data
        const operation = this.embeddingWork.then(async () => {
          if (this.stopped || this.worker !== worker) return
          try {
            const values = await this.embed(request.text)
            if (this.worker === worker) worker.postMessage({ kind: 'embedded', id: request.id, values })
          } catch (_error) {
            if (this.worker === worker) worker.postMessage({ kind: 'embedded', id: request.id })
          }
        })
        this.embeddingWork = operation.then(() => undefined, () => undefined)
        return
      }
      const item = this.pending.get(response.data.id)
      this.pending.delete(response.data.id)
      if (response.data.kind === 'error') item?.reject(new Error(response.data.message))
      else item?.resolve(response.data)
    })
    worker.on('error', () => {
      if (this.worker === worker) this.rejectPending(new Error('The local Mem0 worker could not start. Check its installed dependencies.'))
    })
    worker.on('exit', () => {
      if (this.worker !== worker) return
      this.worker = undefined
      this.rejectPending(new Error('The local Mem0 worker stopped. Retry indexing.'))
    })
    return worker
  }

  private async embed(text: string): Promise<number[]> {
    if (this.extractor === undefined) {
      const { pipeline } = await import('@huggingface/transformers')
      // Narrow the task-specific overload; the all-task union exceeds TypeScript's limit.
      const localPipeline = pipeline as (task: 'feature-extraction', model: string,
        options: { dtype: 'q8'; device: 'cpu'; cache_dir: string }) => Promise<FeatureExtractionPipeline>
      this.extractor = localPipeline('feature-extraction', this.options.model,
        { dtype: 'q8', device: 'cpu', cache_dir: join(this.options.directory, 'models') })
      try { await this.extractor }
      catch (error) { this.extractor = undefined; throw error }
    }
    const output = await (await this.extractor)(text, { pooling: 'mean', normalize: true })
    const values: unknown = output.data
    if (!(values instanceof Float32Array)) throw new Error('The embedding model must return floating-point vectors.')
    return [...values]
  }

  private request(operation: Operation): Promise<Mem0Response> {
    const result = this.work.then(async () => {
      if (this.stopped && operation.kind !== 'close') throw new Error('Mem0 index is stopping.')
      if (operation.kind === 'sync') this.current = { ...this.current, status: 'indexing', error: null }
      const worker = this.start()
      const id = ++this.nextId
      const timer = setTimeout(() => {
        this.rejectPending(new Error('Local Mem0 indexing timed out. Retry from Memory settings.'))
        if (this.worker === worker) this.worker = undefined
        void worker.terminate()
      }, this.options.timeoutMs)
      try {
        return await new Promise<Mem0Response>((resolve, reject) => {
          this.pending.set(id, { resolve, reject })
          worker.postMessage({ ...operation, id })
        })
      } finally { clearTimeout(timer) }
    }).then((result) => {
      this.current = { ...this.current, status: 'ready', error: null }
      return result
    }).catch((error: unknown) => {
      this.current = { ...this.current, status: 'failed', error: error instanceof Error ? error.message : 'Local Mem0 indexing failed.' }
      throw error
    })
    this.work = result.then(() => undefined, () => undefined)
    return result
  }
}
