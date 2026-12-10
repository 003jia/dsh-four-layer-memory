/** Recall preserves relevance order and the complete context budget. */
import { describe, expect, it } from 'vitest'
import { renderMemories, rankMemories } from '../src/recall.ts'
import { memoryId } from '../src/storage.ts'
import type { MemoryEntry } from '../src/types.ts'

function fact(content: string, workspace: string): MemoryEntry {
  return { id: memoryId(workspace, content), workspace, content, updatedAt: 1,
    source: 'manual', sourceSession: null, sourceSeq: 0 }
}

describe('memory context', () => {
  it('retains semantic order even when lexical overlap favors another fact', () => {
    const semantic = fact('PostgreSQL 保存业务数据。', '/a')
    const lexical = fact('关系型存储评估尚未结束。', '/a')
    const text = renderMemories([semantic, lexical], 1000)
    expect(text.indexOf(semantic.content)).toBeLessThan(text.indexOf(lexical.content))
  })
  it('counts the wrapper and multibyte fact text in the character budget', () => {
    const entry = fact('中文回复偏好。', '')
    const exact = renderMemories([entry], 1000)
    expect(renderMemories([entry], exact.length)).toBe(exact)
    expect(renderMemories([entry], exact.length - 1)).toBe('')
  })
  it('keeps fallback recall inside the project and explicit shared scope', () => {
    const shared = fact('用中文回复。', '')
    const project = fact('保存订单。', '/a')
    expect(rankMemories([fact('其他项目的订单。', '/b'), shared, project], '/a', '订单'))
      .toEqual([shared, project])
  })
})
