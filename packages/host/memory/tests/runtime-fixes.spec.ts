/** Runtime service regressions for reasoning downgrade, backoff, idle tail extraction, and recall durability. @module */
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import LlmRuntime, {
  LlmAdapter, ReasoningEffortId, createAssistantMessage, createUserMessage,
  type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, type Session } from '@deepseek-ai/dsh-session'
import type { DomainSpec, GlobalValueOf } from '@deepseek-ai/dsh-storage-domain'
import { describe, expect, it } from 'vitest'
import { LocalMemory } from '../src/index.ts'
import { emptyLayers, memoryDomain, memoryId, type MemoryState } from '../src/storage.ts'

class MemoryDomainStub extends Service {
  state: MemoryState

  constructor(ctx: Context, initial: MemoryState) {
    super(ctx, 'storageDomain')
    this.state = initial
  }

  open<S extends DomainSpec>(spec: S): Promise<{
    global: {
      get: () => GlobalValueOf<S>
      set: (next: GlobalValueOf<S>) => Promise<void>
    }
    close: () => Promise<void>
  }> {
    if (spec.name !== memoryDomain.name) throw new Error(`Unexpected domain: ${spec.name}`)
    return Promise.resolve({
      global: {
        get: () => this.state as GlobalValueOf<S>,
        set: (next: GlobalValueOf<S>) => {
          this.state = next as MemoryState
          return Promise.resolve()
        },
      },
      close: () => Promise.resolve(),
    })
  }
}

class SettingsStub extends Service {
  constructor(ctx: Context) {
    super(ctx, 'settings')
  }

  update(): Promise<void> {
    return Promise.resolve()
  }
}

class PersistenceStub extends Service {
  created = 0

  constructor(ctx: Context) {
    super(ctx, 'sessionPersistence')
  }

  create(): Promise<{ close: () => Promise<void> }> {
    this.created++
    return Promise.resolve({ close: () => Promise.resolve() })
  }

  stat(): Promise<undefined> {
    return Promise.resolve(undefined)
  }
}

class AgentsStub extends Service {
  private readonly routes = new Map<SessionId, { provider: string; model: string; reasoningEffort?: ReasoningEffortId }>()

  constructor(ctx: Context) {
    super(ctx, 'agents')
  }

  setRoute(id: SessionId, route: { provider: string; model: string; reasoningEffort?: ReasoningEffortId }): void {
    this.routes.set(id, route)
  }

  get(id: SessionId): { model: { current: () => { provider: string; model: string; reasoningEffort?: ReasoningEffortId } | undefined } } {
    return { model: { current: () => this.routes.get(id) } }
  }
}

class ScriptedAdapter extends LlmAdapter {
  calls: GenerateOptions[] = []
  failNext = false
  reply = '[]'

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      reasoning: {
        efforts: [
          { id: ReasoningEffortId('off'), name: 'Off' },
          { id: ReasoningEffortId('low'), name: 'Low' },
          { id: ReasoningEffortId('max'), name: 'Max' },
        ],
        defaultEffort: ReasoningEffortId('max'),
      },
    })
  }

  async* stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    if (this.failNext) {
      this.failNext = false
      throw new Error('simulated provider outage')
    }
    await Promise.resolve()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: this.reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: this.reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function appendCompletedTurn(session: Session, turn: number, userText: string, assistantText: string): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: userText }],
  }), { surfaceOp: 'append' })
  session.append('step/start', { turn, step: 1 })
  session.append('assistant/message', {
    turn,
    step: 1,
    message: createAssistantMessage({
      source: { kind: 'model', provider: 'test-provider', model: 'test-model' },
      content: [{ type: 'text', text: assistantText }],
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

async function setupHarness(options?: {
  initial?: MemoryState
  autoExtractTurns?: number
  idleExtractMs?: number
  failureBackoffMs?: number
}) {
  const ctx = new Context()
  const storage = new MemoryDomainStub(ctx, options?.initial ?? { entries: [], cursors: {}, deleted: [] })
  void new SettingsStub(ctx)
  const persistence = new PersistenceStub(ctx)
  const agents = new AgentsStub(ctx)
  const sessionFiber = ctx.plugin(SessionStore)
  const llmFiber = ctx.plugin(LlmRuntime)
  await Promise.all([sessionFiber.await(), llmFiber.await()])
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['test-provider'], adapter)
  const memoryFiber = ctx.plugin(LocalMemory, {
    enabled: true,
    autoExtract: true,
    useMem0: false,
    autoExtractTurns: options?.autoExtractTurns ?? 5,
    idleExtractMs: options?.idleExtractMs ?? 0,
    failureBackoffMs: options?.failureBackoffMs ?? 60_000,
  })
  await memoryFiber.await()
  return {
    ctx,
    storage,
    persistence,
    agents,
    adapter,
    dispose: async () => {
      await memoryFiber.dispose()
      await llmFiber.dispose()
      await sessionFiber.dispose()
    },
  }
}

describe('LocalMemory runtime fixes', () => {
  it('caps extraction reasoningEffort to low, backs off automatic failures, and resets on manual extract', async () => {
    const h = await setupHarness({ autoExtractTurns: 2, failureBackoffMs: 60_000 })
    try {
      const sessionId = SessionId('chat-backoff')
      const session = h.ctx.sessions.create(sessionId, { meta: { cwd: '/workspace/demo' } })
      h.agents.setRoute(sessionId, {
        provider: 'test-provider',
        model: 'test-model',
        reasoningEffort: ReasoningEffortId('max'),
      })

      h.adapter.failNext = true
      appendCompletedTurn(session, 1, '第一轮讨论架构', '好的')
      appendCompletedTurn(session, 2, '第二轮确认细节', '收到')
      await expect.poll(() => h.adapter.calls.length).toBe(1)
      expect(h.adapter.calls[0]?.reasoningEffort).toBe('low')
      await expect.poll(() => h.ctx.memory.snapshot().error).toContain('Memory extraction failed')

      // Next ordinary completed turn is suppressed by per-session failure backoff.
      appendCompletedTurn(session, 3, '第三轮普通跟进', '明白')
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(h.adapter.calls).toHaveLength(1)

      // Manual extract clears backoff immediately and succeeds.
      await h.ctx.memory.extract(sessionId)
      expect(h.adapter.calls).toHaveLength(2)
      expect(h.ctx.memory.snapshot().error).toBeNull()
    } finally {
      await h.dispose()
    }
  })

  it('triggers idle tail extraction for short two-turn conversations', async () => {
    const h = await setupHarness({ autoExtractTurns: 5, idleExtractMs: 35 })
    try {
      const sessionId = SessionId('chat-idle')
      const session = h.ctx.sessions.create(sessionId, { meta: { cwd: '/workspace/idle' } })
      h.agents.setRoute(sessionId, { provider: 'test-provider', model: 'test-model' })

      appendCompletedTurn(session, 1, '修复构建脚本', '已处理')
      appendCompletedTurn(session, 2, '以后这个项目统一跑 vitest', '好的')
      expect(h.adapter.calls).toHaveLength(0)

      await expect.poll(() => h.adapter.calls.length, { timeout: 2000 }).toBe(1)
      await expect.poll(() => h.storage.state.cursors[sessionId]).toBeGreaterThan(0)
    } finally {
      await h.dispose()
    }
  })

  it('recalls evidenced facts when source session files are absent and records implicit session-level heat', async () => {
    const workspace = '/workspace/recall'
    const savedAt = Date.now() - 10 * 86_400_000
    const ruleContent = '【项目规范】提交前跑 vitest\n适用：仓库提交\n规则：提交代码前必须运行 vitest 校验\n原因：防回归\n验证：检查测试结果\n依据：用户明确要求'
    const ruleId = memoryId(workspace, ruleContent)
    const initial: MemoryState = {
      entries: [{
        id: ruleId,
        workspace,
        content: ruleContent,
        updatedAt: savedAt,
        source: 'automatic',
        sourceSession: SessionId('deleted-old-session'),
        sourceSeq: 9,
        detail: {
          title: '提交前跑 vitest',
          domain: 'development',
          priority: 5,
          revision: 1,
          recordedAt: savedAt,
          occurredOn: '2026-10-01',
          dateBasis: 'event',
          evidence: [{
            sessionId: SessionId('deleted-old-session'),
            workspace,
            seq: 5,
            time: savedAt,
            kind: 'user',
          }],
          knowledge: [],
        },
      }],
      cursors: {},
      deleted: [],
      layers: emptyLayers(),
    }
    const h = await setupHarness({ initial, autoExtractTurns: 10 })
    try {
      const session = h.ctx.sessions.create(SessionId('chat-recall'), { meta: { cwd: workspace } })

      // Turn 1: pre-step recalls the fact even though PersistenceStub.stat() returns undefined.
      const user1 = createUserMessage({
        source: { kind: 'user' },
        content: [{ type: 'text', text: '准备提交代码，帮我看下 vitest 校验要求' }],
      })
      session.append('turn/start', { turn: 1 })
      session.append('user/message', user1, { surfaceOp: 'append' })
      const step1: PreStepDecision = await h.ctx.waterfall('agent/pre-step', {
        agent: { session } as Agent,
        messages: [user1],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      }, (): Promise<PreStepDecision> => Promise.resolve({ kind: 'enter', messages: [user1] }))
      expect(step1.kind).toBe('enter')
      if (step1.kind !== 'enter') throw new Error('Expected enter decision')
      expect(step1.messages.some(msg => msg.source.kind === 'memory'
        && JSON.stringify(msg.content).includes('提交前跑 vitest'))).toBe(true)

      // Complete turn 1 WITHOUT printing [M-...] marker: implicit freshness & +1 session heat recorded.
      session.append('step/start', { turn: 1, step: 1 })
      session.append('assistant/message', {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          source: { kind: 'model', provider: 'test-provider', model: 'test-model' },
          content: [{ type: 'text', text: '提交代码前请先运行 vitest 校验。' }],
        }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step: 1 })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

      await expect.poll(() => h.storage.state.layers?.cited[ruleId]).toBeDefined()
      expect(h.storage.state.layers?.uses).toHaveLength(1)

      // Turn 2 in the SAME session: implicit match refreshes cited timestamp without inflating scene heat past 1.
      const user2 = createUserMessage({
        source: { kind: 'user' },
        content: [{ type: 'text', text: '继续检查提交代码与 vitest 结果' }],
      })
      session.append('turn/start', { turn: 2 })
      session.append('user/message', user2, { surfaceOp: 'append' })
      await h.ctx.waterfall('agent/pre-step', {
        agent: { session } as Agent,
        messages: [user2],
        turn: 2,
        step: 1,
        signal: new AbortController().signal,
      }, (): Promise<PreStepDecision> => Promise.resolve({ kind: 'enter', messages: [user2] }))
      session.append('step/start', { turn: 2, step: 1 })
      session.append('assistant/message', {
        turn: 2,
        step: 1,
        message: createAssistantMessage({
          source: { kind: 'model', provider: 'test-provider', model: 'test-model' },
          content: [{ type: 'text', text: 'vitest 校验已通过，可以提交代码。' }],
        }),
      }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 2, step: 1 })
      session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

      await new Promise(resolve => setTimeout(resolve, 30))
      expect(h.storage.state.layers?.uses).toHaveLength(1)
    } finally {
      await h.dispose()
    }
  })
})
