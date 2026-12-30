/**
 * Local collection panel: environment facts (runtime, WeChat, keys, wxkit), key acquisition,
 * the exportable thread list with selection, and live collection progress into the archive.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { CollectProgress, CollectorStatus, LocalConversation, Source, WecomAccount } from './types.ts'
import type { WxchatWorkbenchKey } from './locales.ts'
import css from './WorkbenchPage.module.css'

/** Props for the local collection panel. */
export interface CollectPanelProps {
  readonly collectorStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly collector: CollectorStatus | null
  readonly source: Source
  readonly collectorError?: string | undefined
  readonly localStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly localAccount: string | null
  readonly localConversations: readonly LocalConversation[]
  readonly localError?: string | undefined
  readonly localQuery: string
  readonly localSelected: readonly string[]
  readonly progress: CollectProgress
  readonly t: TranslateNS<'wxchat.workbench'>
  readonly onRefreshStatus: () => void
  readonly onSource: (source: Source) => void
  readonly onAccount: (accountId: string) => void
  readonly onLoadLocal: (accountId: string) => void
  readonly onLocalQuery: (query: string) => void
  readonly onToggleLocal: (user: string) => void
  readonly onSelectAll: (users: readonly string[]) => void
  readonly onAcquireKeys: () => void
  readonly onCollect: (users: readonly string[]) => void
  readonly onExport: (users: readonly string[]) => void
  readonly onDelete: (users: readonly string[]) => void
  readonly withMedia: boolean
  readonly onWithMedia: (enabled: boolean) => void
  readonly exportRoot: string | null
  readonly onCancel: () => void
  readonly onDismiss: () => void
  readonly onNotify: (tone: 'info' | 'success' | 'warning' | 'error', message: string) => void
}

type LocaleKey = WxchatWorkbenchKey

/** Locale key and variables for one collector failure code. */
export function collectErrorKey(code: string | undefined, fallback: string): { key: LocaleKey; vars?: Record<string, unknown> } {
  if (code === 'gateway/carrier-lost') return { key: 'collect.errorCarrierLost' }
  if (fallback.includes('Failed to fetch')) return { key: 'collect.errorHostDown' }
  if (code === 'wxchat-collector/wechat-running') return { key: 'collect.errorRunning' }
  if (code === 'wxchat-collector/keys-missing') return { key: 'collect.errorKeys' }
  if (code === 'wxchat-collector/busy') return { key: 'collect.errorBusy' }
  if (code === 'wxchat-collector/unavailable') return { key: 'collect.errorUnavailable', vars: { message: fallback } }
  return { key: 'collect.errorGeneric', vars: { message: fallback } }
}

function percentOf(progress: CollectProgress): number {
  if (progress.total > 0) return Math.min(100, Math.round((progress.done + progress.skipped) / progress.total * 100))
  return progress.status === 'done' ? 100 : 0
}

/** The WeCom account whose threads the panel lists: the active one, else the first with a usable key. */
function wecomAccountOf(collector: CollectorStatus | null, accountId: string | null): WecomAccount | undefined {
  if (collector === null) return undefined
  return collector.wecom.accounts.find(acc => acc.account === accountId)
    ?? collector.wecom.accounts.find(acc => acc.masterOk)
    ?? collector.wecom.accounts[0]
}

/** Account ids offered for a source, the first being the default. */
export function accountChoices(collector: CollectorStatus | null, source: Source): string[] {
  if (collector === null) return []
  if (source === 'wecom') {
    const ready = collector.wecom.accounts.filter(acc => acc.masterOk).map(acc => acc.account)
    return [...ready, ...collector.wecom.accounts.map(acc => acc.account).filter(id => !ready.includes(id))]
  }
  return collector.accounts.map(acc => acc.wxid)
}

function wecomKeyPath(account: string): string {
  return `~/.config/wxwork-export/${account}.key`
}

function wechatLabel(collector: CollectorStatus, t: TranslateNS<'wxchat.workbench'>): string {
  if (!collector.wechat.installed) return t('collect.wechatMissing')
  if (collector.wechat.running > 0) return t('collect.wechatRunning', { count: collector.wechat.running })
  return t('collect.wechatClosed')
}

/** One-line summary shown in the banner after a run finishes. */
function finishedTitle(progress: CollectProgress, t: TranslateNS<'wxchat.workbench'>): string {
  if (progress.status === 'cancelled') return t('collect.cancelled')
  if (progress.log[0]?.key === 'collect.phaseLaunch') return t('collect.keysDone')
  if (progress.phase === 'list' || progress.log[0]?.key === 'collect.phaseList') return t('collect.listDone')
  if (progress.exportDir !== null) return t('collect.exportDone', { dir: progress.exportDir })
  return t('collect.done', { conversations: progress.done, messages: progress.messages, added: progress.added, updated: progress.updated, skipped: progress.skipped })
}

function progressTitle(progress: CollectProgress, errorText: (code: string | undefined) => string, t: TranslateNS<'wxchat.workbench'>): string {
  if (progress.status === 'running') {
    if (progress.phase === 'launch') return t('collect.phaseLaunch')
    if (progress.phase === 'scan' && progress.scanPercent !== null) return `${t('collect.phaseScan')} ${progress.scanPercent.toFixed(1)}%`
    if (progress.phase === 'scan') return t('collect.phaseScan')
    if (progress.phase === 'decrypt') return progress.scanPercent !== null ? `${t('collect.phaseDecrypt')} ${progress.scanPercent.toFixed(1)}%` : t('collect.phaseDecrypt')
    if (progress.phase === 'list') return t('collect.phaseList')
    if (progress.phase === 'exportDisk') return progress.total > 0 ? `${t('collect.phaseExportDisk')} ${progress.done}/${progress.total}` : t('collect.phaseExportDisk')
    if (progress.phase === 'export') return t('collect.phaseExport', { total: progress.total })
    if (progress.phase === 'ingest') return t('collect.phaseIngest')
    return t('collect.running')
  }
  if (progress.status === 'done') {
    if (progress.phase === 'list') return t('collect.listDone')
    if (progress.exportDir !== null) return t('collect.exportDone', { dir: progress.exportDir })
    return t('collect.done', { conversations: progress.done, messages: progress.messages, added: progress.added, updated: progress.updated, skipped: progress.skipped })
  }
  if (progress.status === 'cancelled') return t('collect.cancelled')
  return errorText(progress.error)
}

function matches(conv: LocalConversation, query: string): boolean {
  const q = query.trim().toLowerCase()
  return q === '' || conv.name.toLowerCase().includes(q) || conv.user.toLowerCase().includes(q)
}

/** Elapsed seconds since a run started; ticks only while `running` is true. */
function useElapsedSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!running) return undefined
    const start = Date.now()
    setSeconds(0)
    const timer = setInterval(() => { setSeconds(Math.floor((Date.now() - start) / 1000)) }, 1000)
    return () => { clearInterval(timer) }
  }, [running])
  return seconds
}

function formatElapsed(seconds: number, t: TranslateNS<'wxchat.workbench'>): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return m === 0 ? t('collect.elapsedSeconds', { s }) : t('collect.elapsedMinutes', { m, s })
}

/** Render environment facts, key acquisition, thread selection and collection progress. */
export function CollectPanel(props: CollectPanelProps): ReactNode {
  const { collector, progress } = props
  const { localConversations, localQuery } = props
  const visible = useMemo(() => localConversations.filter(conv => matches(conv, localQuery)), [localConversations, localQuery])
  const selected = new Set(props.localSelected)
  const wecomAccount = props.source === 'wecom' ? wecomAccountOf(collector, props.localAccount) : undefined
  const keysReady = props.source === 'wecom' ? wecomAccount?.masterOk === true : collector !== null && collector.keys.messageKeyed > 0
  const keysComplete = keysReady
  const exportRoot = props.exportRoot ?? ''
  const choices = accountChoices(collector, props.source)
  const account = props.localAccount ?? choices[0] ?? ''
  const percent = (progress.phase === 'scan' || progress.phase === 'decrypt') && progress.scanPercent !== null ? progress.scanPercent : percentOf(progress)
  const running = progress.status === 'running'
  const elapsed = useElapsedSeconds(running)
  const { t } = props

  const errorText = (code: string | undefined): string => {
    const { key, vars } = collectErrorKey(code, progress.detail || t('error.unknown'))
    return t(key, vars)
  }
  const {
    onRefreshStatus, onSource, onAccount, onLoadLocal, onSelectAll, onAcquireKeys, onCollect, onExport, onDelete, onWithMedia, ...rest
  } = props
  const source = props.source
  const wecom = source === 'wecom'
  const handleRefresh = useCallback(() => { onRefreshStatus() }, [onRefreshStatus])
  const handleLoad = useCallback(() => { onLoadLocal(account) }, [onLoadLocal, account])
  const handleSource = useCallback((next: Source) => { onSource(next) }, [onSource])
  const handleAccount = useCallback((id: string) => { onAccount(id) }, [onAccount])
  const handleSelectAllVisible = useCallback(() => { onSelectAll(visible.map(conv => conv.user)) }, [onSelectAll, visible])
  const handleSelectNone = useCallback(() => { onSelectAll([]) }, [onSelectAll])
  const handleAcquire = useCallback(() => { onAcquireKeys() }, [onAcquireKeys])
  const handleCollectSelected = useCallback(() => { onCollect(props.localSelected) }, [onCollect, props.localSelected])
  const handleCollectAll = useCallback(() => { onCollect([]) }, [onCollect])
  const handleExport = useCallback(() => { onExport(props.localSelected) }, [onExport, props.localSelected])
  const handleDelete = useCallback(() => { onDelete(props.localSelected) }, [onDelete, props.localSelected])
  const toggleMedia = useCallback((event: { target: { checked: boolean } }) => { onWithMedia(event.target.checked) }, [onWithMedia])
  void rest

  const finished = progress.status === 'done' || progress.status === 'cancelled'
  const { onDismiss } = props
  useEffect(() => {
    if (!finished) return undefined
    const timer = setTimeout(() => { onDismiss() }, 6000)
    return () => { clearTimeout(timer) }
  }, [finished, onDismiss])

  return (
    <>
      {running && (
        <div className={css.collectTopBar} aria-hidden="true">
          <div className={css.collectTopFill} style={{ width: `${percent}%` }} />
        </div>
      )}
      <div className={css.collectLayout}>
        {finished && (
          <div className={clsx(css.noticeBar, progress.status === 'done' ? css.noticeSuccess : css.noticeWarning)} role="status">
            <span>{finishedTitle(progress, t)}</span>
            <button type="button" className={css.microButton} onClick={onDismiss}>{t('notice.dismiss')}</button>
          </div>
        )}
        {progress.status === 'running' || progress.status === 'error' ? (
          <section className={clsx(css.card, css.collectProgressCard)} aria-live="polite">
            <div className={css.cardTitle}>
              <span>{progressTitle(progress, errorText, t)}</span>
              <span className={css.paneHint}>{running ? formatElapsed(elapsed, t) : `${percent}%`}</span>
            </div>
            <div className={css.progressTrack}>
              <div className={css.progressFill} style={{ width: `${percent}%` }} />
            </div>
            <div className={css.kpiGrid}>
              <div className={css.kpiBox}><span className={css.kpiLabel}>{t('collect.metricThreads')}</span><span className={css.kpiValue}>{progress.done}</span></div>
              <div className={css.kpiBox}><span className={css.kpiLabel}>{t('analysis.messages')}</span><span className={css.kpiValue}>{progress.messages}</span></div>
              <div className={css.kpiBox}><span className={css.kpiLabel}>{t('import.metricAdded')}</span><span className={css.kpiValue}>{progress.added}</span></div>
              <div className={css.kpiBox}><span className={css.kpiLabel}>{t('collect.metricSkipped')}</span><span className={css.kpiValue}>{progress.skipped}</span></div>
            </div>
            {progress.log.length > 0 && (
              <pre className={clsx(css.collectLog, css.collectLogRunning)}>
                {progress.log.map((line) => {
                  const vars = { ...line.vars }
                  if (line.key === 'collect.waitProgress') vars.activity = vars.activity ? t('collect.waitActivity') : ''
                  if (line.key === 'collect.phaseExport' && vars.total === undefined) vars.total = progress.total
                  if (line.key === 'collect.logIngested') {
                    const attached = typeof vars.attached === 'string' ? vars.attached : ''
                    vars.attached = attached.startsWith('|') ? t('collect.logAttached', { attached: attached.slice(1) }) : ''
                  }
                  return t(line.key, vars)
                }).join('\n')}
              </pre>
            )}
            <div className={css.rowActions}>
              {running && <Button variant="outline" size="sm" onClick={props.onCancel}>{t('collect.cancel')}</Button>}
              {!running && <Button variant="ghost" size="sm" onClick={onDismiss}>{t('collect.dismiss')}</Button>}
            </div>
          </section>
        ) : null}
        <section className={css.card} aria-live="polite">
          <div className={css.cardTitle}>
            <span>{t('collect.statusTitle')}</span>
            <div className={css.rowActions}>
              <select
                className={css.selectControl}
                value={source}
                aria-label={t('collect.sourceLabel')}
                disabled={running}
                onChange={(event) => { handleSource(event.target.value === 'wecom' ? 'wecom' : 'wechat') }}
              >
                <option value="wechat">{t('filter.sourceWechat')}</option>
                <option value="wecom">{t('filter.sourceWecom')}</option>
              </select>
              <Button variant="outline" size="sm" disabled={props.collectorStatus === 'loading' || running} onClick={handleRefresh}>
                {t('collect.refreshStatus')}
              </Button>
            </div>
          </div>
          {props.collectorStatus === 'loading' && collector === null && <p className={css.mutedText}>{t('collect.statusLoading')}</p>}
          {props.collectorStatus === 'error' && (
            <p className={css.errorText} role="alert">
              {(() => {
                const info = collectErrorKey(undefined, props.collectorError ?? '')
                return info.key === 'collect.errorHostDown' ? t(info.key) : t('collect.statusError', { error: props.collectorError ?? t('error.unknown') })
              })()}
            </p>
          )}
          {collector !== null && !wecom && (
            <div className={css.kpiGrid}>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('collect.python')}</span>
                <span className={css.kpiValue}>{collector.python}</span>
              </div>
              <div className={clsx(css.kpiBox, !collector.wechat.installed && css.kpiBoxWarning)}>
                <span className={css.kpiLabel}>{t('collect.wechat')}</span>
                <span className={css.kpiValue}>{wechatLabel(collector, t)}</span>
              </div>
              <div className={clsx(css.kpiBox, !keysReady && css.kpiBoxWarning)}>
                <span className={css.kpiLabel}>{t('collect.keys')}</span>
                <span className={css.kpiValue}>{t('collect.keysCoverage', { keyed: collector.keys.keyed, total: collector.keys.databases })}</span>
                <span className={css.kpiLabel}>{keysComplete ? t('collect.keysReady') : t('collect.keysMissing', { count: collector.keys.messageDatabases - collector.keys.messageKeyed })}</span>
              </div>
              <div className={clsx(css.kpiBox, collector.wxkit === null && css.kpiBoxWarning)}>
                <span className={css.kpiLabel}>{t('collect.wxkit')}</span>
                <span className={css.kpiValue}>{collector.wxkit?.version ?? t('collect.wxkitMissing')}</span>
              </div>
            </div>
          )}
          {collector !== null && wecom && (
            <div className={css.kpiGrid}>
              <div className={clsx(css.kpiBox, !collector.wecom.installed && css.kpiBoxWarning)}>
                <span className={css.kpiLabel}>{t('filter.sourceWecom')}</span>
                <span className={css.kpiValue}>{collector.wecom.installed ? t('collect.wecomInstalled', { count: collector.wecom.accounts.length }) : t('collect.wecomMissing')}</span>
              </div>
              <div className={clsx(css.kpiBox, !keysReady && css.kpiBoxWarning)}>
                <span className={css.kpiLabel}>{t('collect.wecomMasterKey')}</span>
                <span className={css.kpiValue}>{wecomAccount === undefined ? '—' : keysReady ? t('collect.wecomKeyOk') : t('collect.wecomKeyMissing')}</span>
                {wecomAccount !== undefined && !keysReady && <span className={css.kpiLabel}>{t('collect.wecomKeyHint', { path: wecomKeyPath(wecomAccount.account) })}</span>}
              </div>
            </div>
          )}
          {!wecom && <p className={css.mutedText}>{t('collect.acquireKeysHint')}</p>}
          {!wecom && (
            <div className={css.rowActions}>
              <Button
                variant="primary"
                size="sm"
                disabled={running || collector === null || !collector.wechat.installed}
                onClick={handleAcquire}
              >
                {progress.status === 'running' && progress.phase !== null && progress.phase !== 'export' && progress.phase !== 'ingest'
                  ? t('collect.acquireKeysRunning') : t('collect.acquireKeys')}
              </Button>
            </div>
          )}
        </section>

        <section className={css.card}>
          <div className={css.cardTitle}>
            <span>{t('collect.listTitle')}</span>
            <div className={css.rowActions}>
              <span className={css.paneHint}>{t('collect.listAccount')}</span>
              {choices.length > 1 ? (
                <select
                  className={css.selectControl}
                  value={account}
                  aria-label={t('collect.listAccount')}
                  disabled={running}
                  onChange={(event) => { handleAccount(event.target.value) }}
                >
                  {choices.map(id => <option key={id} value={id}>{id}</option>)}
                </select>
              ) : <span className={css.paneHint}>{account}</span>}
              <Button variant="outline" size="sm" disabled={running || !keysReady || account === ''} onClick={handleLoad}>
                {props.localStatus === 'idle' ? t('collect.listLoad') : t('collect.listReload')}
              </Button>
            </div>
          </div>
          {!keysReady && <p className={css.mutedText}>{wecom ? t('collect.wecomNeedsKey') : t('collect.needsKeys')}</p>}
          {props.localStatus === 'loading' && <p className={css.mutedText}>{t('collect.listLoading')}</p>}
          {props.localStatus === 'error' && (
            <p className={css.errorText} role="alert">{t('collect.listError', { error: props.localError ?? t('error.unknown') })}</p>
          )}
          {props.localStatus === 'ready' && props.localConversations.length === 0 && <p className={css.mutedText}>{t('collect.listEmpty')}</p>}
          {props.localConversations.length > 0 && (
            <>
              <div className={css.rowActions}>
                <input
                  type="search"
                  className={css.textInput}
                  value={props.localQuery}
                  placeholder={t('collect.searchPlaceholder')}
                  aria-label={t('collect.searchPlaceholder')}
                  onChange={(event) => { props.onLocalQuery(event.target.value) }}
                />
                <Button variant="ghost" size="sm" disabled={running} onClick={handleSelectAllVisible}>{t('collect.selectAll')}</Button>
                <Button variant="ghost" size="sm" disabled={running} onClick={handleSelectNone}>{t('collect.selectNone')}</Button>
              </div>
              <div className={clsx(css.collectActionBar, props.localSelected.length > 0 && css.collectActionBarActive)} role="toolbar" aria-label={t('collect.actions')}>
                <span className={clsx(css.collectSelectedBadge, props.localSelected.length > 0 && css.collectSelectedBadgeActive)}>
                  {t('collect.selected', { count: props.localSelected.length, total: props.localConversations.length })}
                </span>
                <Button variant="primary" size="sm" disabled={running || props.localSelected.length === 0} onClick={handleCollectSelected}>
                  {t('collect.start')}
                </Button>
                <Button variant="outline" size="sm" disabled={running} onClick={handleCollectAll}>
                  {t('collect.startAll')}
                </Button>
                <Button variant="outline" size="sm" disabled={running || props.localSelected.length === 0}
                  title={t('collect.exportHint', { dir: exportRoot })} onClick={handleExport}>
                  {t('collect.exportToDisk')}
                </Button>
                <Button variant="ghost" size="sm" disabled={running || props.localSelected.length === 0} onClick={handleDelete}>
                  {t('collect.deleteFromArchive')}
                </Button>
                <label className={css.collectMediaToggle}>
                  <input type="checkbox" className={css.collectCheck} checked={props.withMedia} disabled={running} onChange={toggleMedia} />
                  <span className={css.paneHint}>{t('collect.withMedia')}</span>
                </label>
              </div>
              <div className={css.collectList}>
                {visible.map(conv => (
                  <label key={conv.user} className={clsx(css.collectRow, selected.has(conv.user) && css.collectRowSelected)}>
                    <input
                      type="checkbox"
                      className={css.collectCheck}
                      checked={selected.has(conv.user)}
                      disabled={running}
                      onChange={() => { props.onToggleLocal(conv.user) }}
                    />
                    <span className={css.convName}>{conv.name || conv.user}</span>
                    <span className={css.convMeta}>
                      <span className={clsx(css.sourceBadge, conv.kind === 'group' && css.sourceBadgeWecom)}>{conv.kind === 'group' ? t('collect.groupTag') : conv.user}</span>
                      {conv.hidden && <span>{t('collect.hiddenTag')}</span>}
                      <span>{t('collect.rows', { count: conv.rows })}</span>
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}
        </section>

      </div>
    </>
  )
}
