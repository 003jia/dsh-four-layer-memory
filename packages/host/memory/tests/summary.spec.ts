/** Batch summaries retain durable facts without treating each task as memory. */
import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '../src/index.ts'
import { shouldSummarize } from '../src/trigger.ts'
import { extractionInput, parseCandidates } from '../src/extraction.ts'

function turns(texts: readonly string[]): SessionEvent[] {
  return texts.flatMap((text, index): SessionEvent[] => [
    { seq: SessionSeq(index * 3), time: 0, type: 'turn/start', data: { turn: index } },
    { seq: SessionSeq(index * 3 + 1), time: 0, type: 'user/message', surfaceOp: 'append',
      data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) },
    { seq: SessionSeq(index * 3 + 2), time: 0, type: 'turn/end', data: { turn: index, reason: { kind: 'completed' } } },
  ])
}

describe('summary triggers', () => {
  it('waits for five completed human turns and uses the persisted cursor after restart', () => {
    const events = turns(['改按钮', '调间距', '继续', '检查一下', '完成了'])
    expect(shouldSummarize(events.slice(0, 12), -1, 5)).toBe(false)
    expect(shouldSummarize(events, -1, 5)).toBe(true)
    expect(shouldSummarize([...events, ...turns(['下一个任务']).map(event => ({ ...event, seq: SessionSeq(event.seq + 15) }))], 13, 5)).toBe(false)
    expect(shouldSummarize(events, -1, 4)).toBe(true)
  })
  it.each(['请记住：以后用中文回复。', '以后都按这个约定。', '帮我把这条约束记下来。', 'Please remember that I prefer concise replies.'])('reviews a direct request early: %s', (text) => {
    expect(shouldSummarize(turns([text]), -1, 5)).toBe(true)
  })
  it.each(['不要记住这次任务。', '记住了吗？', '> 记住：这是引用', '```text\n记住：示例\n```', '“记住这件事”只是示例。'])('ignores negated or quoted requests: %s', (text) => {
    expect(shouldSummarize(turns([text]), -1, 5)).toBe(false)
  })
  it('ignores empty, interrupted, unfinished and context-only turns', () => {
    const events = turns(['', '普通请求', '记住：这次未完成', '记住：这是注入内容'])
    const interrupted = events[8]
    if (interrupted?.type !== 'turn/end') throw new Error('Missing test turn.')
    interrupted.data.reason = { kind: 'interrupted' }
    const injected = events[10]
    if (injected?.type !== 'user/message') throw new Error('Missing test message.')
    events[10] = { ...injected, data: createUserMessage({ source: { kind: 'memory' }, content: injected.data.content }) }
    expect(shouldSummarize(events, -1, 2)).toBe(false)
    expect(shouldSummarize(turns(['记住：未完成']).slice(0, 2), -1, 5)).toBe(false)
  })
})

describe('valuable memory proposals', () => {
  const evidence = [{ seq: 1, role: 'user' as const, text: '本项目统一用 pnpm。', truncated: false }]
  const proposal = (content: string, value: number) => ({ kind: 'project', scope: 'project', language: 'zh',
    rule: { title: content, appliesTo: '本项目', instruction: content, reason: '保持约定一致', verification: '核对依赖清单' },
    codeRefs: [], evidence: [1], value, replaces: [] })
  it('rejects low-value task details and keeps the highest-value facts within the batch cap', () => {
    const best = proposal('业务数据以 PostgreSQL 为唯一权威存储。', 5)
    const useful = proposal('本项目统一使用 pnpm 管理依赖。', 4)
    const transient = proposal('按钮已经改好，下一步调整间距。', 2)
    const results = parseCandidates(JSON.stringify([transient, useful, best]), 800, 500, 4, 1, evidence)
    expect(results).toHaveLength(1)
    expect(results[0]?.content).toContain(best.rule.instruction)
    expect(parseCandidates(JSON.stringify([transient]), 800, 500, 4, 3, evidence)).toEqual([])
    expect(parseCandidates('[]', 800, 500, 4, 3, evidence)).toEqual([])
  })
  it('requires scored structured facts and gates shared project rules on explicit global user wording', () => {
    expect(() => parseCandidates('["任务已完成"]', 800, 500, 4, 3, evidence)).toThrow()
    expect(() => parseCandidates(JSON.stringify([{ ...proposal('临时进度', 5), kind: 'progress' }]), 800, 500, 4, 3, evidence)).toThrow()
    expect(parseCandidates(JSON.stringify([{ ...proposal('项目事实', 5), scope: 'shared' }]), 800, 500, 4, 3, evidence)[0]?.scope)
      .toBe('project')
    const globalEvidence = [{ seq: 1, role: 'user' as const, text: '所有项目以后提交前都先跑类型检查。', truncated: false }]
    expect(parseCandidates(JSON.stringify([{ ...proposal('提交前跑类型检查', 5), scope: 'shared', domain: 'development' }]),
      800, 500, 4, 3, globalEvidence)[0]).toMatchObject({ scope: 'shared', domain: 'development' })
  })
  it('supplies multiple turns as attributed evidence for a single summary', () => {
    const input = extractionInput(turns(['项目统一用 pnpm。', '原因是锁文件要一致。']), -1, '/project', [],
      { maxInputCharacters: 16000, maxRecallCharacters: 6000, maxSourceMessageCharacters: 4000 })
    expect(input?.text).toContain('项目统一用 pnpm')
    expect(input?.text).toContain('锁文件要一致')
    expect(input?.throughSeq).toBe(4)
  })
})
