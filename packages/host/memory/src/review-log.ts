/** Auxiliary memory requests use ordinary, independently readable Session logs. @module */
import { randomUUID } from 'node:crypto'
import { createSystemMessage } from '@deepseek-ai/dsh-llm'
import type { LlmCallConfig, UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionStore } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'

/**
 * Open a child log containing the exact auxiliary route, system and input.
 * The caller flushes before dispatch and closes the log before disposing it.
 * Only standard events are written, so no custom event schema is required.
 * @param sessions - the owning session store.
 * @param persistence - configured durable Session provider.
 * @param source - conversation whose attributed evidence is reviewed.
 * @param config - exact auxiliary generation controls.
 * @param system - exact model instructions.
 * @param messages - exact model-visible input messages.
 * @returns the entered child session and its idempotent detach capability.
 */
export async function openReviewLog(sessions: SessionStore, persistence: SessionPersistence, source: Session, config: LlmCallConfig,
  system: string, messages: readonly UserMessage[]): Promise<{ session: Session; dispose: () => Promise<void> }> {
  const session = sessions.prepare(SessionId(`memory-review-${randomUUID()}`), {
    meta: { parentSession: source.id, origin: 'subagent', delegationDepth: (source.header.delegationDepth ?? 0) + 1,
      ...source.header.cwd === undefined ? {} : { cwd: source.header.cwd } },
  })
  const handle = await persistence.create(session.header)
  let detach: (() => void) | undefined
  try {
    detach = sessions.enter(session)
    sessions.announce(session)
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', { turn: 1, step: 1, message: createSystemMessage(system) }, { surfaceOp: 'append' })
    for (const message of messages) session.append('user/message', message, { surfaceOp: 'append' })
    session.append('request/header', { reason: 'initial', header: { config } })
    const release = detach
    return { session, dispose: async () => {
      try { await handle.close() }
      finally { release() }
    } }
  } catch (error) {
    try { await handle.close() }
    finally { detach?.() }
    throw error
  }
}
