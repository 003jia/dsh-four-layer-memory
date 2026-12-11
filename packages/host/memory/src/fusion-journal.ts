/** Session-scoped evidence, deterministic diaries and dated period digests. @module */
import { existsSync, readdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { bytes, calendar, confined, digest, locked, read, shift, shorten, state, weekOf, write } from './fusion-files.ts'

interface Row { day: string; session: string; seq: number; stamp: number; role: string; body: string }
type Period = 'weekly' | 'monthly'
const sections = ['关键决策', '工作进展', '待办', '新发现', '未闭环'] as const
const categories = [
  /决定|约定|确定|统一|采用|agreed|decided|decision/i,
  /已完成|通过|已发布|完成|implemented|verified|finished|passed/i,
  /待办|下一步|计划|准备|todo|next step|will /i,
  /发现|查到|证实|调查|found|discovered|observed/i,
  /未解决|未闭环|待确认|受阻|失败|blocked|failed|unresolved/i,
]
function category(text: string): number {
  if (categories[4]!.test(text)) return 4
  const i = categories.findIndex(rule => rule.test(text))
  return i < 0 ? 1 : i
}
export function spaceOf(workspace: string): string { return digest(workspace).slice(0, 32) }
const directory = (scope: string) => 'workspaces/' + scope + '/memory'
const sessionFile = (session: string) => digest(session).slice(0, 32) + '.md'
export class Journal {
  readonly db: ReturnType<typeof state>
  constructor(readonly root: string, readonly zone: string) {
    this.db = state(root, '.state/journal.sqlite')
    this.db.exec('CREATE TABLE IF NOT EXISTS events (scope TEXT, day TEXT, session TEXT, seq INTEGER, stamp INTEGER, role TEXT, body TEXT, UNIQUE(scope,session,seq)); CREATE INDEX IF NOT EXISTS event_date ON events(scope,day); CREATE TABLE IF NOT EXISTS jobs (scope TEXT, name TEXT, version TEXT, PRIMARY KEY(scope,name));')
  }
  record(workspace: string, session: string, seq: number, stamp: number, role: string, body: string) {
    const { day } = calendar(stamp, this.zone)
    this.db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?)').run(spaceOf(workspace), day, session, seq, stamp, role, body)
  }
  private job(scope: string, name: string, mark: string, work: () => void) {
    if (this.db.prepare('SELECT version FROM jobs WHERE scope=? AND name=?').get(scope, name)?.version === mark) return
    work()
    this.db.prepare('INSERT OR REPLACE INTO jobs VALUES (?,?,?)').run(scope, name, mark)
  }
  private daily(scope: string, day: string, archive: boolean) {
    const root = directory(scope)
    const rows = this.db.prepare('SELECT day,session,seq,stamp,role,body FROM events WHERE scope=? AND day=? ORDER BY stamp,session,seq').all(scope, day) as unknown as Row[]
    const groups = Map.groupBy(rows, r => r.session)
    if (archive) {
      const paths: string[] = []
      for (const [id, events] of groups) {
        const path = day + '/' + sessionFile(id)
        const content = events.map(r => '<a id="event-' + r.seq + '"></a>\n\n## ' + r.role + ' · ' + new Date(r.stamp).toISOString() + ' · #' + r.seq + '\n\n' + r.body).join('\n\n')
        write(this.root, root + '/conversations/' + path, '# ' + day + ' · ' + id + '\n\n' + content + '\n')
        paths.push('- [' + id.replace(/[\r\n[\]]/g, ' ') + '](' + path + ')')
      }
      write(this.root, root + '/conversations/' + day + '.md', '# ' + day + '\n\n' + paths.join('\n') + '\n')
    }
    const buckets: string[][] = sections.map(() => [])
    for (const row of rows) {
      if (row.role !== 'user' && row.role !== 'assistant') continue
      const path = 'conversations/' + day + '/' + sessionFile(row.session)
      const source = row.session.replace(/[\r\n[\]]/g, ' ') + ' #' + row.seq
      const cite = archive ? '[' + source + '](' + path + '#event-' + row.seq + ')' : source
      for (const line of row.body.split(/\n+/).map(t => t.trim()).filter(Boolean)) {
        const text = shorten(line, 210).replace(/[\r\n]/g, ' ')
        buckets[category(text)]!.push('- ' + text + ' — ' + cite)
      }
    }
    const text = sections.map((title, i) => '## ' + title + '\n\n' + (buckets[i]!.join('\n') || '（无记录）')).join('\n\n')
    write(this.root, root + '/' + day + '.md', '# ' + day + '\n\n' + text + '\n')
  }
  private summary(scope: string, period: Period, key: string, days: string[]) {
    const root = directory(scope)
    const weekly = period === 'weekly'
    const labels = weekly ? ['做了什么', '关键结论', '变化', '未闭环'] : ['主线', '时间线', '周报', '结论', '未闭环', '健康']
    const lists: string[][] = labels.map(() => [])
    const lines = (i: number, value: string) => lists[i]!.push(value)
    for (const day of days) {
      const diary = read(this.root, root + '/' + day + '.md')
      const link = '[' + day.slice(5) + '](../' + day + '.md)'
      const found = new Set<number>()
      for (const block of diary.split(/^## /m).slice(1)) {
        const [name, ...body] = block.split('\n')
        const i = sections.findIndex(s => s === name)
        const example = body.find(l => l.startsWith('- '))
        if (!example || i < 0) continue
        const excerpt = shorten(example.slice(2).split(' — ')[0]!, 72)
        const target = weekly ? [1, 0, 3, 2, 3][i]! : [3, 0, 4, 0, 4][i]!
        lines(target, '- ' + link + ' ' + excerpt)
        if (!weekly && /健康|睡眠|运动|health|sleep/i.test(excerpt)) lines(5, '- ' + link + ' ' + excerpt)
        found.add(i)
      }
      if (!weekly) lines(1, '- ' + link + (found.size ? ' 有对话记录' : ' 工具记录'))
      if (!weekly) {
        const week = weekOf(day).id
        const path = 'weekly/' + week + '.md'
        const ref = '- [' + week + '](../' + path + ')'
        if (existsSync(confined(this.root, root + '/' + path)) && !lists[2]!.includes(ref)) lines(2, ref)
      }
    }
    const budget = weekly ? 2048 : 3072
    // Reserve headings and share space across categories before giving spare bytes to extra rows.
    const selected: string[][] = labels.map(() => [])
    const render = () => '# ' + key + '\n\n' + labels.map((s, i) => '## ' + s + '\n\n' + (selected[i]!.join('\n') || '（无记录）')).join('\n\n') + '\n'
    for (let round = 0; round < Math.max(...lists.map(l => l.length)); round++) {
      for (const [i, part] of lists.entries()) {
        const candidate = part[round]
        if (candidate === undefined) continue
        selected[i]!.push(candidate)
        if (bytes(render()) > budget) selected[i]!.pop()
      }
    }
    write(this.root, root + '/' + period + '/' + key + '.md', render())
  }
  /** Reconcile closed periods and late arrivals on startup and on the host timer. */
  tick(now: number) {
    const { day: today, hm } = calendar(now, this.zone)
    locked(this.db, () => {
      const dates = this.db.prepare('SELECT scope,day,max(rowid) AS revision FROM events GROUP BY scope,day ORDER BY scope,day').all() as unknown as {scope: string; day: string; revision: number}[]
      for (const [scope, rows] of Map.groupBy(dates, d => d.scope)) {
        const available = rows.filter(r => r.day < today || (r.day === today && (hm >= '23:00' || (weekOf(today).end === today && hm >= '22:00'))))
        const mark = (r: typeof rows[number]) => r.revision + '/' + (r.day < today || hm >= '23:30' ? 'raw' : 'day')
        for (const r of available) this.job(scope, r.day, mark(r), () => this.daily(scope, r.day, r.day < today || hm >= '23:30'))
        for (const kind of ['weekly', 'monthly'] as const) {
          for (const [id, group] of Map.groupBy(available, r => kind === 'weekly' ? weekOf(r.day).id : r.day.slice(0, 7))) {
            const due = kind === 'weekly' ? weekOf(group[0]!.day).end : shift(id + '-01', 32).slice(0, 7) + '-01'
            if (due > today || (due === today && hm < (kind === 'weekly' ? '22:00' : '09:00'))) continue
            const days = group.map(r => r.day)
            const weeks = kind === 'monthly' ? [...new Set(days.map(d => weekOf(d).id))].filter(w => existsSync(confined(this.root, directory(scope) + '/weekly/' + w + '.md'))) : []
            this.job(scope, id, group.map(mark).join(',') + weeks.join(','), () => this.summary(scope, kind, id, days))
          }
        }
      }
    })
  }
  periods(workspace: string) {
    const root = directory(spaceOf(workspace))
    return ['monthly', 'weekly'].flatMap(kind => {
      const path = confined(this.root, root + '/' + kind + '/.anchor')
      if (!existsSync(dirname(path))) return []
      const latest = readdirSync(dirname(path)).filter(f => /^\d{4}-(?:W\d\d|\d\d)\.md$/.test(f)).sort().at(-1)
      return latest ? ['memory/' + kind + '/' + latest] : []
    })
  }
  read(workspace: string, path: string, offset: number) {
    if (!/^memory\/(?:(?:weekly\/\d{4}-W\d{2}|monthly\/\d{4}-\d{2})|\d{4}-\d{2}-\d{2}|conversations\/\d{4}-\d{2}-\d{2}(?:\/[a-f0-9]{32})?)\.md$/.test(path)) throw Error('Invalid workspace memory path.')
    const text = read(this.root, 'workspaces/' + spaceOf(workspace) + '/' + path)
    const slice = text.slice(offset, offset + 8000)
    return { path, offset, text: slice, nextOffset: offset + slice.length < text.length ? offset + slice.length : null }
  }
  audit(month: string) {
    const days = this.db.prepare('SELECT DISTINCT scope,day FROM events WHERE day LIKE ? ORDER BY day,scope').all(month + '-%') as unknown as {scope: string; day: string}[]
    const expected = new Set<string>()
    const traces: { path: string; verified: boolean }[] = []
    for (const {scope, day} of days) {
      const root = directory(scope)
      expected.add(root + '/weekly/' + weekOf(day).id + '.md')
      expected.add(root + '/monthly/' + month + '.md')
      const report = root + '/monthly/' + month + '.md'
      if (traces.length >= 3 || !existsSync(confined(this.root, report))) continue
      const diary = root + '/' + day + '.md'
      if (!existsSync(confined(this.root, diary))) continue
      const monthText = read(this.root, report)
      const dailyText = read(this.root, diary)
      for (const line of monthText.split('\n').filter(l => l.includes('](../' + day + '.md) '))) {
        const quote = line.split('.md) ')[1]!
        if (quote.length < 2) continue
        const original = dailyText.split('\n').find(l => l.startsWith('- ' + quote.replace(/…$/, '')))
        if (!original) continue
        const pointer = /\[.*? #(\d+)\]\((conversations\/[^)]+\.md)#event-\d+\)$/.exec(original)
        const verified = !!pointer && existsSync(confined(this.root, root + '/' + pointer[2]!))
          && read(this.root, root + '/' + pointer[2]!).split('\n').some(l => l.startsWith('## ') && l.endsWith(' · #' + pointer[1]))
        traces.push({ path: diary, verified })
        if (traces.length === 3) break
      }
    }
    return { expected: expected.size, generated: [...expected].filter(p => existsSync(confined(this.root, p))).length, traces }
  }
}
