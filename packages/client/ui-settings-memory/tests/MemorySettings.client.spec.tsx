// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MemoryId, MemoryLayersSnapshot, MemoryListEntry, MemorySnapshot } from '@deepseek-ai/dsh-host-memory/types'
import { MemorySettings, type MemorySettingsInjected, type MemorySettingsProps } from '../src/client/MemorySettings.tsx'
import { zh, type MemoryLocaleKey } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = (key: MemoryLocaleKey) => zh[key]

function entry(id: string, workspace: string, content: string, updatedAt: number): MemoryListEntry {
  return {
    id: id as MemoryId,
    workspace,
    content,
    updatedAt,
    source: 'manual',
    sourceSession: null,
    sourceSeq: 0,
  }
}

function snapshot(entries: MemoryListEntry[] = []): MemorySnapshot {
  return {
    enabled: true,
    autoExtract: true,
    autoExtractTurns: 3,
    entries,
    extracting: false,
    error: null,
    mem0: { enabled: false, status: 'idle', indexed: 0, error: null },
  }
}

const emptyLayers: MemoryLayersSnapshot = {
  entries: [],
  scenes: [],
  archives: [],
  lastDream: null,
  canUndo: false,
  scheduled: false,
  scheduledWorkspace: '',
  timeZone: 'UTC',
  scheduledPreview: null,
}

interface RenderMemoryOptions {
  lastReview?: MemoryLayersSnapshot['lastReview']
  memory?: MemorySnapshot | null
  load?: MemorySettingsInjected['load']
  save?: MemorySettingsInjected['save']
  remove?: MemorySettingsInjected['remove']
}

async function renderMemory(options: RenderMemoryOptions = {}) {
  const memory = createSnapshotStore<MemorySnapshot | null>(options.memory === undefined ? snapshot() : options.memory)
  const sessions = createSnapshotStore({ ids: [], byId: {} })
  const actions = {
    load: options.load ?? vi.fn(async () => {}),
    fusionPreferences: vi.fn(async () => {}),
    preferences: vi.fn(async () => {}),
    save: options.save ?? vi.fn(async () => {}),
    remove: options.remove ?? vi.fn(async () => {}),
    extract: vi.fn(async () => {}),
    mem0Preferences: vi.fn(async () => {}),
    prepareMem0: vi.fn(async () => {}),
  }
  const layers = {
    inspect: vi.fn(async () => ({ ...emptyLayers, lastReview: options.lastReview })),
    source: vi.fn(async () => { throw new Error('Source evidence is not part of the saved-memory list') }),
    preview: vi.fn(async () => { throw new Error('Dreaming preview is not part of the saved-memory list') }),
    applyBatch: vi.fn(async () => emptyLayers),
    undoBatch: vi.fn(async () => emptyLayers),
    schedule: vi.fn(async () => emptyLayers),
  }
  const props = {
    ...actions,
    layers,
    useMemory: bindSnapshotSelector(memory),
    useSessions: bindSnapshotSelector(sessions),
    t,
  } as MemorySettingsProps
  const view = render(<MemorySettings {...props} />)
  await act(async () => { await Promise.resolve() })
  return { ...actions, layers, memory, view }
}

it('derives a readable title and excerpt, then discloses the complete memory', async () => {
  const content = '【项目规范】使用 pnpm\n\n保留锁文件。\n只运行聚焦测试。'
  await renderMemory({ memory: snapshot([entry('memory-1', '/projects/app', content, Date.now())]) })

  expect(screen.getByRole('heading', { name: '使用 pnpm', level: 4 })).toBeTruthy()
  expect(screen.queryByText('【项目规范】使用 pnpm')).toBeNull()
  expect(screen.getByText((_, element) => element?.tagName === 'P'
    && element.textContent === '保留锁文件。\n只运行聚焦测试。')).toBeTruthy()

  const disclosure = screen.getByText(zh.memoryDetails).closest('details')
  expect(disclosure?.hasAttribute('open')).toBe(false)
  expect(within(disclosure!).getByText((_, element) => element?.tagName === 'P'
    && element.textContent === content)).toBeTruthy()
  fireEvent.click(screen.getByText(zh.memoryDetails))
  expect(disclosure?.hasAttribute('open')).toBe(true)
})

it('groups memories by workspace, keeps shared scope first, and filters to shared memories', async () => {
  const shared = entry('shared', '', '共享记忆', 100)
  const alpha = entry('alpha', '/projects/alpha', 'Alpha 记忆', 200)
  const beta = entry('beta', '/projects/beta', 'Beta 记忆', 300)
  await renderMemory({ memory: snapshot([shared, alpha, beta]) })

  const lists = screen.getAllByRole('list')
  expect(lists.map(list => list.getAttribute('aria-label'))).toEqual([
    zh.shared,
    '/projects/beta',
    '/projects/alpha',
  ])
  expect(within(lists[0]!).getByRole('heading', { name: '共享记忆' })).toBeTruthy()
  expect(within(lists[0]!).getByTitle(zh.shared)).toBeTruthy()
  expect(within(lists[1]!).getByRole('heading', { name: 'Beta 记忆' })).toBeTruthy()
  expect(within(lists[2]!).getByRole('heading', { name: 'Alpha 记忆' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: zh.filterShared }))
  expect(screen.getAllByRole('list').map(list => list.getAttribute('aria-label'))).toEqual([zh.shared])
  expect(screen.queryByRole('heading', { name: 'Alpha 记忆' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Beta 记忆' })).toBeNull()
  expect(screen.getByText(zh.resultCount.replace('{shown}', '1').replace('{total}', '3'))).toBeTruthy()
})

it('shows the loading state while the memory snapshot is unavailable', async () => {
  const load = vi.fn(() => new Promise<void>(() => {}))
  await renderMemory({ memory: null, load })

  expect(load).toHaveBeenCalledOnce()
  expect(screen.getByText(zh.listLoading)).toBeTruthy()
  expect(screen.queryByText(zh.emptyTitle)).toBeNull()
  expect(screen.getByRole('region', { name: zh.title }).getAttribute('aria-busy')).toBe('true')
})

it('shows a load error and retries the failed read', async () => {
  const load = vi.fn(async () => {})
  load.mockRejectedValueOnce(new Error('offline'))
  await renderMemory({ memory: null, load })

  expect(await screen.findByText(zh.listLoadError)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toBe(zh.listLoadError)
  fireEvent.click(screen.getByRole('button', { name: zh.retry }))

  await waitFor(() => { expect(load).toHaveBeenCalledTimes(2) })
  expect(await screen.findByText(zh.listLoading)).toBeTruthy()
  expect(screen.queryByText(zh.listLoadError)).toBeNull()
})

it('offers manual creation when no memories have been saved', async () => {
  await renderMemory({ memory: snapshot() })

  expect(screen.getByText(zh.emptyTitle)).toBeTruthy()
  expect(screen.getByText(zh.emptyHint)).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.newList }).disabled).toBe(false)
  expect(screen.queryByText(zh.noResults)).toBeNull()
})

it('shows no results for an unmatched search and clears the active filters', async () => {
  await renderMemory({ memory: snapshot([entry('memory-1', '/projects/app', '保留锁文件', Date.now())]) })

  fireEvent.change(screen.getByRole('searchbox', { name: zh.searchPlaceholder }), { target: { value: '不存在的记忆' } })
  expect(screen.getByText(zh.noResults)).toBeTruthy()
  expect(screen.getByText(zh.resultCount.replace('{shown}', '0').replace('{total}', '1'))).toBeTruthy()
  expect(screen.queryByRole('heading', { name: '保留锁文件' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: zh.clearFilters }))
  expect(screen.queryByText(zh.noResults)).toBeNull()
  expect(screen.getByRole('heading', { name: '保留锁文件' })).toBeTruthy()
  expect(screen.getByRole<HTMLInputElement>('searchbox', { name: zh.searchPlaceholder }).value).toBe('')
})

it('preserves the edited draft after a failed save and submits the trimmed input on retry', async () => {
  const original = entry('memory-1', '/projects/original', '原始标题\n原始内容', Date.now())
  const save = vi.fn(async () => {})
  save.mockRejectedValueOnce(new Error('磁盘已满'))
  await renderMemory({ memory: snapshot([original]), save })

  fireEvent.click(screen.getByRole('button', { name: zh.editEntry.replace('{title}', '原始标题') }))
  const content = screen.getByLabelText<HTMLTextAreaElement>(zh.content)
  const form = content.closest('form')
  expect(form).not.toBeNull()
  const workspace = within(form!).getByLabelText<HTMLInputElement>(zh.workspace)
  expect(content.value).toBe(original.content)
  expect(workspace.value).toBe(original.workspace)
  expect(document.activeElement).toBe(content)

  fireEvent.change(content, { target: { value: '  更新后的内容\n保留原因。  ' } })
  fireEvent.change(workspace, { target: { value: '  /projects/updated  ' } })
  fireEvent.click(screen.getByRole('button', { name: zh.save }))

  expect(await screen.findByText('磁盘已满')).toBeTruthy()
  expect(content.value).toBe('  更新后的内容\n保留原因。  ')
  expect(workspace.value).toBe('  /projects/updated  ')
  expect(save).toHaveBeenNthCalledWith(1, original.id, '/projects/updated', '更新后的内容\n保留原因。')
  expect(document.activeElement).toBe(content)

  fireEvent.click(screen.getByRole('button', { name: zh.save }))
  expect(await screen.findByText(zh.saved)).toBeTruthy()
  expect(save).toHaveBeenNthCalledWith(2, original.id, '/projects/updated', '更新后的内容\n保留原因。')
})

it('focuses delete confirmation and removes the memory only after it is confirmed', async () => {
  const original = entry('memory-1', '/projects/app', '待删除记忆', Date.now())
  const remove = vi.fn(async () => {})
  await renderMemory({ memory: snapshot([original]), remove })

  const removeName = zh.removeEntry.replace('{title}', '待删除记忆')
  const confirmName = zh.confirmRemoveEntry.replace('{title}', '待删除记忆')
  fireEvent.click(screen.getByRole('button', { name: removeName }))
  const confirm = screen.getByRole('button', { name: confirmName })
  expect(document.activeElement).toBe(confirm)
  expect(remove).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: zh.cancel }))
  expect(screen.queryByRole('button', { name: confirmName })).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: removeName }))

  fireEvent.click(screen.getByRole('button', { name: removeName }))
  fireEvent.click(screen.getByRole('button', { name: confirmName }))
  await waitFor(() => { expect(remove).toHaveBeenCalledOnce() })
  expect(remove).toHaveBeenCalledWith(original.id)
  expect(await screen.findByText(zh.removed)).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByText(zh.removed))
})

it('freezes entry actions while another memory draft is open', async () => {
  const first = entry('memory-1', '/projects/one', '第一条记忆', Date.now())
  const second = entry('memory-2', '/projects/two', '第二条记忆', Date.now() + 1)
  await renderMemory({ memory: snapshot([first, second]) })

  fireEvent.click(screen.getByRole('button', { name: zh.editEntry.replace('{title}', '第一条记忆') }))
  const secondEdit = screen.getByRole('button', { name: zh.editEntry.replace('{title}', '第二条记忆') })
  const secondRemove = screen.getByRole('button', { name: zh.removeEntry.replace('{title}', '第二条记忆') })
  expect(secondEdit.disabled).toBe(true)
  expect(secondRemove.disabled).toBe(true)
})

it('parses structured convention fields and preference headlines into scannable views', async () => {
  const structured = entry(
    'memory-structured',
    '/Users/example/dsh-plugin',
    [
      '【项目规范】记忆总结与筛选',
      '适用：本项目 Memory 插件',
      '规则：默认累积 5 轮有效对话总结，不记录零散流水账。',
      '原因：避免冗余噪声影响召回精度',
      '验证：核对五轮触发与低价值不保存',
      '依据：用户明确要求；extraction.ts 已核对',
    ].join('\n'),
    Date.now(),
  )
  const preference = entry(
    'memory-pref',
    '',
    '用户沟通风格：用中文，反馈简洁但完整，先给执行结果。',
    Date.now() - 1000,
  )
  await renderMemory({ memory: snapshot([structured, preference]) })

  // Project group shows short folder name and keeps full path available
  expect(screen.getByRole('heading', { name: 'dsh-plugin', level: 4 })).toBeTruthy()
  expect(screen.getAllByTitle('/Users/example/dsh-plugin').length).toBeGreaterThan(0)

  // Structured convention shows category tag, scope line, and rule excerpt
  expect(screen.getByRole('heading', { name: '记忆总结与筛选', level: 4 })).toBeTruthy()
  expect(screen.getByText(zh.categoryConvention)).toBeTruthy()
  expect(screen.getAllByText('本项目 Memory 插件').length).toBeGreaterThanOrEqual(1)
  expect(screen.getAllByText('默认累积 5 轮有效对话总结，不记录零散流水账。').length).toBeGreaterThanOrEqual(1)

  // Expanding details shows structured definition terms
  const disclosure = screen.getByText(zh.memoryDetails).closest('details')
  expect(disclosure).not.toBeNull()
  expect(within(disclosure!).getByText('避免冗余噪声影响召回精度')).toBeTruthy()
  expect(within(disclosure!).getByText('核对五轮触发与低价值不保存')).toBeTruthy()

  // Colon-prefixed preference splits title and body with preference badge
  expect(screen.getByRole('heading', { name: '用户沟通风格', level: 4 })).toBeTruthy()
  expect(screen.getByText(zh.categoryPreference)).toBeTruthy()
  expect(screen.getByText('用中文，反馈简洁但完整，先给执行结果。')).toBeTruthy()
})

it('shows saved, duplicate and nonzero filter counts from the Host review receipt', async () => {
  await renderMemory({ lastReview: { at: 1796800000000, proposed: 4, saved: 1, duplicate: 1,
    lowValue: 1, unsupported: 1, invalid: 0, protected: 0, limit: 0 } })
  expect(await screen.findByText(/提议 4 条，收录 1 条，重复 1 条/)).toBeTruthy()
  expect(screen.getByText(/分值不足 1 · 证据不足 1/)).toBeTruthy()
  expect(screen.queryByText(/格式有误 0/)).toBeNull()
})
