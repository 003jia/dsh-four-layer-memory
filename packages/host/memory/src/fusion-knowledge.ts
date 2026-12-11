/** The actual Markdown index used by the agent, and its monthly read/miss counters. @module */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { posix } from 'node:path'
import { bytes, confined, digest, dir, isoDay, liveLinks, locked, read, shift, state, write } from './fusion-files.ts'

export type Tier = 'P0' | 'P1' | 'P2'
export interface Topic { id: string; title: string; description: string; triggers: string[]; tier: Tier; date: string; since: string }
const slug = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u
const columns = '| 档位 | 专题 | 用途 | 触发词 | 原文日期 | 当前档位起始日 |'
function cell(value: string): string {
  if (!value.trim() || /[|\r\n[\]<>]/.test(value)) throw Error('Index cells must be nonempty single lines without Markdown delimiters.')
  return value.trim()
}
const seeds = [
  { id: 'numeric-sources', title: '数字与来源', description: '核实本地记录中的数字', triggers: ['具体数值', '核对数字', '数据口径'], tier: 'P0', body: '回答涉及个人或项目数字的问题时，查当期来源，注明日期和文档位置。' },
  { id: 'memory-review', title: '记忆整理', description: '查日记与摘要的写入规则', triggers: ['记忆整理', '周报', '月报'], tier: 'P1', body: '周报和月报中的结论应当链接到有日期的日记，日记标明会话和事件序号。' },
  { id: 'audit-history', title: '历史审计', description: '回看以往记忆审计', triggers: ['历史审计', '审计归档'], tier: 'P2', body: '查指定月份的审计报告，核对实读次数、漏读记录和调档日期。' },
] as const
export class KnowledgeIndex {
  readonly root: string
  readonly db: ReturnType<typeof state>
  constructor(readonly vault: string, readonly prefix: string, today: string) {
    this.root = dir(vault, prefix)
    this.db = state(this.root, '.state/activity.sqlite')
    this.db.exec('CREATE TABLE IF NOT EXISTS activity (month TEXT, id TEXT, kind TEXT, count INTEGER, PRIMARY KEY(month,id,kind))')
    try {
      locked(this.db, () => {
        if (existsSync(confined(this.root, 'INDEX.md'))) return
        for (const seed of seeds) {
          const path = 'topics/' + seed.id + '.md'
          if (!existsSync(confined(this.root, path))) write(this.root, path, '# ' + seed.title + '\n\n' + today + ' · ' + seed.body + '\n')
        }
        this.save(seeds.map(s => ({ ...s, triggers: [...s.triggers], date: today, since: today })))
      })
    } catch (error) { this.db.close(); throw error }
  }
  topics(): Topic[] {
    const text = read(this.root, 'INDEX.md', 8192)
    if (!text.includes(columns)) throw Error('Unknown knowledge/INDEX.md table. Restore its six columns.')
    const ids = new Set<string>()
    return text.split('\n').filter(line => line.startsWith('|') && line !== columns && !/^\|\s*-/.test(line)).map(line => {
      const [tier, titleLink, description, keywords, date, since, ...rest] = line.slice(1, -1).split('|').map(v => v.trim())
      const match = /^\[([^\]]+)\]\(topics\/([^/()]+)\.md\)$/.exec(titleLink ?? '')
        ?? /^(.+) · topics\/([^/()]+)\.md$/.exec(titleLink ?? '')
      if (!match || !slug.test(match[2]!) || ids.has(match[2]!) || !['P0', 'P1', 'P2'].includes(tier!) || !keywords || !description || rest.length) throw Error('Invalid or duplicate topic row in INDEX.md.')
      ids.add(match[2]!)
      return { id: match[2]!, title: match[1]!, description, triggers: keywords.split('、').map(cell), tier: tier as Tier, date: isoDay(date!), since: isoDay(since!) }
    })
  }
  private format(items: Topic[]): string {
    const rows = items.map(t => '| ' + [t.tier, existsSync(confined(this.root, 'topics/' + t.id + '.md')) ? '[' + cell(t.title) + '](topics/' + t.id + '.md)' : cell(t.title) + ' · topics/' + t.id + '.md', cell(t.description), t.triggers.map(cell).join('、'), isoDay(t.date), isoDay(t.since)].join(' | ') + ' |')
    const archives = readdirSync(dir(this.root, 'topics')).filter(f => /^archive-\d{4}-\d{2}(?:-\d+)?\.md$/.test(f)).sort()
    const archiveLinks = archives.map(f => '- [' + f.slice(0, -3) + '](topics/' + f + ')')
    const text = ['# 知识库索引', '', 'P0 话题相关即读。P1 关键词命中时读。P2 仅在明确询问该专题时读。', '按工作区查月报、周报和日记，可在对话调用 memory_lookup。', '', columns, '| --- | --- | --- | --- | --- | --- |', ...rows, '', ...archiveLinks, ''].join('\n')
    if (bytes(text) > 8192) throw Error('INDEX.md exceeds 8 KiB.')
    return text
  }
  private save(items: Topic[]) { write(this.root, 'INDEX.md', this.format(items)) }
  refreshArchiveLinks() { this.save(this.topics()) }
  /** Register a new P1 topic. Its content is durable before the index references it. */
  register(topic: Omit<Topic, 'tier' | 'since'>, today: string, body: string, source?: string) {
    return locked(this.db, () => {
      if (!slug.test(topic.id) || !topic.triggers.length || topic.triggers.some(v => v.includes('、'))) throw Error('Invalid topic id or keywords.')
      const items = this.topics()
      const key = 'topics/' + topic.id + '.md'
      let content = '# ' + cell(topic.title) + '\n\n' + isoDay(topic.date) + '\n\n' + body.trim() + '\n'
      if (source) {
        if (source.split('/').some(p => p.startsWith('.')) || !/\.(?:md|markdown|txt|pdf)$/i.test(source) || !statSync(confined(this.vault, source)).isFile()) throw Error('Knowledge source is unavailable.')
        const href = posix.relative(this.prefix + '/topics', source).split('/').map(encodeURIComponent).join('/')
        content += '\n[知识库原文](' + href + ')\n'
      }
      content = liveLinks(this.vault, this.prefix + '/' + key, content)
      if (!body.trim() || bytes(content) > 8192) throw Error('Topic must contain text and fit within 8 KiB.')
      const entry: Topic = { ...topic, tier: 'P1', since: isoDay(today) }
      const found = items.find(t => t.id === topic.id)
      if (found) throw Error('This topic is already registered.')
      const next = this.format([...items, entry])
      if (existsSync(confined(this.root, key)) && read(this.root, key, 8192) !== content) throw Error('An existing topic has different content.')
      write(this.root, key, content)
      write(this.root, 'INDEX.md', next)
      return key
    })
  }
  archiveMonth(month: string) {
    isoDay(month + '-01')
    locked(this.db, () => {
      const path = 'topics/archive-' + month + '.md'
      if (!existsSync(confined(this.root, path))) write(this.root, path, '# L4 精简归档 ' + month + '\n\n有精简操作时逐条记录原文件、日期和原文。\n')
      this.refreshArchiveLinks()
    })
  }
  match(query: string): Topic[] {
    const text = query.normalize('NFKC').toLowerCase()
    const hit = (s: string) => text.includes(s.normalize('NFKC').toLowerCase())
    return this.topics().filter(t => {
      const related = [t.title, t.id, ...t.triggers].some(hit)
      return related && (t.tier !== 'P2' || hit('topics/' + t.id + '.md') || /查看|查阅|查一下|查找|翻查|回顾|请读|打开|告诉我|是什么|有哪些|look up|show|read|review|tell me about|what (is|was)/i.test(query))
    }).sort((a, b) => a.tier.localeCompare(b.tier))
  }
  activity(id: string, kind: 'read' | 'miss', day: string) {
    this.db.prepare('INSERT INTO activity VALUES (?,?,?,1) ON CONFLICT(month,id,kind) DO UPDATE SET count=count+1').run(isoDay(day).slice(0, 7), id, kind)
  }
  open(id: string, query: string, today: string, count = true) {
    const topic = this.match(query).find(t => t.id === id)
    if (!topic) throw Error('The current user request does not select this topic. P2 requires an explicit request.')
    const path = this.prefix + '/topics/' + id + '.md'
    const body = read(this.vault, path, 8192)
    const text = liveLinks(this.vault, path, body)
    if (count) this.activity(id, 'read', today)
    const sources = [...text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(m => m[1]!).filter(href => !/^(?:https?:|#)/i.test(href))
      .map(href => posix.normalize(posix.join(posix.dirname(path), decodeURIComponent(href.split('#')[0]!))))
    return { path, date: topic.date, tier: topic.tier, sources, sourceReads: sources.filter(s => /\.(?:md|markdown|txt)$/i.test(s)).map(s => 'source/' + id + '/' + s), text }
  }
  source(id: string, path: string, query: string, day: string, offset: number) {
    const topic = this.open(id, query, day, false)
    if (path.split('/').some(s => s.startsWith('.')) || !topic.sourceReads.includes('source/' + id + '/' + path)) throw Error('Select a current reference returned by this topic.')
    const contents = read(this.vault, path, 1024 * 1024)
    const page = contents.slice(offset, offset + 8000)
    return { path, sourceDate: topic.date, revision: digest(contents), offset, text: page, nextOffset: offset + page.length < contents.length ? offset + page.length : null }
  }
  calibration(month: string, today: string, apply = false) {
    const start = isoDay(month + '-01')
    const prior = shift(start, -1).slice(0, 7)
    const nextMonth = shift(start, 32).slice(0, 7) + '-01'
    if (apply && today < nextMonth) throw Error('Only closed calendar months can change tiers.')
    return locked(this.db, () => {
      const topics = this.topics()
      const count = (id: string, m: string, kind: string) => Number(this.db.prepare('SELECT count FROM activity WHERE month=? AND id=? AND kind=?').get(m, id, kind)?.count ?? 0)
      const rows = topics.map(t => {
        const reads = count(t.id, month, 'read'), misses = count(t.id, month, 'miss')
        let proposed = t.tier
        if (t.since < nextMonth) {
          if (misses) proposed = t.tier === 'P2' ? 'P1' : 'P0'
          else if (!reads && t.since <= prior + '-01' && !count(t.id, prior, 'read')) proposed = t.tier === 'P0' ? 'P1' : 'P2'
        }
        const row = { id: t.id, tier: t.tier, reads, misses, proposed }
        if (apply && t.tier !== proposed) { t.tier = proposed; t.since = today }
        return row
      })
      if (apply) {
        for (const t of topics) {
          const path = this.prefix + '/topics/' + t.id + '.md'
          if (!existsSync(confined(this.vault, path))) continue
          const old = read(this.vault, path, 8192)
          const next = liveLinks(this.vault, path, old)
          if (old !== next) write(this.vault, path, next)
        }
        this.save(topics)
      }
      const files = readdirSync(dir(this.root, 'topics')).filter(f => f.endsWith('.md') && !/^archive-\d{4}-\d{2}(?:-\d+)?\.md$/.test(f))
      const missing = topics.filter(t => !files.includes(t.id + '.md')).map(t => t.id)
      const unregistered = files.filter(f => !topics.some(t => f === t.id + '.md'))
      return { rows, missing, unregistered }
    })
  }
}
