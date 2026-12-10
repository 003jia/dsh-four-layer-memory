/** Preview the active layers and review local Dreaming batches. @module */
import { useEffect, useState } from 'react'
import { Button, Switch, Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DreamReport, MemoryEntry, MemoryId, MemoryLayersSnapshot, MemorySourceView } from '@deepseek-ai/dsh-host-memory/types'
import type { MemoryLocaleKey } from './locales.ts'
import css from './MemorySettings.module.css'

export interface MemoryLayerActions {
  inspect: () => Promise<MemoryLayersSnapshot>
  source: (id: MemoryId, seq: number) => Promise<MemorySourceView>
  preview: (workspace: string) => Promise<DreamReport>
  applyBatch: (id: string) => Promise<MemoryLayersSnapshot>
  undoBatch: (id: string) => Promise<MemoryLayersSnapshot>
  schedule: (enabled: boolean, workspace: string) => Promise<MemoryLayersSnapshot>
}

function downloadReport(report: DreamReport): void {
  const rows = report.actions.map(action => '- ' + action.kind + ' · ' + action.title + ' · ' + action.id
    + (action.target === undefined ? '' : ' → ' + action.target))
  const text = ['# DREAMS', '', new Date(report.createdAt).toISOString(), report.id, report.workspace, '', ...rows].join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'DREAMS.md'
  link.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
}

const DREAM_TONES: Record<DreamReport['actions'][number]['kind'], TagTone> = {
  correct: 'warning',
  review: 'warning',
  promote: 'success',
  archive: 'neutral',
  merge: 'info',
  link: 'info',
}

function ReviewReceipt({ review, t }: { review: NonNullable<MemoryLayersSnapshot['lastReview']>; t: (key: MemoryLocaleKey) => string }) {
  const reasons = ([
    ['lowValue', 'reviewLowValue'], ['invalid', 'reviewInvalid'], ['unsupported', 'reviewUnsupported'],
    ['protected', 'reviewProtected'], ['limit', 'reviewLimit'],
  ] as const).filter(([field]) => review[field] > 0)
  return <>
    <span>{t('reviewSummary').replace('{date}', new Date(review.at).toLocaleString())
      .replace('{proposed}', String(review.proposed)).replace('{saved}', String(review.saved))
      .replace('{duplicate}', String(review.duplicate))}</span>
    {reasons.length > 0 && <span> · {t('reviewFilters')} · {reasons.map(([field, label]) => t(label) + ' ' + review[field]).join(' · ')}</span>}
  </>
}

/** The browser displays snapshots. Preview/apply and source validation belong to Host. */
export function MemoryLayersPanel({ actions, revision, t }: {
  actions: MemoryLayerActions
  revision: object | null
  t: (key: MemoryLocaleKey) => string
}) {
  const [view, setView] = useState<MemoryLayersSnapshot | null>(null)
  const [scope, setScope] = useState<string | null>(null)
  const [preview, setPreview] = useState<DreamReport | null>(null)
  const [source, setSource] = useState<MemorySourceView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    void actions.inspect().then((value) => { if (current) { setView(value); setError(null) } }, (cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { current = false }
  }, [actions, revision])
  const run = (operation: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    void operation().catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }
  const scopes = [...new Set([...(view?.scenes ?? []).map(scene => scene.workspace),
    ...(view?.archives ?? []).map(row => row.entry.workspace), view?.scheduledWorkspace ?? '', ''])]
  const workspace = scope !== null && scopes.includes(scope) ? scope : scopes.find(value => value !== '') ?? ''
  const scenes = view?.scenes.filter(scene => scene.workspace === workspace) ?? []
  const archived = view?.archives.filter(row => row.entry.workspace === workspace) ?? []
  const proposed = preview?.workspace === workspace ? preview
    : view?.scheduledPreview?.workspace === workspace && view.scheduledPreview.id !== view.lastDream?.id ? view.scheduledPreview : null
  const committed = view?.lastDream?.workspace === workspace ? view.lastDream : null
  const actionLabels = { correct: 'dreamCorrect', review: 'dreamReview', promote: 'dreamPromote', archive: 'dreamArchive',
    merge: 'dreamMerge', link: 'dreamLink' } as const
  const archiveLabels = { archive: 'archiveReasonArchive', merge: 'archiveReasonMerge', superseded: 'archiveReasonSuperseded' } as const
  const item = (entry: MemoryEntry, archive?: MemoryLayersSnapshot['archives'][number]) => {
    const entryTitle = entry.detail?.title || entry.content.split('\n')[0] || t('untitledMemory')
    return <li key={entry.id} className={css.layerItem}>
      <div className={css.layerItemHead}>
        <div className={css.layerItemTitleRow}>
          <strong className={css.layerItemTitle}>{entryTitle}</strong>
          {archive && <Tag tone="neutral">{t(archiveLabels[archive.reason])}</Tag>}
        </div>
        <span className={css.layerItemMeta}>
          {t('eventDate')} {entry.detail?.occurredOn ?? t('eventUnknown')} · {t('recordDate')} {new Date(entry.detail?.recordedAt ?? entry.updatedAt).toLocaleDateString()}
          {archive ? ` · ${t('archivedAt').replaceAll('{date}', new Date(archive.at).toLocaleDateString())}` : ''}
        </span>
      </div>
      <div className={css.layerItemBody}>
        <p className={css.layerItemText}>{entry.content}</p>
        {(entry.detail?.evidence ?? []).length > 0 && <div className={css.actions}>
          {(entry.detail?.evidence ?? []).map(locator => <Button key={locator.seq} size="sm" variant="outline" disabled={busy}
            aria-label={`${t('showEvidence')} #${locator.seq} · ${entryTitle}`} onClick={() => {
              setSource(null)
              run(async () => { setSource(await actions.source(entry.id, locator.seq)) })
            }}>{t('showEvidence')} #{locator.seq}</Button>)}
        </div>}
      </div>
    </li>
  }
  return <>
    {view && <p className={css.settingDesc} role="status">
      {view.lastReview ? <ReviewReceipt review={view.lastReview} t={t} /> : t('reviewNone')}
    </p>}
    <details className={css.layersCard} data-memory-layers>
    <summary className={css.layerSummary}>
      <span className={css.layerSummaryTitle}>{t('layerTitle')}</span>
      {view !== null && <span className={css.layerSummaryMeta}>
        {t('layerCounts')
          .replace('{scenes}', String(scenes.length))
          .replace('{pinned}', String(scenes.filter(scene => scene.pinnedAt !== null).length))
          .replace('{archives}', String(archived.length))}
      </span>}
    </summary>
    <div className={css.layerBody}>
      <p className={css.settingDesc}>{t('layerDescription')}</p>
      <div className={css.extractControls}>
        <label className={css.selectField}>
          <span className={css.fieldLabel}>{t('workspace')}</span>
          <select className={css.select} value={workspace} onChange={(event) => {
            setScope(event.currentTarget.value); setPreview(null); setSource(null); setError(null)
          }} disabled={busy || view === null}>
            {scopes.map(value => <option key={value} value={value}>{value || t('shared')}</option>)}
          </select>
        </label>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(async () => { setView(await actions.inspect()) }) }}>
          {t('refresh')}
        </Button>
      </div>
      {view === null && error === null && <p className={css.muted} role="status">{t('layerLoading')}</p>}
      {view !== null && <>
        {scenes.length === 0 && archived.length === 0 && <div className={css.layerEmpty}>
          <strong className={css.emptyTitle}>{t('layersEmptyTitle')}</strong>
          <p className={css.emptyHint}>{t('layersEmptyHint')}</p>
        </div>}
        {scenes.map(scene => <details key={scene.id} className={css.layerGroup}>
          <summary className={css.layerGroupSummary}>
            <div className={css.layerGroupHead}>
              <span className={css.layerGroupTitle}>{scene.title}</span>
              <div className={css.layerBadges}>
                <Tag tone="neutral">{t('sceneEntryCount').replaceAll('{n}', String(scene.recordIds.length))}</Tag>
                <Tag tone="quiet">{t('sceneHeat')} {scene.heat}</Tag>
                {scene.pinnedAt !== null && <Tag tone="success">{t('scenePinned')}</Tag>}
              </div>
            </div>
          </summary>
          <ul className={css.layerList}>{scene.recordIds.flatMap((id) => {
            const entry = view.entries.find(row => row.id === id)
            return entry === undefined ? [] : [item(entry)]
          })}</ul>
          {scene.related.length > 0 && <p className={css.muted}>{t('sceneLinks')} {scene.related.flatMap((id) => {
            const linked = scenes.find(value => value.id === id)
            return linked === undefined ? [] : ['[[' + linked.title + ']]']
          }).join(' · ')}</p>}
        </details>)}
        {archived.length > 0 && <details className={css.layerGroup}>
          <summary className={css.layerGroupSummary}>
            <div className={css.layerGroupHead}>
              <span className={css.layerGroupTitle}>{t('archives')}</span>
              <Tag tone="neutral">{t('entryGroupCount').replaceAll('{n}', String(archived.length))}</Tag>
            </div>
          </summary>
          <ul className={css.layerList}>{archived.map(row => item(row.entry, row))}</ul>
        </details>}
        {source !== null && <div className={css.evidenceCard} role="region" aria-label={t('showEvidence')}>
          <div className={css.evidenceHead}>
            <span className={css.layerItemMeta}>{t('showEvidence')} #{source.evidence.seq} · {new Date(source.evidence.time).toLocaleString()}</span>
            <Button size="sm" variant="ghost" onClick={() => { setSource(null) }}>{t('cancel')}</Button>
          </div>
          {source.origin === 'saved' && <p className={css.muted}>{t('storedExcerpt')}</p>}
          <pre className={css.sourceText} tabIndex={0} aria-label={t('evidenceContent')}>{source.text}</pre>
        </div>}
        <div className={css.dreamBox}>
          <div className={css.dreamHead}>
            <div className={css.settingCopy}>
              <strong className={css.settingTitle}>{t('dreamingTitle')}</strong>
              <p className={css.settingDesc}>{t('dreamDescription')}</p>
            </div>
          </div>
          <div className={css.dreamControls}>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { run(async () => { setPreview(await actions.preview(workspace)) }) }}>
              {t('dreamPreview')}
            </Button>
            <div className={css.dreamScheduleWrap}>
              <span className={css.layerItemMeta}>{t('dreamSchedule').replace('03:00', '03:00 · ' + view.timeZone)}</span>
              <Switch label={t('dreamSchedule')} checked={view.scheduled && view.scheduledWorkspace === workspace} disabled={busy}
                onChange={(enabled) => { run(async () => { setView(await actions.schedule(enabled, workspace)) }) }} />
            </div>
          </div>
          {proposed !== null && <div className={css.dreamResult} role="region" aria-label={t('dreamPreview')}>
            {proposed.actions.length === 0
              ? <p className={css.muted}>{t('dreamEmpty')}</p>
              : <ul className={css.dreamList}>{proposed.actions.map((action, index) => (
                <li key={action.kind + action.id + String(index)} className={css.dreamActionRow}>
                  <Tag tone={DREAM_TONES[action.kind]}>{t(actionLabels[action.kind])}</Tag>
                  <span>{action.title}{action.kind === 'review' && action.target === 'retention-review' ? ' · ' + t('retentionReview') : ''}{action.kind === 'correct' && action.target !== undefined ? ` → ${action.target}` : ''}</span>
                </li>
              ))}</ul>}
            <div className={css.actions}>
              <Button size="sm" variant="primary" disabled={busy || proposed.actions.length === 0} onClick={() => { run(async () => {
                setView(await actions.applyBatch(proposed.id))
                setPreview(null)
              }) }}>{t('dreamApply')}</Button>
              <Button size="sm" variant="outline" onClick={() => { downloadReport(proposed) }}>{t('dreamExport')}</Button>
            </div>
          </div>}
          {committed !== null && <div className={css.dreamResult}>
            <p className={css.muted} role="status">{t(committed.undoneAt === undefined ? 'dreamLast' : 'dreamUndone')} · {new Date(committed.undoneAt ?? committed.createdAt).toLocaleString()}</p>
            <div className={css.actions}>
              <Button size="sm" variant="outline" disabled={busy || !view.canUndo} onClick={() => { run(async () => {
                setView(await actions.undoBatch(committed.id)); setPreview(null)
              }) }}>{t('dreamUndo')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { downloadReport(committed) }}>{t('dreamExport')}</Button>
            </div>
          </div>}
        </div>
      </>}
      {error !== null && <p className={css.inlineError} role="alert">{error}</p>}
    </div>
    </details>
  </>
}
