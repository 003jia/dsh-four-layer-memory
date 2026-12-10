/** A completed malformed summary still obeys schema, evidence and size checks. */
import { describe, expect, it } from 'vitest'
import { newReviewCounts, parseCandidates, type ExtractionSource } from '../src/extraction.ts'
import { parseModelArray } from '../src/model-json.ts'

const sources: ExtractionSource[] = [{ seq: 7, role: 'user', text: '记住：知识回答先读原文，底部列知识集和文档；Memory只留规则和稳定引用。', truncated: false }]
const project = {
  kind: 'project', scope: 'project', language: 'zh',
  rule: { title: '知识库引用', appliesTo: '知识问答', instruction: '先读原文，底部列知识集和文档。Memory只留规则和稳定引用。',
    reason: '便于追溯来源', verification: '核对引用与当前原文' },
  codeRefs: [], evidence: [7], value: 5, replaces: [],
}
const parse = (text: string) => parseCandidates(text, 800, 500, 4, 3, sources)

describe('completed memory summary JSON', () => {
  it.each([
    JSON.stringify([project]),
    '```json\n' + JSON.stringify([project]) + '\n```',
    JSON.stringify([project]).replace('"scope":', 'scope:'),
    JSON.stringify([project]).replace(',"scope"', ' "scope"'),
  ])('accepts complete proposals and repairs punctuation: %s', (text) => {
    expect(parse(text)).toEqual([{ kind: 'project', scope: 'project', value: 5, replaces: [],
      content: '【项目规范】知识库引用\n适用：知识问答\n规则：先读原文，底部列知识集和文档。Memory只留规则和稳定引用。\n原因：便于追溯来源\n验证：核对引用与当前原文\n依据：用户明确要求；尚未与当前代码核对' }])
  })
  it('accepts an empty review without inventing a memory', () => {
    expect(parse('[]')).toEqual([])
  })
  it.each(['[{"kind":"project"', '[{"content":"unterminated', '{"memories":[]}', 'Here is the result: []'])('rejects unfinished or wrapped output: %s', (text) => {
    expect(() => parseModelArray(text)).toThrow()
  })
  it('keeps evidence admission after a syntax repair', () => {
    const invalidEvidence = JSON.stringify([{ ...project, evidence: [99] }]).replace(',"scope"', ' "scope"')
    expect(parse(invalidEvidence)).toEqual([])
    expect(parse(JSON.stringify([{ ...project, codeRefs: ['/unseen.ts'] }]))).toEqual([])
  })
  it('does not turn assistant claims or truncated users into verified rules', () => {
    const text = JSON.stringify([project])
    expect(parseCandidates(text, 800, 500, 4, 3, [{ ...sources[0]!, role: 'assistant' }])).toEqual([])
    expect(parseCandidates(text, 800, 500, 4, 3, [{ ...sources[0]!, truncated: true }])).toEqual([])
  })
  it('does not bypass proposal schema, value or final content bounds', () => {
    expect(() => parse(JSON.stringify([{ ...project, extra: true }]))).toThrow()
    expect(parse(JSON.stringify([{ ...project, value: 2 }]))).toEqual([])
    expect(parseCandidates(JSON.stringify([{ ...project, rule: Object.fromEntries(Object.keys(project.rule).map(key => [key, '规则'.repeat(30)])) }]), 100, 500, 4, 3, sources)).toEqual([])
  })
  it('accepts the model nesting metadata inside rule or splitting disjointly without accepting conflicting copies', () => {
    const { codeRefs, evidence, value, replaces, rule, ...identity } = project
    const nested = { ...identity, rule: { ...rule, codeRefs, evidence, value, replaces } }
    const disjoint = { ...identity, evidence, value, replaces, rule: { ...rule, codeRefs } }
    expect(parse(JSON.stringify([nested]))).toEqual(parse(JSON.stringify([project])))
    expect(parse(JSON.stringify([disjoint]))).toEqual(parse(JSON.stringify([project])))
    expect(() => parse(JSON.stringify([{ ...nested, value: 4 }]))).toThrow()
    expect(() => parse(JSON.stringify([{ ...identity, evidence, value, rule }]))).toThrow()
    expect(() => parse(JSON.stringify([{ ...nested, rule: { ...nested.rule, invented: true } }]))).toThrow()
  })
  it('retains only original user wording when a proposal cites documents or invented media paths', () => {
    const text = '以后更新 docs/plan.md 和 preview.png 时先在公用.md登记。'
    const rows: ExtractionSource[] = [{ seq: 7, role: 'user', text, time: 1, truncated: false },
      { seq: 8, role: 'tool', tool: 'read', arguments: 'docs/plan.md', text: 'document', time: 2, truncated: false }]
    const candidate = { ...project, evidence: [7, 8], codeRefs: ['docs/plan.md', 'unseen.png'], replaces: ['old'],
      rule: { ...project.rule, title: '更新计划文档', instruction: '更新前先登记；unseen.png 已安装成功。' } }
    const saved = parseCandidates(JSON.stringify([candidate]), 800, 500, 4, 3, rows)[0]!
    expect(saved.content).toContain(text)
    expect(saved.content).not.toMatch(/unseen|安装成功|局部代码证据/)
    expect(saved.replaces).toEqual([])
    expect(saved.proof?.sources.map(row => row.kind)).toEqual(['user', 'artifact'])
    expect(parseCandidates(JSON.stringify([{ ...candidate, evidence: [8] }]), 800, 500, 4, 3, rows)).toEqual([])
    expect(parseCandidates(JSON.stringify([{ ...candidate, codeRefs: ['unseen.ts'] }]), 800, 500, 4, 3, rows)).toEqual([])
  })
  it('counts rejected rows individually and admits their valid siblings', () => {
    const counts = newReviewCounts()
    expect(parseCandidates(JSON.stringify([project, { ...project, unknown: true }, { ...project, value: 3 },
      { ...project, evidence: [42] }]), 800, 500, 4, 3, sources, counts)).toHaveLength(1)
    expect(counts).toMatchObject({ proposed: 4, invalid: 1, lowValue: 1, unsupported: 1 })
  })

  const reference = { collection: { id: '/vault', name: '知识集' }, documentId: 'stable-doc',
    path: 'DSH/Notes/规范.md', revision: 'a'.repeat(64) }
  const referenceSource: ExtractionSource = { seq: 42, role: 'tool', tool: 'mcp__knowledge__knowledge_reference',
    text: JSON.stringify(reference), truncated: false, failed: false }
  const sourceFact = { ...project, evidence: [42], codeRefs: ['/vault/DSH/Notes/规范.md'],
    rule: { ...project.rule, instruction: `知识集来源 ${reference.documentId}，修订 ${reference.revision}。使用前解析当前版本。` } }
  const parseReference = (value = sourceFact, source = referenceSource) =>
    parseCandidates(JSON.stringify([value]), 800, 500, 4, 3, [source])

  it('retains exact stable references with a knowledge label and no code-verification claim', () => {
    const entry = parseReference()[0]
    expect(entry?.content).toContain(reference.documentId)
    expect(entry?.content).toContain(reference.revision)
    expect(entry?.content).toContain('知识库稳定引用已核对（保存时，非代码验证）')
    expect(entry?.content).toContain('尚未与当前代码核对')
    expect(entry?.content).not.toContain('局部代码证据')
  })
  it('rejects incomplete, failed, spoofed, or different source-reference evidence', () => {
    expect(parseReference(sourceFact, { ...referenceSource, truncated: true })).toEqual([])
    expect(parseReference(sourceFact, { ...referenceSource, failed: true })).toEqual([])
    expect(parseReference(sourceFact, { ...referenceSource, role: 'assistant' })).toEqual([])
    expect(parseReference(sourceFact, { ...referenceSource, tool: 'echo' })).toEqual([])
    expect(parseReference(sourceFact, { ...referenceSource, text: '{broken' })).toEqual([])
    expect(parseReference({ ...sourceFact, codeRefs: ['/unseen.ts'] })).toEqual([])
    expect(parseReference({ ...sourceFact, rule: { ...sourceFact.rule, instruction: '泛泛的没有来源的规则' } })).toEqual([])
    expect(parseReference(sourceFact, { ...referenceSource, text: JSON.stringify({ ...reference, revision: 'b'.repeat(64) }) })).toEqual([])
  })
  it('labels an actual source-code excerpt separately and excludes a README read from code verification', () => {
    const candidate = { ...project, codeRefs: ['/project/index.ts'] }
    const code: ExtractionSource = { seq: 7, role: 'tool', tool: 'read', text: 'export const value = 1',
      arguments: '{"path":"/project/index.ts"}', truncated: false, failed: false }
    expect(parseCandidates(JSON.stringify([candidate]), 800, 500, 4, 3, [code])[0]?.content).toContain('局部代码证据')
    expect(parseCandidates(JSON.stringify([candidate]), 800, 500, 4, 3,
      [{ ...code, arguments: '{"path":"/project/README.md"}' }])).toEqual([])
  })

})
