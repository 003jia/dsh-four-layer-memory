/** Memory preferences and local fact editor, driven by injected Host operations. @module */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import type { MemoryListEntry, MemoryId, MemorySnapshot } from '@deepseek-ai/dsh-host-memory/types'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsRuntime, PropsLocale, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import {
  Button,
  IconEditOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  Input,
  Pill,
  StateDot,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import css from './MemorySettings.module.css'
import { MemoryLayersPanel, type MemoryLayerActions } from './MemoryLayersPanel.tsx'
import type { MemoryLocaleKey } from './locales.ts'

/** Host operations and their shared refreshable snapshot. */
export interface MemorySettingsInjected {
  hooks: { memory: SnapshotStore<MemorySnapshot | null> }
  load: () => Promise<void>
  preferences: (enabled: boolean, automatic: boolean) => Promise<void>
  save: (id: MemoryId | null, workspace: string, content: string) => Promise<void>
  remove: (id: MemoryId) => Promise<void>
  extract: (sessionId: SessionId) => Promise<void>
  fusionPreferences: (enabled: boolean) => Promise<void>
  mem0Preferences: (enabled: boolean) => Promise<void>
  prepareMem0: () => Promise<void>
  layers: MemoryLayerActions
}

/** Composed memory settings props. */
export type MemorySettingsProps = PropsRuntime<'settings.section'> & PropsLocale<'settings.memory'> & InjectFace<MemorySettingsInjected>

/** Entry source filters; `shared` selects cross-workspace memories. */
type SourceFilter = 'all' | 'automatic' | 'manual' | 'shared'

/** Locale keys consumed by {@link relativeTime}. */
type TimeKey = 'timeJustNow' | 'timeMinutesAgo' | 'timeHoursAgo' | 'timeDaysAgo'

/** Structured field extracted from a saved memory body for readable display. */
interface MemoryField {
  key: 'scope' | 'rule' | 'reason' | 'verification' | 'evidence'
  labelKey: MemoryLocaleKey
  value: string
}

/** Presentation-only breakdown of one saved memory entry. */
interface ParsedMemory {
  category: { kind: 'convention' | 'preference' | 'custom'; text?: string | undefined } | null
  title: string
  scope: string | null
  excerpt: string
  fields: MemoryField[]
  expandable: boolean
}

const STRUCTURED_FIELDS: ReadonlyArray<{
  key: MemoryField['key']
  labelKey: MemoryLocaleKey
  pattern: RegExp
}> = [
  { key: 'scope', labelKey: 'fieldScope', pattern: /^(?:适用范围|适用|scope)\s*[:：]\s*(.+)$/i },
  { key: 'rule', labelKey: 'fieldRule', pattern: /^(?:执行规则|规则|rules?)\s*[:：]\s*(.+)$/i },
  { key: 'reason', labelKey: 'fieldReason', pattern: /^(?:原因|理由|reasons?)\s*[:：]\s*(.+)$/i },
  { key: 'verification', labelKey: 'fieldVerification', pattern: /^(?:验证方法|验证|核对|checks?|verification)\s*[:：]\s*(.+)$/i },
  { key: 'evidence', labelKey: 'fieldEvidence', pattern: /^(?:依据|来源|evidence|source)\s*[:：]\s*(.+)$/i },
]

/** One editor stays beside its fact; failed saves retain the draft and focus. */
function MemoryEditor({ content, workspace, busy, error, t, onContent, onWorkspace, onSave, onCancel }: {
  content: string
  workspace: string
  busy: boolean
  error: string | null
  t: MemorySettingsProps['t']
  onContent: (value: string) => void
  onWorkspace: (value: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { if (!busy && error !== null) input.current?.focus() }, [busy, error])
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); onSave() }}>
    <label className={css.field}>
      <span className={css.fieldLabel}>{t('content')}</span>
      <textarea
        ref={input}
        className={css.textarea}
        value={content}
        onChange={(event) => { onContent(event.currentTarget.value) }}
        required
        disabled={busy}
        placeholder={t('contentPlaceholder')}
      />
    </label>
    <label className={css.field}>
      <span className={css.fieldLabel}>{t('workspace')}</span>
      <input
        className={css.textInput}
        value={workspace}
        onChange={(event) => { onWorkspace(event.currentTarget.value) }}
        disabled={busy}
      />
    </label>
    {error && <p className={css.inlineError} role="alert">{error}</p>}
    <div className={css.actions}>
      <Button size="sm" variant="primary" disabled={busy || content.trim().length === 0} type="submit">
        {busy ? t('busy') : t('save')}
      </Button>
      <Button size="sm" variant="outline" type="button" disabled={busy} onClick={onCancel}>{t('cancel')}</Button>
    </div>
  </form>
}

/** Describe one entry's age compactly in the active dictionary. */
function relativeTime(updatedAt: number, t: (key: TimeKey) => string): string {
  const minutes = Math.max(0, Math.round((Date.now() - updatedAt) / 60_000))
  const fill = (key: TimeKey) => t(key).replaceAll('{n}', String(minutes))
  if (minutes < 1) return t('timeJustNow')
  if (minutes < 60) return fill('timeMinutesAgo')
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('timeHoursAgo').replaceAll('{n}', String(hours))
  const days = Math.round(hours / 24)
  if (days < 30) return t('timeDaysAgo').replaceAll('{n}', String(days))
  return new Date(updatedAt).toLocaleDateString()
}

/** Split a workspace path into a scannable project name and its full path. */
function formatWorkspace(workspace: string, sharedLabel: string): { name: string; fullPath: string | null } {
  const trimmed = workspace.trim()
  if (trimmed === '') return { name: sharedLabel, fullPath: null }
  const normalized = trimmed.replace(/[\\/]+$/, '')
  const segments = normalized.split(/[\\/]/).filter(Boolean)
  const name = segments.at(-1) ?? trimmed
  return { name, fullPath: normalized }
}

/** Parse a saved memory into category, scannable title, scope, summary and structured fields. */
function parseMemoryEntry(entry: MemoryListEntry): ParsedMemory {
  const content = entry.content.replace(/\r\n?/g, '\n').trim()
  const rawLines = content.split('\n')
  const firstRaw = (rawLines[0] ?? '').trim()
  const remainingLines = rawLines.slice(1).map(line => line.trim()).filter(Boolean)

  let category: ParsedMemory['category'] = null
  let headline = firstRaw

  if (/^(?:【项目规范】|\[Project convention\]\s*)/i.test(headline)) {
    category = { kind: 'convention' }
    headline = headline.replace(/^(?:【项目规范】|\[Project convention\]\s*)/i, '').trim()
  } else {
    const bracketed = /^【([^】]{1,16})】\s*(.+)$/.exec(headline)
    if (bracketed !== null) {
      category = { kind: 'custom', text: bracketed[1]?.trim() }
      headline = bracketed[2]?.trim() ?? headline
    }
  }

  let title = headline
  let inlineBody = ''
  if (remainingLines.length === 0) {
    const colonMatch = /^([^：:。！？!?.]{2,18})[:：]\s*(.+)$/.exec(headline)
    if (colonMatch !== null && (colonMatch[2]?.length ?? 0) >= 8) {
      title = colonMatch[1]?.trim() ?? headline
      inlineBody = colonMatch[2]?.trim() ?? ''
      if (category === null && /风格|偏好|习惯|preference|style/i.test(title)) {
        category = { kind: 'preference' }
      }
    }
  }
  title = title.slice(0, 72)

  const fields: MemoryField[] = []
  const freeLines: string[] = []
  for (const line of remainingLines) {
    const matched = STRUCTURED_FIELDS.find(spec => spec.pattern.test(line))
    if (matched !== undefined) {
      const value = matched.pattern.exec(line)?.[1]?.trim() ?? ''
      if (value !== '') fields.push({ key: matched.key, labelKey: matched.labelKey, value })
    } else {
      freeLines.push(line)
    }
  }

  const scope = fields.find(field => field.key === 'scope')?.value ?? null
  const rule = fields.find(field => field.key === 'rule')?.value ?? null
  const fallbackBody = remainingLines.join('\n')
  const excerpt = rule ?? (freeLines.length > 0 ? freeLines.join('\n') : '')
  const finalExcerpt = excerpt || inlineBody || (fields.length === 0 && content.length > 72 ? content : '')
  const expandable = fields.length > 0 || content.length > 140 || remainingLines.length > 0 || fallbackBody.includes('\n')

  return {
    category,
    title,
    scope,
    excerpt: finalExcerpt,
    fields,
    expandable,
  }
}

/** Keep shared facts first, then order project groups by their latest update. */
function groupEntriesByWorkspace(entries: MemoryListEntry[]): Array<{ workspace: string; entries: MemoryListEntry[] }> {
  const groups = new Map<string, MemoryListEntry[]>()
  for (const entry of entries) {
    const group = groups.get(entry.workspace)
    if (group) group.push(entry)
    else groups.set(entry.workspace, [entry])
  }
  return [...groups].map(([workspace, items]) => ({ workspace, entries: items }))
    .sort((left, right) => {
      if (left.workspace === '') return -1
      if (right.workspace === '') return 1
      return (right.entries[0]?.updatedAt ?? 0) - (left.entries[0]?.updatedAt ?? 0)
    })
}

/** One saved fact with a stable identity, scannable scope/rule summary, and scoped actions. */
function MemoryEntryView({ item, confirming, busy, formOpen, t, onEdit, onRemove, onConfirmRemove, onCancelRemove }: {
  item: MemoryListEntry
  confirming: boolean
  busy: boolean
  formOpen: boolean
  t: MemorySettingsProps['t']
  onEdit: () => void
  onRemove: () => void
  onConfirmRemove: () => void
  onCancelRemove: () => void
}) {
  const parsed = useMemo(() => parseMemoryEntry(item), [item])
  const displayTitle = parsed.title || t('untitledMemory')
  const workspaceLabel = formatWorkspace(item.workspace, t('shared'))
  const confirmButton = useRef<HTMLButtonElement>(null)
  const removeButton = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)
  useEffect(() => {
    if (confirming) confirmButton.current?.focus()
    else if (wasConfirming.current) removeButton.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])

  const categoryText = parsed.category === null
    ? null
    : parsed.category.kind === 'convention'
      ? t('categoryConvention')
      : parsed.category.kind === 'preference'
        ? t('categoryPreference')
        : parsed.category.text ?? null

  return <div className={css.entryHeader}>
    <div className={css.entryMain}>
      <div className={css.entryTitleRow}>
        <h4 className={css.entryTitle} title={displayTitle}>{displayTitle}</h4>
        {categoryText && <Tag tone="info">{categoryText}</Tag>}
        <Tag tone={item.source === 'manual' ? 'success' : 'neutral'}>
          {t(item.source === 'automatic' ? 'automatic' : 'manual')}
        </Tag>
      </div>
      {parsed.scope && <div className={css.scopeLine}>
        <span className={css.scopeLabel}>{t('fieldScope')}</span>
        <span className={css.scopeValue}>{parsed.scope}</span>
      </div>}
      {parsed.excerpt && <p className={css.entryExcerpt}>{parsed.excerpt}</p>}
      <div className={css.entryMeta}>
        <span className={css.scopeBadge} title={item.workspace || t('shared')}>{workspaceLabel.name}</span>
        <span className={css.metaDot} aria-hidden="true">·</span>
        <time className={css.time} dateTime={new Date(item.updatedAt).toISOString()}>
          {t('entryUpdated').replaceAll('{time}', relativeTime(item.updatedAt, t))}
        </time>
      </div>
      {parsed.expandable && <details className={css.disclosure}>
        <summary className={css.disclosureSummary}>
          <span>{t('memoryDetails')}</span>
          {parsed.fields.length > 0 && (
            <span className={css.disclosureCount} aria-hidden="true">{parsed.fields.length}</span>
          )}
        </summary>
        {parsed.fields.length > 0
          ? <dl className={css.fieldList}>
            {parsed.fields.map(field => <div key={field.key} className={css.fieldRow}>
              <dt className={css.fieldKey}>{t(field.labelKey)}</dt>
              <dd className={css.fieldVal}>{field.value}</dd>
            </div>)}
          </dl>
          : <p className={css.fullContent}>{item.content}</p>}
      </details>}
    </div>
    <div className={css.entryActions}>
      <Button
        size="sm"
        variant="ghost"
        icon={<IconEditOutlineRegular size={14} />}
        aria-label={t('editEntry').replaceAll('{title}', displayTitle)}
        disabled={busy || formOpen}
        onClick={onEdit}
      >
        {t('edit')}
      </Button>
      {confirming
        ? <>
          <Button
            ref={confirmButton}
            size="sm"
            variant="primary"
            className={css.dangerBtn}
            data-memory-confirm
            aria-label={t('confirmRemoveEntry').replaceAll('{title}', displayTitle)}
            disabled={busy}
            onClick={onConfirmRemove}
          >
            {t('confirmRemove')}
          </Button>
          <Button size="sm" variant="outline" data-memory-confirm disabled={busy} onClick={onCancelRemove}>
            {t('cancel')}
          </Button>
        </>
        : <Button
          ref={removeButton}
          size="sm"
          variant="ghost"
          className={css.dangerGhostBtn}
          icon={<IconTrashOutlineRegular size={14} />}
          aria-label={t('removeEntry').replaceAll('{title}', displayTitle)}
          disabled={busy || formOpen}
          onClick={onRemove}
        >
          {t('remove')}
        </Button>}
    </div>
  </div>
}

/** Render the dependent preferences, saved facts, and manual extraction. */
export function MemorySettings({ useMemory, useSessions, load, preferences, save, remove, extract,
  fusionPreferences, mem0Preferences, prepareMem0, layers, t }: MemorySettingsProps) {
  const memory = useMemory(value => value)
  const sessions = useSessions(state => state)
  const [selectedSession, setSelectedSession] = useState<SessionId | null>(null)
  const sessionId = selectedSession !== null && sessions.byId[selectedSession] !== undefined
    ? selectedSession : sessions.ids[0]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const savedStatus = useRef<HTMLParagraphElement>(null)
  const [editing, setEditing] = useState<MemoryId | null>(null)
  const [composing, setComposing] = useState(false)
  const [content, setContent] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<SourceFilter>('all')
  const [confirming, setConfirming] = useState<MemoryId | null>(null)
  useEffect(() => { void load().catch(() => { setError(t('error')) }) }, [load, t])
  useEffect(() => { if (notice !== null) savedStatus.current?.focus() }, [notice])
  useEffect(() => {
    if (confirming !== null) {
      const timer = setTimeout(() => {
        const active = document.activeElement
        if (active instanceof Element && active.closest('[data-memory-confirm]')) return
        setConfirming(null)
      }, 4000)
      return () => { clearTimeout(timer) }
    }
  }, [confirming])
  useEffect(() => {
    if (editing !== null && memory !== null && !memory.entries.some(item => item.id === editing)) {
      reset(); setNotice(t('editConflict'))
    }
  }, [editing, memory, t])
  const run = (operation: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    void operation().catch((failure: unknown) => {
      setError(failure instanceof Error ? failure.message : t('error'))
    }).finally(() => { setBusy(false) })
  }
  const reset = () => { setEditing(null); setComposing(false); setContent(''); setWorkspace('') }
  const allEntries = memory?.entries ?? []
  const filterCounts = useMemo(() => {
    let automatic = 0
    let manual = 0
    let shared = 0
    for (const item of allEntries) {
      if (item.source === 'automatic') automatic++
      else manual++
      if (item.workspace === '') shared++
    }
    return { all: allEntries.length, automatic, manual, shared }
  }, [allEntries])
  const entries = useMemo(() => {
    const query = search.trim().toLowerCase()
    return [...allEntries]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .filter((entry) => {
        if (filter === 'automatic' && entry.source !== 'automatic') return false
        if (filter === 'manual' && entry.source !== 'manual') return false
        if (filter === 'shared' && entry.workspace !== '') return false
        return !(query !== '' && !entry.content.toLowerCase().includes(query) && !entry.workspace.toLowerCase().includes(query))
      })
  }, [allEntries, search, filter])
  const entryGroups = useMemo(() => groupEntriesByWorkspace(entries), [entries])
  const totalEntries = allEntries.length
  const filtering = search.trim() !== '' || filter !== 'all'
  const formOpen = composing || editing !== null
  const editor = <MemoryEditor content={content} workspace={workspace} busy={busy} error={error} t={t}
    onContent={setContent} onWorkspace={setWorkspace} onCancel={reset}
    onSave={() => { run(async () => {
      await save(editing, workspace.trim(), content.trim())
      reset(); setFilter('all'); setSearch(''); setNotice(t('saved'))
    }) }} />
  const filters: ReadonlyArray<{ id: SourceFilter; label: string; count: number }> = [
    { id: 'all', label: t('filterAll'), count: filterCounts.all },
    { id: 'automatic', label: t('automatic'), count: filterCounts.automatic },
    { id: 'manual', label: t('manual'), count: filterCounts.manual },
    { id: 'shared', label: t('filterShared'), count: filterCounts.shared },
  ]
  const mem0DotState = memory?.mem0.status === 'ready'
    ? 'done'
    : memory?.mem0.status === 'indexing'
      ? 'ongoing'
      : memory?.mem0.status === 'failed'
        ? 'error'
        : 'idle'

  return <section className={css.section} aria-label={t('title')} aria-busy={busy || (memory === null && error === null)}>
    <header className={css.pageHeader}>
      <div className={css.pageHeading}>
        <div className={css.pageTitleRow}>
          <h2 className={css.pageTitle}>{t('title')}</h2>
          {memory !== null && (
            <span className={css.statusPill}>
              <StateDot state={memory.enabled ? 'done' : 'idle'} size={8} />
              <span>{t(memory.enabled ? 'statusEnabled' : 'statusDisabled')}</span>
            </span>
          )}
        </div>
        <p className={css.pageSubtitle}>{t('subtitle')}</p>
      </div>
    </header>

    <div className={css.settingsCard} role="group" aria-label={t('preferencesGroup')}>
      <div className={css.settingRow}>
        <div className={css.settingCopy}>
          <strong className={css.settingTitle}>{t('enabled')}</strong>
          <p className={css.settingDesc}>{t('enabledDescription')}</p>
        </div>
        <Switch label={t('enabled')} checked={memory?.enabled ?? false} disabled={busy || memory === null}
          onChange={(checked) => { run(() => preferences(checked, memory?.autoExtract ?? true)) }} />
      </div>
      <div className={css.settingRow}>
        <div className={css.settingCopy}>
          <strong className={css.settingTitle}>{t('fusion')}</strong>
          <p className={css.settingDesc}>{t('fusionDescription')}</p>
        </div>
        <Switch label={t('fusion')} checked={memory?.fusionEnabled ?? false} disabled={busy || !memory?.enabled}
          onChange={(checked) => { run(() => fusionPreferences(checked)) }} />
      </div>
      {!memory?.fusionEnabled && <>
      <div className={css.settingRow}>
        <div className={css.settingCopy}>
          <div className={css.settingTitleRow}>
            <strong className={css.settingTitle}>{t('autoExtract')}</strong>
            {!memory?.enabled && <Tag tone="quiet">{t('dependency')}</Tag>}
          </div>
          <p className={css.settingDesc}>{t('autoDescription').replaceAll('{n}', String(memory?.autoExtractTurns ?? '…'))}</p>
        </div>
        <Switch label={t('autoExtract')} checked={memory?.autoExtract ?? true} disabled={busy || !memory?.enabled}
          onChange={(checked) => { run(() => preferences(true, checked)) }} />
      </div>
      <div className={css.settingRow}>
        <div className={css.settingCopy}>
          <div className={css.settingTitleRow}>
            <strong className={css.settingTitle}>{t('mem0')}</strong>
            <span className={css.inlineStatus} role="status">
              <StateDot state={mem0DotState} size={8} />
              <span>{t(memory?.mem0.status === 'ready' ? 'mem0Ready'
                : memory?.mem0.status === 'indexing' ? 'mem0Indexing'
                  : memory?.mem0.status === 'failed' ? 'mem0Failed' : 'mem0Idle')
                .replaceAll('{n}', String(memory?.mem0.indexed ?? 0))}</span>
            </span>
          </div>
          <p className={css.settingDesc}>{t('mem0Description')}</p>
          {memory?.mem0.error && <p className={css.inlineError} role="alert">{t('mem0Fallback')}</p>}
        </div>
        <div className={css.settingControlGroup}>
          <Button size="sm" variant="outline" disabled={busy || !memory?.mem0.enabled} onClick={() => { run(prepareMem0) }}>
            {t('mem0Prepare')}
          </Button>
          <Switch label={t('mem0')} checked={memory?.mem0.enabled ?? true} disabled={busy || memory === null}
            onChange={(checked) => { run(() => mem0Preferences(checked)) }} />
        </div>
      </div>
      </>}
      {!memory?.fusionEnabled && <p className={css.cardFootnote}>{t('storage')}</p>}
    </div>

    {memory?.fusionEnabled && memory.fusionStatus && <section className={css.settingsCard} aria-label={t('fusion')}>
      {([
        ['fusionL4', t('fusionL4Value').replace('{n}', String(memory.fusionStatus.entries)).replace('{c}', String(memory.fusionStatus.characters))],
        ['fusionL3', (memory.fusionStatus.obsidian ? 'Obsidian' : t('fusionLocal')) + ' · P0 ' + memory.fusionStatus.p0 + ' / P1 ' + memory.fusionStatus.p1 + ' / P2 ' + memory.fusionStatus.p2],
        ['fusionL2', t('fusionL2Value').replace('{w}', String(memory.fusionStatus.weekly)).replace('{m}', String(memory.fusionStatus.monthly))],
        ['fusionL1', t('fusionL1Value').replace('{n}', String(memory.fusionStatus.daily))],
      ] as const).map(([label, value]) => <div className={css.settingRow} key={label}>
        <strong className={css.settingTitle}>{t(label)}</strong><span className={css.settingDesc}>{value}</span>
      </div>)}
    </section>}
    {!memory?.fusionEnabled && <>
    <section className={css.listSection} aria-label={t('sectionList')}>
      <div className={css.sectionHead}>
        <div className={css.sectionTitleRow}>
          <h3 className={css.sectionTitle}>{t('sectionList')}</h3>
          {totalEntries > 0 && <Tag tone="neutral">{totalEntries}</Tag>}
        </div>
        <div className={css.sectionActions}>
          <Button
            size="sm"
            variant="ghost"
            icon={<IconRefreshOutlineRegular size={14} />}
            disabled={busy}
            onClick={() => { run(load) }}
            aria-label={t('refresh')}
            title={t('refresh')}
          >
            {t('refresh')}
          </Button>
          {!formOpen && <Button
            size="sm"
            variant="primary"
            icon={<IconPlusOutlineRegular size={14} />}
            disabled={busy || memory === null}
            onClick={() => { setComposing(true); setContent(''); setWorkspace(''); setError(null); setNotice(null) }}
          >
            {t('newList')}
          </Button>}
        </div>
      </div>

      {totalEntries > 0 && <div className={css.toolbar}>
        <Input
          className={css.searchInput ?? ''}
          icon={<IconSearchOutlineRegular size={14} />}
          type="search"
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchPlaceholder')}
          value={search}
          onChange={(event) => { setSearch(event.currentTarget.value) }}
          disabled={busy || formOpen}
        />
        <div className={css.chips} role="group" aria-label={t('filterLabel')}>
          {filters.map(item => <Pill
            key={item.id}
            active={filter === item.id}
            disabled={busy || formOpen}
            aria-pressed={filter === item.id}
            onClick={() => { setFilter(item.id) }}
          >
            <span>{item.label}</span>
            <span className={css.pillCount} aria-hidden="true">{item.count}</span>
          </Pill>)}
        </div>
      </div>}

      {notice && <p ref={savedStatus} className={css.statusBanner} role="status" tabIndex={-1}>{notice}</p>}
      {composing && editor}
      {memory === null && error === null && <div className={css.stateCard} role="status">
        <StateDot state="ongoing" size={14} />
        <p className={css.muted}>{t('listLoading')}</p>
      </div>}
      {memory === null && error !== null && <div className={css.errorCard}>
        <p className={css.inlineError} role="alert">{t('listLoadError')}</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(load) }}>{t('retry')}</Button>
      </div>}
      {memory !== null && totalEntries === 0 && <div className={css.emptyCard}>
        <strong className={css.emptyTitle}>{t('emptyTitle')}</strong>
        <p className={css.emptyHint}>{t('emptyHint')}</p>
      </div>}
      {filtering && totalEntries > 0 && <p className={css.resultCount} role="status">
        {t('resultCount').replaceAll('{shown}', String(entries.length)).replaceAll('{total}', String(totalEntries))}
      </p>}
      {totalEntries > 0 && entries.length === 0 && <div className={css.noResults}>
        <p className={css.muted}>{t('noResults')}</p>
        <Button size="sm" variant="outline" disabled={busy || formOpen} onClick={() => { setSearch(''); setFilter('all') }}>
          {t('clearFilters')}
        </Button>
      </div>}

      <div className={css.entryGroups}>{entryGroups.map((group) => {
        const ws = formatWorkspace(group.workspace, t('shared'))
        return <section key={group.workspace} className={css.entryGroupCard} aria-label={group.workspace || t('shared')}>
          <div className={css.entryGroupHead}>
            <div className={css.entryGroupIdentity}>
              <IconFolderOpenOutlineRegular size={14} className={css.groupIcon} />
              <h4 className={css.entryGroupTitle} title={group.workspace || t('shared')}>{ws.name}</h4>
              {ws.fullPath && ws.fullPath !== ws.name && (
                <span className={css.entryGroupPath} title={ws.fullPath}>{ws.fullPath}</span>
              )}
            </div>
            <Tag tone="neutral">{t('entryGroupCount').replaceAll('{n}', String(group.entries.length))}</Tag>
          </div>
          <ul className={css.entries} aria-label={group.workspace || t('shared')}>{group.entries.map(item => <li
            key={item.id}
            className={editing === item.id ? `${css.entryRow} ${css.entryRowActive}` : css.entryRow}
          >
            {editing === item.id ? editor : <MemoryEntryView
              item={item}
              confirming={confirming === item.id}
              busy={busy}
              formOpen={formOpen}
              t={t}
              onEdit={() => {
                setEditing(item.id); setComposing(false); setContent(item.content); setWorkspace(item.workspace)
                setError(null); setNotice(null)
              }}
              onRemove={() => { setConfirming(item.id) }}
              onConfirmRemove={() => { setConfirming(null); run(async () => { await remove(item.id); setNotice(t('removed')) }) }}
              onCancelRemove={() => { setConfirming(null) }}
            />}
          </li>)}</ul>
        </section>
      })}</div>
    </section>

    <div className={css.settingsCard}>
      <div className={css.extractHead}>
        <div className={css.settingCopy}>
          <div className={css.settingTitleRow}>
            <strong className={css.settingTitle}>{t('sectionExtract')}</strong>
            {memory?.extracting && <span className={css.inlineStatus} role="status">
              <StateDot state="ongoing" size={12} />
              <span>{t('extracting')}</span>
            </span>}
          </div>
          <p className={css.settingDesc}>{t('extractHint')}</p>
        </div>
      </div>
      <div className={css.extractControls}>
        <label className={css.selectField}>
          <span className={css.fieldLabel}>{t('sourceSession')}</span>
          <select
            className={css.select}
            value={sessionId ?? ''}
            disabled={busy || sessions.ids.length === 0}
            onChange={(event) => { setSelectedSession(event.currentTarget.value as SessionId) }}
          >
            {sessions.ids.map(id => <option key={id} value={id}>{sessions.byId[id]?.displayTitle ?? id}</option>)}
          </select>
        </label>
        <Button
          size="sm"
          variant="outline"
          icon={<IconSparkleRegular size={14} />}
          disabled={busy || !memory?.enabled || sessionId === undefined}
          onClick={() => { if (sessionId !== undefined) run(() => extract(sessionId)) }}
        >
          {t('extract')}
        </Button>
      </div>
    </div>

    <MemoryLayersPanel actions={layers} revision={memory} t={t} />
    </>}

    {memory !== null && ((!formOpen && error) || memory.error) && (
      <p className={css.inlineError} role="alert">{(!formOpen && error) || memory.error}</p>
    )}
  </section>
}
