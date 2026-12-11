import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Fusion } from '../src/fusion.ts'
import { bytes, weekOf } from '../src/fusion-files.ts'
import { spaceOf } from '../src/fusion-journal.ts'

let root: string, vault: string, fusion: Fusion
const date = '2026-10-01'
const time = (s: string) => Date.parse(s + 'Z')
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-fusion-'))
  vault = join(root, 'vault')
  mkdirSync(vault)
  writeFileSync(join(root, 'obsidian-knowledge-config.json'), JSON.stringify({ enabled: true, vaultPath: vault }))
  fusion = new Fusion(root, 'UTC')
})
afterEach(() => { fusion.close(); rmSync(root, { recursive: true, force: true }) })

it('returns pointers first, then dated topic and changed source bytes; limits P2 to an explicit user request', () => {
  const kb = fusion.knowledge(time(date))
  writeFileSync(join(vault, 'Policy.md'), '2026-10-01\nSynthetic ceiling 42.')
  const path = kb.register({ id: 'limit', title: '容量', description: '查容量口径', triggers: ['容量'], date }, date, '先查原文。', 'Policy.md')
  const prompt = fusion.context('核对数字，容量是多少？')
  expect(prompt).toContain('P0 必读：numeric-sources')
  expect(prompt).not.toMatch(/Synthetic|先查原文/)
  expect(fusion.lookup('A', '容量')).toMatchObject({ topics: [{ path, tier: 'P1' }] })
  const response = fusion.lookup('A', '容量', path)
  expect(response).toMatchObject({ sources: ['Policy.md'], date })
  writeFileSync(join(vault, 'Policy.md'), '2026-10-02\nSynthetic ceiling 43.')
  expect(fusion.lookup('A', '容量', 'source/limit/Policy.md')).toMatchObject({ text: expect.stringContaining('43') })
  expect(() => fusion.lookup('A', '容量', 'source/limit/other.md')).toThrow()
  expect(() => fusion.lookup('A', '提到了历史审计和天气', 'topics/audit-history.md')).toThrow(/P2/)
  expect(fusion.lookup('A', '查看历史审计', 'topics/audit-history.md')).toMatchObject({ tier: 'P2' })
  rmSync(join(vault, 'Policy.md'))
  expect(fusion.lookup('A', '容量', path)).toMatchObject({ sources: [], text: expect.not.stringContaining('](..') })
})
it('separates workspaces and session evidence, reconciles late events, boundaries and ISO weeks without duplicates', () => {
  const cwd = '/synthetic/A', day = '2026-11-29'
  for (const [sid, role, text] of [['one','user','决定采用日记。'],['two','assistant','已完成演练。'],['three','assistant','发现容量变化。']] as const)
    fusion.journal.record(cwd, sid, 1, time(day + 'T21:00'), role, text)
  fusion.journal.record('/synthetic/B', 'other', 1, time(day + 'T21:00'), 'user', '第二个工作区私有样本。')
  fusion.tick(time(day + 'T21:59'))
  expect(fusion.journal.periods(cwd)).toEqual([])
  fusion.tick(time(day + 'T22:00'))
  expect(fusion.journal.periods(cwd)).toEqual(['memory/weekly/2026-W48.md'])
  const raw = 'memory/conversations/' + day + '.md'
  expect(() => fusion.journal.read(cwd,raw,0)).toThrow()
  fusion.tick(time(day + 'T23:30'))
  const event = '未闭环的确认项。'
  for (let i = 0; i < 2; i++) fusion.journal.record(cwd, 'one', 3, time(day + 'T23:50'), 'user', event)
  fusion.tick(time('2026-12-01T08:59'))
  expect(fusion.journal.periods(cwd)[0]).toContain('weekly')
  fusion.tick(time('2026-12-01T09:00'))
  expect(fusion.journal.periods(cwd)[0]).toBe('memory/monthly/2026-11.md')
  const diary = fusion.journal.read(cwd, 'memory/' + day + '.md', 0).text
  expect(diary.split(event)).toHaveLength(2)
  expect(diary).not.toContain('第二个工作区')
  expect(fusion.journal.read(cwd, raw, 0).text.match(/\.md\)/g)).toHaveLength(3)
  expect(bytes(fusion.journal.read(cwd, 'memory/weekly/2026-W48.md', 0).text)).toBeLessThanOrEqual(2048)
  expect(bytes(fusion.journal.read(cwd, 'memory/monthly/2026-11.md', 0).text)).toBeLessThanOrEqual(3072)
  fusion.tick(time('2026-12-01T10:00'))
  expect(fusion.audit('2026-11', time('2026-12-01T11:00'))).toMatchObject({ traces: Array.from({length:3}, () => ({verified:true})) })
  expect(existsSync(join(fusion.root, 'audits/2026-11.md'))).toBe(true)
  expect(weekOf('2027-01-01').id).toBe('2026-W53')
  expect(spaceOf(cwd)).not.toBe(spaceOf('/synthetic/B'))
})
it('requires confirmation, dates and space for L4, and preserves the original when archiving fails', () => {
  expect(() => fusion.pin('memory','规则','用途',date,false)).toThrow()
  expect(() => fusion.pin('memory','待办测试','用途',date,true)).toThrow()
  expect(() => fusion.pin('memory','长'.repeat(1001),'用途',date,true)).toThrow()
  const entry = fusion.pin('memory','以中文回答','日常交流',date,true)
  expect(fusion.context('天气')).toContain(entry)
  const kb = fusion.knowledge()
  const path = join(kb.root,'topics/archive-2026-12.md')
  symlinkSync(join(root,'unrelated'),path)
  expect(() => fusion.archive('memory',entry,time('2026-12-01'),true)).toThrow()
  expect(readFileSync(join(fusion.root,'MEMORY.md'),'utf8')).toContain(entry)
  rmSync(path)
  const receipt = fusion.archive('memory',entry,time('2026-12-01'),true)
  expect(readFileSync(join(vault,receipt.path),'utf8')).toContain(entry)
  expect(fusion.context('天气')).not.toContain(entry)
  expect(fusion.archive('memory',entry,time('2026-12-01'),true)).toEqual(receipt)
  for(let i=0;i<10;i++) fusion.pin('profile','偏好 '+i,'用途',date,true)
  expect(() => fusion.pin('profile','额外','用途',date,true)).toThrow(/10/)
  expect(Array.from(fusion.context('具体数值')).length).toBeLessThanOrEqual(1000)
})
it('calibrates using observed misses and two full zero-hit months once, with a review before changes', () => {
  const kb = fusion.knowledge(time('2026-09-01'))
  kb.activity('memory-review','miss','2026-11-12')
  const before = kb.calibration('2026-11','2026-12-01').rows
  expect(before.find(t=>t.id==='memory-review')).toMatchObject({tier:'P1',proposed:'P0',misses:1})
  expect(before.find(t=>t.id==='numeric-sources')).toMatchObject({tier:'P0',proposed:'P1'})
  kb.calibration('2026-11','2026-12-01',true)
  kb.calibration('2026-11','2026-12-01',true)
  expect(kb.topics().find(t=>t.id==='numeric-sources')?.tier).toBe('P1')
  expect(kb.topics().find(t=>t.id==='memory-review')?.tier).toBe('P0')
})
it('reloads the current vault configuration and refuses escaped or hidden sources', () => {
  const kb = fusion.knowledge()
  symlinkSync(root,join(vault,'outside'))
  const t = { id:'x',title:'X',description:'sample',triggers:['sample'],date }
  expect(() => kb.register(t,date,'body','outside/obsidian-knowledge-config.json')).toThrow()
  writeFileSync(join(root, 'obsidian-knowledge-config.json'),JSON.stringify({enabled:false,vaultPath:vault}))
  expect(() => fusion.lookup('A','具体数值')).toThrow(/disabled/)
})
