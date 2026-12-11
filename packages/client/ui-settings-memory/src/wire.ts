/** Versioned private Memory settings contract, shared by Host and browser. @module */
import { z } from 'zod'
import type { RemoteResult, TypertRemoteContribution, TypertRemoteNamespace } from '@deepseek-ai/dsh-typert-protocol'
import type { DreamReport, MemoryId, MemoryLayersSnapshot, MemorySnapshot, MemorySourceView } from '@deepseek-ai/dsh-host-memory/types'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'

export const packageName = '@deepseek-ai/dsh-client-ui-settings-memory'
export const inspectRequest = z.object({}).strict()
export const scopeRequest = z.object({ workspace: z.string().max(4096) }).strict()
export const scheduleRequest = scopeRequest.extend({ enabled: z.boolean() })
export const batchRequest = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
const memoryId = z.string().min(1).max(128).transform(value => value as MemoryId)
export const entryRequest = z.object({ id: memoryId }).strict()
export const sourceRequest = entryRequest.extend({ seq: z.number().int().nonnegative() })
export const preferencesRequest = z.object({ enabled: z.boolean(), automatic: z.boolean() }).strict()
export const saveRequest = scopeRequest.extend({ id: memoryId.nullable(), content: z.string() })
export const extractRequest = z.object({
  sessionId: z.string().min(1).transform(value => value as SessionId),
}).strict()
export const mem0Request = z.object({ enabled: z.boolean() }).strict()

export const memoryLayersContribution: TypertRemoteContribution = {
  package: packageName,
  descriptors: [
    { method: 'snapshot', schema: inspectRequest },
    { method: 'preferences', schema: preferencesRequest },
    { method: 'save', schema: saveRequest },
    { method: 'deleteEntry', schema: entryRequest },
    { method: 'extract', schema: extractRequest },
    { method: 'fusionPreferences', schema: mem0Request },
    { method: 'mem0Preferences', schema: mem0Request },
    { method: 'prepareMem0', schema: inspectRequest },
    { method: 'inspect', schema: inspectRequest },
    { method: 'source', schema: sourceRequest },
    { method: 'preview', schema: scopeRequest },
    { method: 'applyBatch', schema: batchRequest },
    { method: 'undoBatch', schema: batchRequest },
    { method: 'schedule', schema: scheduleRequest },
  ].map(({ method, schema }) => ({
    id: packageName + '#memoryLayers/' + method, service: 'memoryLayers', namespace: 'memoryLayers', method,
    invocation: { kind: 'direct' as const },
    parameters: [{ name: 'request', wire: 'request', source: 'json' as const,
      codec: { mode: 'strict' as const, typeSymbol: packageName + '#' + method + 'Request', create: () => schema } }],
    result: { mode: 'src-json' as const },
  })),
}

type Result<T> = Promise<RemoteResult<T>>
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteMap {
    'memory/snapshot': () => Result<MemorySnapshot>
    'memory/preferences': (enabled: boolean, automatic: boolean) => Result<MemorySnapshot>
    'memory/save': (id: MemoryId | null, workspace: string, content: string) => Result<MemorySnapshot>
    'memory/deleteEntry': (id: MemoryId) => Result<MemorySnapshot>
    'memory/extract': (sessionId: SessionId) => Result<MemorySnapshot>
    'memory/mem0Preferences': (enabled: boolean) => Result<MemorySnapshot>
    'memory/prepareMem0': () => Result<MemorySnapshot>
    'memoryLayers/snapshot': (request: z.input<typeof inspectRequest>) => Result<MemorySnapshot>
    'memoryLayers/preferences': (request: z.input<typeof preferencesRequest>) => Result<MemorySnapshot>
    'memoryLayers/save': (request: z.input<typeof saveRequest>) => Result<MemorySnapshot>
    'memoryLayers/deleteEntry': (request: z.input<typeof entryRequest>) => Result<MemorySnapshot>
    'memoryLayers/extract': (request: z.input<typeof extractRequest>) => Result<MemorySnapshot>
    'memoryLayers/fusionPreferences': (request: z.input<typeof mem0Request>) => Result<MemorySnapshot>
    'memoryLayers/mem0Preferences': (request: z.input<typeof mem0Request>) => Result<MemorySnapshot>
    'memoryLayers/prepareMem0': (request: z.input<typeof inspectRequest>) => Result<MemorySnapshot>
    'memoryLayers/inspect': (request: z.input<typeof inspectRequest>) => Result<MemoryLayersSnapshot>
    'memoryLayers/source': (request: z.input<typeof sourceRequest>) => Result<MemorySourceView>
    'memoryLayers/preview': (request: z.input<typeof scopeRequest>) => Result<DreamReport>
    'memoryLayers/applyBatch': (request: z.input<typeof batchRequest>) => Result<MemoryLayersSnapshot>
    'memoryLayers/undoBatch': (request: z.input<typeof batchRequest>) => Result<MemoryLayersSnapshot>
    'memoryLayers/schedule': (request: z.input<typeof scheduleRequest>) => Result<MemoryLayersSnapshot>
  }
  interface TypertRemoteNamespaceMap {
    memory: TypertRemoteNamespace<'memory'>
    memoryLayers: TypertRemoteNamespace<'memoryLayers'>
  }
}
