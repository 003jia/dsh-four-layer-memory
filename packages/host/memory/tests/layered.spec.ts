/** Four-layer recall and storage regressions. @module */
import { expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { emptyLayers, memoryId, type MemoryState } from '../src/storage.ts'
import { applyDream, canUndoDream, planDream, undoDream } from '../src/dreaming.ts'
import { classify, layeredRecall, rankedEntries, sceneId, threeMonthsBefore } from '../src/layered.ts'
import { parseCandidates } from '../src/extraction.ts'
import type { MemoryDomain, MemoryEntry, MemoryEvidence } from '../src/types.ts'

const now = Date.parse('2026-11-10T00:00:00Z')
const workspace = '/fixture'
const timeZone = 'Asia/Shanghai'
const source = (date: string): MemoryEvidence =>
  ({ sessionId: SessionId('session'), workspace, kind: 'user', seq: 7, time: Date.parse(date) })

function entry(id: string, content: string, occurredOn: string, domain: MemoryDomain = 'development'): MemoryEntry {
  return { id: memoryId(workspace, id), content, workspace, updatedAt: now - 1000, source: 'automatic',
    sourceSession: SessionId('session'), sourceSeq: 8, detail: { title: content, occurredOn, domain, priority: 5,
      recordedAt: now - 1000, revision: 1, dateBasis: 'event', knowledge: [], evidence: [source(occurredOn)] } }
}

it('preserves dated history and keeps same-named rules from other projects out of hybrid recall', () => {
  const current = entry('new', 'DSH-UPD-999 以正式桌面实际启动为准', '2026-10-08')
  const previous = entry('old', 'DSH-UPD-999 更新后检查显示版本', '2026-09-28')
  const wrongScope = { ...entry('wrong', 'DSH-UPD-999 重置系统密码', '2026-10-08'), workspace: '/another-project' }
  const state: MemoryState = { entries: [current, wrongScope], cursors: {}, deleted: [], layers: {
    ...emptyLayers(), archives: [{ entry: previous, at: now, reason: 'superseded', target: current.id }],
  } }
  expect(rankedEntries(state, workspace, 'DSH-UPD-999 如何验收', [wrongScope.id]).map(row => row.id)).toEqual([current.id])
  expect(rankedEntries(state, workspace, 'DSH-UPD-999 2026-09-28 当时怎么验收', [current.id])[0]?.id).toBe(previous.id)
  const results = layeredRecall(state, [current, previous], workspace, now, timeZone, 1000, 5, 2, 500, 90)
  expect(results.text).toContain('2026-09-28')
  expect(results.text).toContain('historical reference only')
  expect(results.text).toContain('L2')
  expect(results.text).not.toContain(wrongScope.content)
  expect(results.text.length).toBeLessThanOrEqual(1000)
})

it('qualifies explicit dates against user evidence and persists only exact evidence locators', () => {
  const proposal = [{ kind: 'preference', scope: 'project', value: 5, replaces: [],
    content: 'Use concise replies in this project.', evidence: [7], occurredOn: '2026-09-28' }]
  const input = [{ seq: 7, time: now, role: 'user' as const, truncated: false,
    text: '2026年9月28日决定，本项目以后回答简洁一点。' }]
  const good = parseCandidates(JSON.stringify(proposal), 800, 500, 4, 3, input)[0]
  expect(good?.proof).toEqual({ occurredOn: '2026-09-28', knowledge: [], sources: [{ seq: 7, time: now, kind: 'user' }] })
  const invented = parseCandidates(JSON.stringify(proposal), 800, 500, 4, 3, [{ ...input[0]!, text: '回答简洁一点。' }])[0]
  expect(invented?.proof?.occurredOn).toBeUndefined()
})

it('previews all five maintenance actions, protects manual data and commits and rolls back atomically', () => {
  const correct = entry('correct', '构建规则\n知识库记录应引用原文', '2026-09-28')
  const base = entry('base', '核对知识库来源版本', '2026-10-08', 'research')
  const duplicate = { ...base, id: memoryId(workspace, 'duplicate'), updatedAt: base.updatedAt - 1 }
  const stale = entry('stale', '旧的视频生成约定', '2026-08-10', 'media')
  stale.updatedAt = stale.detail!.recordedAt = Date.parse('2026-08-10T00:00:00Z')
  const manual = { ...stale, id: memoryId(workspace, 'manual'), source: 'manual' as const, sourceSession: null }
  const state: MemoryState = { entries: [correct, base, duplicate, stale, manual], cursors: { old: 9 }, deleted: ['old tombstone'], layers: {
    ...emptyLayers(), cited: { [stale.id]: stale.updatedAt }, presented: { [stale.id]: stale.updatedAt }, uses: Array.from({ length: 8 }, (_, i) => ({ scene: sceneId(correct), receipt: String(i), at: now - 3600 })),
  } }
  const checks = new Map([[correct.id, [{ status: 'valid' as const, evidence: source('2026-10-08') }]]])
  checks.set(stale.id, [{ status: 'valid', evidence: source('2026-08-10') }])
  const options = { timeZone, heatDays: 90, promotionHeat: 8 }
  const plan = planDream(state, workspace, now, options, checks)
  expect(plan.report.actions.map(action => action.kind)).toEqual(['correct', 'promote', 'archive', 'merge', 'link'])
  expect(state.entries).toHaveLength(5)
  const applied = applyDream(state, plan, now)
  expect(applied.entries.find(row => row.id === correct.id)?.detail?.occurredOn).toBe('2026-10-08')
  expect(applied.entries.some(row => row.id === manual.id)).toBe(true)
  expect(applied.layers?.archives.map(row => row.reason)).toEqual(['merge', 'archive'])
  expect(applied.deleted).toEqual(state.deleted)
  expect(applied.cursors).toEqual(state.cursors)
  expect(applyDream(applied, plan, now)).toBe(applied)
  expect(canUndoDream(applied)).toBe(true)
  expect(undoDream(applied).entries.map(row => row.id).sort()).toEqual(state.entries.map(row => row.id).sort())
  expect(() => applyDream({ ...state, entries: state.entries.slice(1) }, plan, now)).toThrow(/Preview Dreaming again/)
  expect(canUndoDream({ ...applied, deleted: ['new tombstone'] })).toBe(false)
  const expired = { ...state, layers: { ...state.layers!, uses: state.layers!.uses.map(use => ({ ...use, at: now - 91 * 86_400_000 })) } }
  expect(planDream(expired, workspace, now, options, checks).report.actions.some(action => action.kind === 'promote')).toBe(false)
  expect(threeMonthsBefore('2026-05-31')).toBe('2026-02-28')
})

it('ignores generated basis footers during domain classification and allows legacy or near-duplicate Dreaming actions', () => {
  const wechatRule = '【项目规范】微信渠道回复与交付\n适用：微信通知会话\n规则：通过微信发送精简结论\n原因：阅读友好\n验证：检查插件发送内容\n依据：用户明确要求；尚未与当前代码核对'
  const kbRule = '【项目规范】知识库引用规范\n适用：知识库问答\n规则：检索知识库原文并在尾部附来源引用\n原因：可追溯\n验证：检查引用链接\n依据：用户明确要求；尚未与当前代码核对'
  expect(classify(wechatRule)).toBe('communication')
  expect(classify(kbRule)).toBe('research')

  const legacy: MemoryEntry = {
    id: memoryId(workspace, 'legacy-1'),
    workspace,
    content: wechatRule,
    updatedAt: now - 2000,
    source: 'automatic',
    sourceSession: null,
    sourceSeq: 0,
  }
  const nearNewer: MemoryEntry = {
    id: memoryId(workspace, 'kb-newer'),
    workspace,
    content: kbRule,
    updatedAt: now - 500,
    source: 'automatic',
    sourceSession: null,
    sourceSeq: 0,
  }
  const nearOlder: MemoryEntry = {
    id: memoryId(workspace, 'kb-older'),
    workspace,
    content: kbRule.replace('可追溯', '保持可追溯'),
    updatedAt: now - 3000,
    source: 'automatic',
    sourceSession: null,
    sourceSeq: 0,
  }
  const state: MemoryState = {
    entries: [legacy, nearNewer, nearOlder],
    cursors: {},
    deleted: [],
    layers: {
      ...emptyLayers(),
      uses: Array.from({ length: 8 }, (_, index) => ({ scene: sceneId(legacy), receipt: `r-${index}`, at: now - 1000 })),
    },
  }
  const plan = planDream(state, workspace, now, { timeZone, heatDays: 90, promotionHeat: 8 }, new Map())
  expect(plan.report.actions).toContainEqual({ kind: 'promote', id: sceneId(legacy), title: '沟通与自动化' })
  expect(plan.report.actions).toContainEqual({
    kind: 'merge',
    id: nearOlder.id,
    title: '知识库引用规范',
    target: nearNewer.id,
  })
})

it('requires positive history and a live source to archive and invalidates an old preview after presentation or citation', () => {
  const rule = entry('quiet', '项目默认以中文回复', '2026-05-01')
  const old = Date.parse('2026-05-01')
  rule.updatedAt = rule.detail!.recordedAt = old
  const options = { timeZone, heatDays: 90, promotionHeat: 8 }
  const checks = new Map([[rule.id, [{ status: 'valid' as const, evidence: source('2026-05-01') }]]])
  const state: MemoryState = { entries: [rule], cursors: {}, deleted: [], layers: emptyLayers() }
  const review = planDream(state, workspace, now, options, checks)
  expect(review.report.actions).toContainEqual(expect.objectContaining({ kind: 'review', target: 'retention-review' }))
  expect(applyDream(state, review, now).entries).toHaveLength(1)
  const cold = { ...state, layers: { ...emptyLayers(), presented: { [rule.id]: old }, cited: { [rule.id]: old } } }
  const prior = planDream(cold, workspace, now, options, checks)
  expect(prior.report.actions.some(action => action.kind === 'archive')).toBe(true)
  for (const dimension of ['presented', 'cited'] as const) {
    const active = { ...cold, layers: { ...cold.layers, [dimension]: { [rule.id]: now } } }
    expect(planDream(active, workspace, now, options, checks).report.actions.some(action => action.kind === 'archive')).toBe(false)
    expect(() => applyDream(active, prior, now)).toThrow(/Preview Dreaming again/)
  }
  expect(planDream(cold, workspace, now, options, new Map([[rule.id, [{ status: 'missing' }]]]))
    .report.actions.some(action => action.kind === 'archive')).toBe(false)
  expect(planDream({ ...cold, layers: { ...cold.layers, pins: { [sceneId(rule)]: old } } }, workspace, now, options, checks)
    .report.actions.some(action => action.kind === 'archive')).toBe(false)
})
