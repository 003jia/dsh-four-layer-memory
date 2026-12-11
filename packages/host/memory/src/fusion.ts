/** Coordinates profile-private evidence and the active Obsidian knowledge index. @module */
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { calendar, bytes, characters, confined, digest, dir, isoDay, locked, read, shift, shorten, write } from './fusion-files.ts'
import { Journal } from './fusion-journal.ts'
import { KnowledgeIndex } from './fusion-knowledge.ts'

export const shelves = { persona: 'persona.md', profile: 'user_profile.md', memory: 'MEMORY.md' } as const
export type Shelf = keyof typeof shelves
const instruction = '四层记忆：先用 memory_lookup 查索引。P0 相关即读，P1 命中才读，P2 明确问到才读。数字核对当期原文并标日期；查背景按月报→周报→日记。知识库证据用 knowledge_read、knowledge_citations（若已安装）。'
function lines(text: string): string[] { return text.split('\n').map(l => l.trim()).filter(l => !!l && !l.startsWith('#')) }
export class Fusion {
  readonly root: string
  readonly journal: Journal
  private shelf: KnowledgeIndex | undefined
  constructor(readonly home: string, readonly zone: string, readonly overrideVault?: string) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    this.root = dir(home, 'four-layer-memory')
    this.journal = new Journal(this.root, zone)
    locked(this.journal.db, () => {
      for (const [key, name] of Object.entries(shelves)) if (!existsSync(confined(this.root, name))) write(this.root, name, '# ' + key + '\n')
    })
  }
  close() { this.shelf?.db.close(); this.journal.db.close() }
  date(now = Date.now()): string { return calendar(now, this.zone).day }
  knowledge(now = Date.now()): KnowledgeIndex {
    const configFile = confined(this.home, 'obsidian-knowledge-config.json')
    let vault = this.overrideVault
    if (!vault && existsSync(configFile)) {
      const config = JSON.parse(readFileSync(configFile, 'utf8')) as { vaultPath?: string; enabled?: boolean }
      if (config.enabled === false) throw Error('Obsidian knowledge is disabled.')
      if (typeof config.vaultPath !== 'string' || !config.vaultPath) throw Error('Invalid Obsidian vault configuration.')
      vault = config.vaultPath
    }
    if (vault?.startsWith('~/')) vault = join(homedir(), vault.slice(2))
    if (vault && !isAbsolute(vault)) throw Error('Expected an absolute Obsidian vault path.')
    const root = vault ? realpathSync(vault) : this.root
    const prefix = vault ? 'DSH/FourLayerMemory/knowledge' : 'knowledge'
    if (!this.shelf || this.shelf.vault !== root || this.shelf.prefix !== prefix) {
      const next = new KnowledgeIndex(root, prefix, this.date(now))
      this.shelf?.db.close()
      this.shelf = next
    }
    return this.shelf
  }
  private standing(replacement?: { name: string; text: string }) {
    const entries = Object.values(shelves).flatMap(name => lines(replacement?.name === name ? replacement.text : read(this.root, name, 8192)))
    const content = entries.join('\n')
    if (entries.length > 10 || characters(content + '\n' + instruction) > 1000) throw Error('L4 exceeds 10 entries or the 1,000-character turn budget.')
    if (entries.some(line => !/^- \d{4}-\d{2}-\d{2} · .+/.test(line))) throw Error('L4 entries must use the documented single-line dated format.')
    return { entries, content }
  }
  pin(shelf: Shelf, text: string, purpose: string, date: string, confirmed: boolean) {
    if (!Object.hasOwn(shelves, shelf) || !confirmed || !purpose.trim() || !text.trim() || /[\r\n]/.test(text + purpose)) throw Error('A confirmed stable, every-turn rule and its purpose are required.')
    if (/^(今天|本次|目前进度|待办|临时决定|进度[:：]|today\b|todo\b|current progress\b)/i.test(text.trim())) throw Error('Store temporary state in the diary.')
    const entry = '- ' + isoDay(date) + ' · ' + text.trim() + '（' + purpose.trim() + '）'
    return locked(this.journal.db, () => {
      const name = shelves[shelf]
      const old = read(this.root, name, 8192)
      if (lines(old).includes(entry)) return entry
      const next = old.trimEnd() + '\n' + entry + '\n'
      this.standing({ name, text: next })
      write(this.root, name, next)
      return entry
    })
  }
  /** Archive to a verified destination and mapping before replacing the active L4 file. */
  archive(shelf: Shelf, exact: string, now: number, confirmed: boolean) {
    if (!confirmed || !Object.hasOwn(shelves, shelf) || !exact.startsWith('- ') || /[\r\n]/.test(exact)) throw Error('Confirm the exact dated L4 entry.')
    const kb = this.knowledge(now)
    return locked(this.journal.db, () => locked(kb.db, () => {
      const name = shelves[shelf], day = this.date(now)
      const file = read(this.root, name, 8192)
      const id = digest(name + '\n' + exact)
      const base = 'topics/archive-' + day.slice(0, 7)
      const mapping = '### ' + id + '\n\n' + day + ' · ' + name + '\n\n' + exact + '\n'
      let key = base + '.md'
      for (let i = 1; ; i++) {
        key = base + (i === 1 ? '' : '-' + i) + '.md'
        const old = existsSync(confined(kb.root, key)) ? read(kb.root, key, 8192) : '# L4 精简归档 ' + day.slice(0, 7) + '\n'
        if (old.includes(mapping)) break
        if (!file.split('\n').includes(exact)) {
          if (existsSync(confined(kb.root, base + '-' + (i + 1) + '.md'))) continue
          throw Error('The exact source entry no longer exists.')
        }
        const next = old.trimEnd() + '\n\n' + mapping
        if (bytes(next) > 8192) continue
        write(kb.root, key, next)
        break
      }
      if (!read(kb.root, key, 8192).includes(mapping)) throw Error('Archive verification failed.')
      kb.refreshArchiveLinks()
      if (file.split('\n').includes(exact)) write(this.root, name, file.split('\n').filter(l => l !== exact).join('\n'))
      return { path: kb.prefix + '/' + key, id }
    }))
  }
  status() {
    const standing = this.standing()
    const kb = this.knowledge()
    const topics = kb.topics()
    const completed = (pattern: string) => Number(this.journal.db.prepare('SELECT count(*) AS n FROM jobs WHERE name GLOB ?').get(pattern)?.n ?? 0)
    return { entries: standing.entries.length, characters: characters(standing.content), p0: topics.filter(t => t.tier === 'P0').length,
      p1: topics.filter(t => t.tier === 'P1').length, p2: topics.filter(t => t.tier === 'P2').length,
      daily: completed('????-??-??'), weekly: completed('????-W??'), monthly: completed('????-??'), obsidian: kb.vault !== this.root }
  }
  context(query: string): string {
    const { content } = this.standing()
    let hint: string
    try {
      const hits = this.knowledge().match(query).filter(t => t.tier === 'P0')
      hint = hits.length ? '\nP0 必读：' + hits.map(t => t.id).join('、') : ''
    } catch { hint = '\nL3 索引暂不可用。' }
    const base = [instruction, content].filter(Boolean).join('\n')
    const room = 1000 - characters(base)
    return base + (room > 0 ? shorten(hint, room) : '')
  }
  lookup(workspace: string, query: string, path?: string, offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid page offset.')
    if (path?.startsWith('memory/')) return this.journal.read(workspace, path, offset)
    const kb = this.knowledge()
    if (!path || path === 'knowledge/INDEX.md') return { topics: kb.match(query).map(t => ({ tier: t.tier, title: t.title, date: t.date, description: t.description, path: 'topics/' + t.id + '.md' })), periods: this.journal.periods(workspace) }
    const source = /^source\/([^/]+)\/(.+)$/.exec(path)
    if (source) return kb.source(source[1]!, source[2]!, query, this.date(), offset)
    const match = /^topics\/([^/]+)\.md$/.exec(path)
    if (!match) throw Error('Use a path returned by memory_lookup.')
    return kb.open(match[1]!, query, this.date())
  }
  audit(month: string, now: number, apply = false) {
    const kb = this.knowledge(now)
    const result = kb.calibration(month, this.date(now), apply)
    kb.archiveMonth(month)
    const usage = this.standing()
    const reports = this.journal.audit(month)
    const details = {
      month, auditedOn: this.date(now), l4Entries: usage.entries.length, l4Characters: characters(usage.content),
      l4Percent: characters(usage.content) / 10, targetPercent: 35, ...result, ...reports,
    }
    const body = ['# 记忆审计 ' + month, '', '审计日 ' + details.auditedOn,
      'L4 ' + details.l4Entries + ' 条，' + details.l4Percent + '%（目标 ≤35%）。',
      '周月报 ' + reports.generated + '/' + reports.expected + '；抽样追溯 ' + reports.traces.filter(t => t.verified).length + '/' + reports.traces.length + '（目标 3 条）。',
      '', '| 专题 | 实读 | 漏读 | 当前档位 | 建议 |', '| --- | --- | --- | --- | --- |',
      ...result.rows.map(t => '| ' + [t.id, t.reads, t.misses, t.tier, t.proposed].join(' | ') + ' |'),
      '', '缺文件：' + (result.missing.join('、') || '无'), '未登记：' + (result.unregistered.join('、') || '无'),
      '', ...reports.traces.map(t => '- ' + t.path + ' · ' + (t.verified ? '已追到会话事件' : '待核对')), ''].join('\n')
    write(this.root, 'audits/' + month + '.md', body)
    return details
  }
  tick(now = Date.now()) {
    this.journal.tick(now)
    const { day, hm } = calendar(now, this.zone)
    const last = shift(day.slice(0, 7) + '-01', -1).slice(0, 7)
    const first = this.journal.db.prepare('SELECT min(day) AS day FROM events').get()?.day
    if (typeof first !== 'string') return
    for (let month = first.slice(0, 7); month <= last; month = shift(month + '-01', 32).slice(0, 7)) {
      if (month === last && day.endsWith('-01') && hm < '10:00') continue
      if (!existsSync(confined(this.root, 'audits/' + month + '.md'))) this.audit(month, now)
    }
  }
}
