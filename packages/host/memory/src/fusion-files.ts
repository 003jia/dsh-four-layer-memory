/** Filesystem and calendar primitives shared by the portable memory layers. @module */
import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const bytes = (value: string): number => Buffer.byteLength(value)
export const characters = (value: string): number => Array.from(value).length
export const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
export function shorten(value: string, room: number): string {
  const points = Array.from(value)
  return points.length <= room ? value : points.slice(0, Math.max(0, room - 1)).join('') + '…'
}
export function isoDay(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value + 'T12:00Z').toISOString().slice(0, 10) !== value) throw Error('Expected YYYY-MM-DD.')
  return value
}
export function shift(day: string, days: number): string {
  const date = new Date(isoDay(day) + 'T12:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
export function calendar(now: number, zone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const get = (key: string) => parts.find(part => part.type === key)!.value
  return { day: get('year') + '-' + get('month') + '-' + get('day'), hm: get('hour') + ':' + get('minute') }
}
export function weekOf(day: string) {
  const weekday = new Date(day + 'T12:00Z').getUTCDay() || 7
  const end = shift(day, 7 - weekday)
  const thursday = shift(end, -3)
  const year = thursday.slice(0, 4)
  const week = Math.floor((Date.parse(thursday) - Date.parse(year + '-01-01')) / 604800000) + 1
  return { end, id: year + '-W' + String(week).padStart(2, '0') }
}
/** All descendants are checked individually, including missing write targets. */
export function confined(root: string, path: string, createParents = false): string {
  if (isAbsolute(path) || path.includes('\\') || path.includes('\0') || path.split('/').some(x => !x || x === '.' || x === '..')) throw Error('Invalid relative path.')
  let current = realpathSync(root)
  const parts = path.split('/')
  for (const [i, part] of parts.entries()) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink() || (stat && (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()))) throw Error('Expected a regular file under the configured directory.')
    if (!stat && createParents && i < parts.length - 1) mkdirSync(current, { recursive: true, mode: 0o700 })
  }
  return current
}
export function dir(root: string, subpath: string): string {
  return dirname(confined(root, subpath + '/.anchor', true))
}
export function read(root: string, key: string, limit = Infinity): string {
  const fd = openSync(confined(root, key), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (Number.isFinite(limit)) {
      const stats = fstatSync(fd)
      if (stats.size > limit) throw Error(key + ' exceeds ' + limit + ' bytes.')
    }
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}
export function write(root: string, key: string, value: string): void {
  const file = confined(root, key, true)
  const tmp = file + '.' + randomUUID() + '.tmp'
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try { writeFileSync(fd, value); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(tmp, file)
  } finally { if (existsSync(tmp)) unlinkSync(tmp) }
}
export function state(root: string, name: string): DatabaseSync {
  const file = confined(root, name, true)
  const fd = openSync(file, constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDWR, 0o600)
  closeSync(fd)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=5000')
  return db
}
export function locked<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try { const result = fn(); db.exec('COMMIT'); return result }
  catch (error) { db.exec('ROLLBACK'); throw error }
}
/** Keep broken local Markdown references readable, without writing outside managed files. */
export function liveLinks(root: string, key: string, text: string): string {
  const base = realpathSync(root)
  const file = confined(root, key)
  return text.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (full: string, title: string, href: string) => {
    if (/^(https?:\/\/|#)/i.test(href)) return full
    try {
      const relative = resolve(dirname(file), decodeURIComponent(href.split('#')[0]!)).slice(base.length + 1)
      const target = resolve(dirname(file), decodeURIComponent(href.split('#')[0]!))
      return target.startsWith(base + sep) && existsSync(confined(base, relative.split(sep).join('/'))) ? full : title
    } catch { return title }
  })
}
