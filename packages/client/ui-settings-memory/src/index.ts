/** Host binding for the private settings projection of the existing Memory service. @module */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-memory'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type { z } from 'zod'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  batchRequest, entryRequest, extractRequest, inspectRequest, memoryLayersContribution, mem0Request,
  packageName, preferencesRequest, saveRequest, scheduleRequest, scopeRequest, sourceRequest,
} from './wire.ts'

export const inject = ['typert', 'memory']

class MemoryLayers extends TypertRemoteService {
  static inject = ['memory']
  constructor(ctx: Context) { super(ctx, 'memoryLayers', { namespace: 'memoryLayers' }) }

  @Remote
  snapshot(request: z.input<typeof inspectRequest>) {
    inspectRequest.parse(request)
    return this.ctx.memory.snapshot()
  }

  @Remote
  preferences(request: z.input<typeof preferencesRequest>) {
    const { enabled, automatic } = preferencesRequest.parse(request)
    return this.ctx.memory.preferences(enabled, automatic)
  }

  @Remote
  save(request: z.input<typeof saveRequest>) {
    const { id, workspace, content } = saveRequest.parse(request)
    return this.ctx.memory.save(id, workspace, content)
  }

  @Remote
  deleteEntry(request: z.input<typeof entryRequest>) {
    return this.ctx.memory.remove(entryRequest.parse(request).id)
  }

  @Remote
  extract(request: z.input<typeof extractRequest>) {
    return this.ctx.memory.extract(extractRequest.parse(request).sessionId)
  }

  @Remote
  fusionPreferences(request: z.input<typeof mem0Request>) {
    return this.ctx.memory.fusionPreferences(mem0Request.parse(request).enabled)
  }

  @Remote
  mem0Preferences(request: z.input<typeof mem0Request>) {
    return this.ctx.memory.mem0Preferences(mem0Request.parse(request).enabled)
  }

  @Remote
  prepareMem0(request: z.input<typeof inspectRequest>) {
    inspectRequest.parse(request)
    return this.ctx.memory.prepareMem0()
  }

  @Remote
  inspect(request: z.input<typeof inspectRequest>) {
    inspectRequest.parse(request)
    return this.ctx.memory.layersSnapshot()
  }

  @Remote
  source(request: z.input<typeof sourceRequest>) {
    const { id, seq } = sourceRequest.parse(request)
    return this.ctx.memory.readSource(id, seq)
  }

  @Remote
  preview(request: z.input<typeof scopeRequest>) {
    return this.ctx.memory.previewDream(scopeRequest.parse(request).workspace)
  }

  @Remote
  applyBatch(request: z.input<typeof batchRequest>) {
    return this.ctx.memory.confirmDream(batchRequest.parse(request).id)
  }

  @Remote
  undoBatch(request: z.input<typeof batchRequest>) {
    return this.ctx.memory.revertDream(batchRequest.parse(request).id)
  }

  @Remote
  schedule(request: z.input<typeof scheduleRequest>) {
    const { enabled, workspace } = scheduleRequest.parse(request)
    return this.ctx.memory.setDreamSchedule(enabled, workspace)
  }
}

/** Register the scoped browser contract. All durable state remains owned by Memory. */
export function apply(ctx: Context): void {
  void ctx.effect(() => ctx.typert.register({
    package: packageName, face: 'host', schemas: [], model: { services: [], events: [], objects: [] },
    invocations: memoryLayersContribution.descriptors,
  }), 'memory layers Remote')
  ctx.plugin(MemoryLayers)
}
