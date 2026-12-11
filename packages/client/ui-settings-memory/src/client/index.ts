/** Memory settings contribution. @module */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { MemorySnapshot } from '@deepseek-ai/dsh-host-memory/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { MemorySettings } from './MemorySettings.tsx'
import type { MemorySettingsInjected } from './MemorySettings.tsx'
import { zh, en } from './locales.ts'
import type { MemoryLocaleKey } from './locales.ts'
import { memoryLayersContribution } from '../wire.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { 'settings.memory': MemoryLocaleKey }
}

/** Required settings and generated Remote services. */
export const inject = ['slots', 'locale', 'remote']

/**
 * Register the memory page and scope its observable state to this plugin.
 * @param ctx - browser context.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  await ctx.remote.$mount(memoryLayersContribution)
  void ctx.inject(['remote.memoryLayers'], register)
}

function register(ctx: ClientContext): void {
  const namespace = 'settings.memory'
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'memory dictionaries')
  const t = ctx.locale.bind(namespace)
  const state = createSnapshotStore<MemorySnapshot | null>(null)
  const unwrap = <T>(result: RemoteResult<T>): T => {
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const accept = (result: Awaited<ReturnType<typeof ctx.remote.memoryLayers.snapshot>>) => {
    state.set(unwrap(result))
  }
  const actions: MemorySettingsInjected = {
    hooks: { memory: state },
    load: async () => { accept(await ctx.remote.memoryLayers.snapshot({})) },
    preferences: async (enabled, automatic) => { accept(await ctx.remote.memoryLayers.preferences({ enabled, automatic })) },
    save: async (id, workspace, content) => { accept(await ctx.remote.memoryLayers.save({ id, workspace, content })) },
    remove: async (id) => { accept(await ctx.remote.memoryLayers.deleteEntry({ id })) },
    extract: async (id) => { accept(await ctx.remote.memoryLayers.extract({ sessionId: id })) },
    fusionPreferences: async (enabled) => { accept(await ctx.remote.memoryLayers.fusionPreferences({ enabled })) },
    mem0Preferences: async (enabled) => { accept(await ctx.remote.memoryLayers.mem0Preferences({ enabled })) },
    prepareMem0: async () => { accept(await ctx.remote.memoryLayers.prepareMem0({})) },
    layers: {
      inspect: async () => unwrap(await ctx.remote.memoryLayers.inspect({})),
      source: async (id, seq) => unwrap(await ctx.remote.memoryLayers.source({ id, seq })),
      preview: async workspace => unwrap(await ctx.remote.memoryLayers.preview({ workspace })),
      applyBatch: async (id) => {
        const next = unwrap(await ctx.remote.memoryLayers.applyBatch({ id }))
        accept(await ctx.remote.memoryLayers.snapshot({}))
        return next
      },
      undoBatch: async (id) => {
        const next = unwrap(await ctx.remote.memoryLayers.undoBatch({ id }))
        accept(await ctx.remote.memoryLayers.snapshot({}))
        return next
      },
      schedule: async (enabled, workspace) => unwrap(await ctx.remote.memoryLayers.schedule({ enabled, workspace })),
    },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'memory', order: 150, label: () => t('title'), locale: namespace,
    inject: () => actions,
  }, MemorySettings))
}
