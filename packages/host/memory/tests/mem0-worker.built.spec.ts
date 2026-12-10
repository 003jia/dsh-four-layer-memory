/** Real Mem0, SQLite and multilingual embeddings through the published worker. */
import { Worker } from 'node:worker_threads'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { mem0Response, type Mem0Response } from '../src/mem0-protocol.ts'
import { pipeline } from '@huggingface/transformers'
import type { FeatureExtractionPipeline } from '@huggingface/transformers'

const cache = process.env.DSH_MEM0_TEST_MODEL_CACHE
let directory: string | undefined
let worker: Worker | undefined
let sequence = 0
let extractor: FeatureExtractionPipeline | undefined

afterEach(async () => {
  if (worker !== undefined) await worker.terminate()
  worker = undefined
  await extractor?.dispose()
  extractor = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
})

function start(): Worker {
  worker = new Worker(new URL('../lib/mem0-worker.js', import.meta.url), {
    workerData: { directory, model: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2', maxEntries: 500 },
    env: { ...process.env, MEM0_TELEMETRY: 'false' }, execArgv: [],
  })
  const current = worker
  current.on('message', (value: unknown) => {
    const request = mem0Response.parse(value)
    if (request.kind !== 'embed') return
    void (async () => {
      if (extractor === undefined) throw new Error('Test model is not loaded.')
      const output = await extractor(request.text, { pooling: 'mean', normalize: true })
      const values: unknown = output.data
      if (!(values instanceof Float32Array)) throw new Error('Invalid test embedding.')
      current.postMessage({ kind: 'embedded', id: request.id, values: [...values] })
    })().catch(() => { current.postMessage({ kind: 'embedded', id: request.id }) })
  })
  return worker
}

async function call(input: object): Promise<Mem0Response> {
  const current = worker
  if (current === undefined) throw new Error('Test worker is not running.')
  const id = ++sequence
  return await new Promise<Mem0Response>((resolve, reject) => {
    const timeout = setTimeout(() => { cleanup(); reject(new Error('Test worker timed out.')) }, 30000)
    const cleanup = () => { clearTimeout(timeout); current.off('message', message); current.off('error', error) }
    const message = (value: unknown) => {
      const response = mem0Response.parse(value)
      if (response.kind === 'embed') return
      if (response.id !== id) return
      cleanup()
      if (response.kind === 'error') reject(new Error(response.message))
      else resolve(response)
    }
    const error = (failure: Error) => { cleanup(); reject(failure) }
    current.on('message', message); current.on('error', error)
    current.postMessage({ ...input, id })
  })
}

it.skipIf(cache === undefined)('recalls Chinese paraphrases, isolates projects and reconciles edits after a restart', { timeout: 60000 }, async () => {
  directory = await mkdtemp(join(tmpdir(), 'dsh-mem0-'))
  await cp(cache!, join(directory, 'models'), { recursive: true })
  const localPipeline = pipeline as (task: 'feature-extraction', model: string,
    options: { dtype: 'q8'; device: 'cpu'; cache_dir: string }) => Promise<FeatureExtractionPipeline>
  extractor = await localPipeline('feature-extraction', 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
    { dtype: 'q8', device: 'cpu', cache_dir: join(directory, 'models') })
  const entries = [
    { id: 'orders', workspace: '/a', content: '项目数据库使用 PostgreSQL，保存订单和用户信息。', updatedAt: 1 },
    { id: 'other', workspace: '/b', content: '另一个项目使用 MySQL 存储客户订单。', updatedAt: 1 },
    { id: 'language', workspace: '', content: '用户希望用简短中文回复。', updatedAt: 1 },
  ]
  start()
  expect(await call({ kind: 'sync', entries, reset: false })).toMatchObject({ kind: 'synced', count: 3 })
  const first = await call({ kind: 'search', workspace: '/a', query: '业务数据放在哪种关系型存储里？', limit: 10, threshold: 0.25 })
  expect(first).toMatchObject({ kind: 'matches', ids: ['orders'] })
  await call({ kind: 'close' })
  await worker!.terminate()
  start()
  expect(await call({ kind: 'search', workspace: '/a', query: '订单信息保存在什么地方？', limit: 10, threshold: 0.25 }))
    .toMatchObject({ kind: 'matches', ids: ['orders'] })
  expect(await call({ kind: 'sync', entries: entries.slice(1), reset: false })).toMatchObject({ count: 2 })
  expect(await call({ kind: 'search', workspace: '/a', query: '订单数据库', limit: 10, threshold: 0 }))
    .toMatchObject({ kind: 'matches', ids: ['language'] })
  await call({ kind: 'close' })
})
