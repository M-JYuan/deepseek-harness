/**
 * Primary product home of 微信AI工作台.
 * Brings together streaming JSONL import, account filters, conversations with previews,
 * paginated messages, global search highlighting, chronological context view, daily digest
 * todo evidence, AI opt-in consent, schedule confirmation, media previews, and reference-only drafts.
 */
import { useCallback, useEffect, useState, type ReactNode, type SyntheticEvent } from 'react'
import clsx from 'clsx'
import { Button, Modal, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { WxchatBrandMark } from './Brand.tsx'
import { dateInputToUnix, DEFAULT_FALLBACK_TIME_ZONE, formatUnixSeconds, splitHighlightSegments } from './draft.ts'
import { SAMPLE_JSONL } from './importer.ts'
import { CollectPanel, collectErrorKey } from './CollectPanel.tsx'
import { ConversationAnalysis } from './ConversationAnalysis.tsx'
import { ImportPanel } from './ImportPanel.tsx'
import { kindLabelKey } from './labels.ts'
import { InspectorPanel } from './InspectorPanel.tsx'
import type { WorkbenchController } from './store.ts'
import type { ActionItem, DigestPreset, Message, Source, WorkbenchState, WorkbenchTab } from './types.ts'
import css from './WorkbenchPage.module.css'

/** Services and reactive state injected into `WorkbenchPage`. */
export interface WorkbenchPageInjected {
  readonly controller: WorkbenchController
  readonly hooks: { readonly workbench: HostObservable<WorkbenchState> }
  readonly onSendDraft: (prompt: string, mode: 'append' | 'replace') => void
}

/** Full props of the `main` workbench panel. */
export type WorkbenchPageProps = PropsLocale<'wxchat.workbench'>
  & InjectFace<WorkbenchPageInjected>

function HighlightedText({ text, query }: { readonly text: string; readonly query: string }): ReactNode {
  const segments = splitHighlightSegments(text, query)
  return (
    <>
      {segments.map((segment, index) => (
        segment.match
          ? <mark key={index} className={css.highlight}>{segment.text}</mark>
          : <span key={index}>{segment.text}</span>
      ))}
    </>
  )
}

function parseAccountOption(raw: string): { source: Source; accountId: string } | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // A malformed <option> value is a UI defect, never user input; ignoring it keeps the filter unchanged.
    return undefined
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return undefined
  const [src, acct] = parsed as [unknown, unknown]
  if ((src !== 'wechat' && src !== 'wecom') || typeof acct !== 'string' || acct.length === 0) return undefined
  return { source: src, accountId: acct }
}

function defaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_FALLBACK_TIME_ZONE
  } catch {
    return DEFAULT_FALLBACK_TIME_ZONE
  }
}

/** Render the branded WeChat & WeCom AI Workbench main panel. */
export function WorkbenchPage({ controller, useWorkbench, onSendDraft, t }: WorkbenchPageProps): ReactNode {
  const state = useWorkbench(snapshot => snapshot)
  const [senderInput, setSenderInput] = useState('')
  const [sinceInput, setSinceInput] = useState('')
  const [untilInput, setUntilInput] = useState('')
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [scheduleHour, setScheduleHour] = useState('9')
  const [scheduleZone, setScheduleZone] = useState(defaultTimeZone)
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [localNotice, setLocalNotice] = useState<{ tone: 'info' | 'success' | 'warning' | 'error'; message: string } | null>(null)

  useEffect(() => {
    if (state.overviewStatus === 'idle' && state.conversationsStatus === 'idle') {
      void controller.refreshAll()
    }
  }, [controller, state.overviewStatus, state.conversationsStatus])

  const selectedMessage = controller.findMessage(state.selectedMessageUid)
  const overview = state.overview
  const aiEnabled = overview?.aiEnabled === true
  const speechReady = overview?.speechReady === true
  const accountOptions = overview?.accounts ?? []

  const showNotice = useCallback((tone: 'info' | 'success' | 'warning' | 'error', message: string): void => {
    setLocalNotice({ tone, message })
  }, [])

  const activeNotice = localNotice ?? (state.notice === null ? null : { tone: state.notice.tone, message: state.notice.message })

  const handleToggleAi = useCallback((next: boolean): void => {
    void controller.setAiEnabled(next).then((ok) => {
      if (ok) showNotice('success', `${t('ai.toggleConfirm')}：${next ? t('ai.enabled') : t('ai.disabled')}`)
    })
  }, [controller, showNotice, t])

  const handleRefreshAll = useCallback((): void => { void controller.refreshAll() }, [controller])
  const handleOpenSchedule = useCallback((): void => {
    setScheduleError(null)
    setScheduleOpen(true)
  }, [])
  const handleCloseSchedule = useCallback((): void => {
    setScheduleError(null)
    setScheduleOpen(false)
  }, [])
  const handleOpenImportTab = useCallback((): void => { controller.setTab('import') }, [controller])
  const handleReloadConversations = useCallback((): void => { void controller.loadConversations() }, [controller])
  const handleLoadMoreConversations = useCallback((): void => { void controller.loadConversations(undefined, true) }, [controller])
  const handleReloadMessages = useCallback((): void => {
    if (state.selectedConvUid !== null) void controller.loadMessages(state.selectedConvUid, false)
  }, [controller, state.selectedConvUid])
  const handleLoadMoreMessages = useCallback((): void => {
    if (state.selectedConvUid !== null) void controller.loadMessages(state.selectedConvUid, true)
  }, [controller, state.selectedConvUid])
  const handleGenerateDigest = useCallback((): void => { void controller.generateDigest() }, [controller])
  const handleAcquireKeys = useCallback(async (): Promise<void> => {
    const final = await controller.acquireKeys()
    if (final.status === 'done') showNotice('success', t('collect.keysReady'))
    else if (final.status === 'error') {
      const { key, vars } = collectErrorKey(final.error, final.error ?? t('error.unknown'))
      showNotice('error', t(key, vars))
    }
  }, [controller, showNotice, t])

  const handleCollect = useCallback(async (users: readonly string[]): Promise<void> => {
    const accountId = state.localAccount
    if (accountId === null || accountId === '') return
    const final = await controller.collectLocal(accountId, users)
    if (final.status === 'done') showNotice('success', t('collect.noticeDone', { messages: final.messages }))
    else if (final.status === 'error') {
      const { key, vars } = collectErrorKey(final.error, final.error ?? t('error.unknown'))
      showNotice('error', t(key, vars))
    }
  }, [controller, showNotice, state.localAccount, t])

  const handleExport = useCallback(async (users: readonly string[]): Promise<void> => {
    const accountId = state.localAccount
    if (accountId === null || accountId === '') return
    const final = await controller.exportLocal(accountId, users, '')
    if (final.status === 'done' && final.exportDir !== null) showNotice('success', t('collect.exportDone', { dir: final.exportDir }))
    else if (final.status === 'error') {
      const { key, vars } = collectErrorKey(final.error, final.error ?? t('error.unknown'))
      showNotice('error', t(key, vars))
    }
  }, [controller, showNotice, state.localAccount, t])

  const [deletePending, setDeletePending] = useState<readonly string[] | null>(null)
  const handleCloseDelete = useCallback((): void => { setDeletePending(null) }, [])
  const handleDeleteConfirm = useCallback((): void => {
    const users = deletePending ?? []
    const accountId = state.localAccount
    setDeletePending(null)
    if (accountId === null || accountId === '' || users.length === 0) return
    void controller.deleteThreads(accountId, users).then((outcome) => {
      if ('error' in outcome) showNotice('error', t('collect.deleteFailed', { error: outcome.error }))
      else {
        showNotice('success', t('collect.deleteDone', { count: outcome.removed }))
        controller.setLocalSelected([])
      }
    })
  }, [controller, deletePending, showNotice, state.localAccount, t])

  const handleToggleAnalysis = useCallback((): void => {
    void controller.analyze(state.analysisConvUid === state.selectedConvUid ? null : state.selectedConvUid)
  }, [controller, state.analysisConvUid, state.selectedConvUid])
  const handleCloseAnalysis = useCallback((): void => { void controller.analyze(null) }, [controller])
  const handleAskAi = useCallback((prompt: string): void => { onSendDraft(prompt, 'replace') }, [onSendDraft])
  const handleRefreshCollector = useCallback((): void => { void controller.loadCollectorStatus() }, [controller])
  const handleCollectSource = useCallback((source: Source): void => { controller.setCollectSource(source) }, [controller])
  const handleLocalAccount = useCallback((accountId: string): void => { controller.setLocalAccount(accountId) }, [controller])
  const handleLoadLocal = useCallback((accountId: string): void => { void controller.loadLocalConversations(accountId) }, [controller])
  const handleLocalQuery = useCallback((query: string): void => { controller.setLocalQuery(query) }, [controller])
  const handleToggleLocal = useCallback((user: string): void => { controller.toggleLocal(user) }, [controller])
  const handleSelectLocal = useCallback((users: readonly string[]): void => { controller.setLocalSelected(users) }, [controller])
  const handleAcquireKeysClick = useCallback((): void => { void handleAcquireKeys() }, [handleAcquireKeys])
  const handleCollectClick = useCallback((users: readonly string[]): void => { void handleCollect(users) }, [handleCollect])
  const handleExportClick = useCallback((users: readonly string[]): void => { void handleExport(users) }, [handleExport])
  const handleDeleteClick = useCallback((users: readonly string[]): void => { setDeletePending(users) }, [])
  const handleWithMedia = useCallback((enabled: boolean): void => { controller.setWithMedia(enabled) }, [controller])
  const handleCancelCollect = useCallback((): void => { controller.cancelCollect() }, [controller])
  const handleDismissCollect = useCallback((): void => { controller.dismissCollect() }, [controller])

  useEffect(() => {
    if (state.activeTab === 'collect' && state.collectorStatus === 'idle') void controller.loadCollectorStatus()
  }, [controller, state.activeTab, state.collectorStatus])

  useEffect(() => {
    const collector = state.collector
    if (collector === null || state.activeTab !== 'collect' || state.localStatus !== 'idle' || state.localAccount === null) return
    const ready = state.collectSource === 'wecom'
      ? collector.wecom.accounts.some(acc => acc.account === state.localAccount && acc.masterOk)
      : collector.keys.messageKeyed > 0
    if (ready) void controller.loadLocalConversations(state.localAccount, state.collectSource)
  }, [controller, state.activeTab, state.collector, state.collectSource, state.localStatus, state.localAccount])

  const handleStartImport = useCallback(async (source: Source, accountId: string, files: readonly File[]): Promise<void> => {
    await controller.runImport(source, accountId, files)
  }, [controller])
  const handleCancelImport = useCallback((): void => { controller.cancelImport() }, [controller])
  const handleAttachMedia = useCallback(
    (uid: string, file: File) => controller.attachMedia(uid, file),
    [controller],
  )
  const handlePreviewMedia = useCallback(
    (attachment: Message['media'][number]) => controller.previewMedia(attachment),
    [controller],
  )
  const handleClosePreview = useCallback((id: number): void => { controller.closePreview(id) }, [controller])
  const handleTranscribeMedia = useCallback(
    (uid: string, id: number) => controller.transcribeMedia(uid, id),
    [controller],
  )
  const handleDraftChange = useCallback((text: string): void => { controller.setDraftText(text) }, [controller])
  const handleDraftModeChange = useCallback((mode: 'append' | 'replace'): void => { controller.setDraftMode(mode) }, [controller])
  const handleRegenerateDraft = useCallback((): void => { controller.regenerateDraft(true) }, [controller])
  const handleOpenContext = useCallback((uid: string): void => { void controller.openContext(uid) }, [controller])
  const handleUnpinEvidence = useCallback((uid: string): void => { controller.unpinEvidence(uid) }, [controller])
  const handleDownloadSample = useCallback((): void => {
    const blob = new Blob([SAMPLE_JSONL], { type: 'application/x-ndjson;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'wxchat-synthetic-sample.jsonl'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => { URL.revokeObjectURL(url) }, 0)
  }, [])

  const handleApplyFilter = useCallback((): void => {
    const since = dateInputToUnix(sinceInput, false)
    const until = dateInputToUnix(untilInput, true)
    void controller.updateFilter({
      sender: senderInput.trim() === '' ? undefined : senderInput.trim(),
      since,
      until,
    })
  }, [controller, senderInput, sinceInput, untilInput])

  const handleResetFilter = useCallback((): void => {
    setSenderInput('')
    setSinceInput('')
    setUntilInput('')
    void controller.resetFilter()
  }, [controller])

  const handleSearchSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void controller.search()
  }

  const handlePinToggle = useCallback((message: Message, kind?: ActionItem['kind']): void => {
    if (state.evidence.some(pin => pin.uid === message.uid)) {
      controller.unpinEvidence(message.uid)
    } else {
      controller.pinMessage(message, kind)
    }
  }, [controller, state.evidence])

  const handleSendDraft = useCallback((text: string, mode: 'append' | 'replace'): void => {
    onSendDraft(text, mode)
    showNotice('info', mode === 'append' ? t('draft.sentAppend') : t('draft.sentReplace'))
  }, [onSendDraft, showNotice, t])

  const handleConfirmSchedule = useCallback((): void => {
    setScheduleError(null)
    const hour = Number(scheduleHour)
    void controller.scheduleDigest(hour, scheduleZone).then((outcome) => {
      if (!outcome.ok) {
        setScheduleError(outcome.message)
        return
      }
      setScheduleOpen(false)
      showNotice('success', t('digest.scheduleSuccess', { id: outcome.id }))
    })
  }, [controller, scheduleHour, scheduleZone, showNotice, t])

  const renderMessageCard = (message: Message, options?: { highlightQuery?: string; isAnchor?: boolean; badge?: ReactNode }): ReactNode => {
    const selected = state.selectedMessageUid === message.uid
    const pinned = state.evidence.some(pin => pin.uid === message.uid)
    const displayText = message.text || (message.type === 'text' ? '' : `[${message.type}]`)
    return (
      <article
        key={message.uid}
        className={clsx(
          css.messageCard,
          selected && css.messageCardSelected,
          options?.isAnchor === true && css.messageCardAnchor,
        )}
        onClick={() => { controller.selectMessage(message) }}
      >
        <div className={css.messageHead}>
          <span className={css.messageSender}>
            {options?.badge}
            <span>{message.isSelf ? `${message.senderName} (${t('messages.self')})` : message.senderName}</span>
            {options?.isAnchor === true && <span className={css.kindTag}>{t('context.anchor')}</span>}
          </span>
          <span className={css.messageTime}>{formatUnixSeconds(message.timestamp)}</span>
        </div>
        {displayText.length > 0 && (
          <p className={css.messageBody}>
            {options?.highlightQuery === undefined
              ? displayText
              : <HighlightedText text={displayText} query={options.highlightQuery} />}
          </p>
        )}
        {message.voiceTranscript.length > 0 && (
          <p className={css.messageTranscript}>
            <strong>{t('messages.voicePrefix')}</strong>
            {options?.highlightQuery === undefined
              ? message.voiceTranscript
              : <HighlightedText text={message.voiceTranscript} query={options.highlightQuery} />}
          </p>
        )}
        <div className={css.messageFooter}>
          {message.media.length > 0 && (
            <span className={css.paneHint}>{t('messages.attachments', { count: message.media.length })}</span>
          )}
          <button
            type="button"
            className={css.microButton}
            onClick={(event) => {
              event.stopPropagation()
              void controller.openContext(message.uid)
            }}
          >
            {t('messages.contextAction')}
          </button>
          <button
            type="button"
            className={pinned ? `${css.microButton} ${css.microButtonPinned}` : css.microButton}
            onClick={(event) => {
              event.stopPropagation()
              handlePinToggle(message)
            }}
          >
            {pinned ? t('messages.pinned') : t('messages.pinAction')}
          </button>
        </div>
      </article>
    )
  }

  const tabs: { readonly id: WorkbenchTab; readonly label: string }[] = [
    { id: 'conversations', label: t('tab.conversations') },
    { id: 'search', label: t('tab.search') },
    { id: 'digest', label: t('tab.digest') },
    { id: 'collect', label: t('tab.collect') },
    { id: 'import', label: t('tab.import') },
  ]

  const digestPresets: { readonly id: DigestPreset; readonly label: string }[] = [
    { id: 'today', label: t('digest.presetToday') },
    { id: '24h', label: t('digest.preset24h') },
    { id: '7d', label: t('digest.preset7d') },
    { id: 'custom', label: t('digest.presetCustom') },
  ]

  return (
    <div className={css.page}>
      <header className={css.header}>
        <div className={css.headerTitleGroup}>
          <WxchatBrandMark size={30} />
          <div className={css.headerTitleText}>
            <h1 className={css.headerTitle}>{t('header.title')}</h1>
            <p className={css.headerSubtitle}>{t('header.subtitle')}</p>
          </div>
        </div>
        <div className={css.headerActions}>
          <div className={clsx(css.consentCard, aiEnabled && css.consentCardEnabled)} title={aiEnabled ? t('ai.hintEnabled') : t('ai.hintDisabled')}>
            <span>{aiEnabled ? t('ai.enabled') : t('ai.disabled')}</span>
            <Switch
              checked={aiEnabled}
              disabled={state.aiBusy || overview === null}
              label={t('ai.toggleLabel')}
              onChange={handleToggleAi}
            />
          </div>
          <Button variant="outline" size="sm" onClick={handleRefreshAll}>
            {t('header.refresh')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleOpenSchedule}>
            {t('header.schedule')}
          </Button>
          <Button variant="primary" size="sm" onClick={handleOpenImportTab}>
            {t('header.import')}
          </Button>
        </div>
      </header>

      <div className={clsx(css.noticeBar, css.noticeWarning)} role="note">
        <span>{t('ai.scopeWarning')}</span>
      </div>

      {activeNotice !== null && (
        <div
          role="status"
          className={clsx(
            css.noticeBar,
            activeNotice.tone === 'info' && css.noticeInfo,
            activeNotice.tone === 'success' && css.noticeSuccess,
            activeNotice.tone === 'warning' && css.noticeWarning,
            activeNotice.tone === 'error' && css.noticeError,
          )}
        >
          <span>{activeNotice.message}</span>
          <button
            type="button"
            className={css.microButton}
            onClick={() => {
              setLocalNotice(null)
              controller.dismissNotice()
            }}
          >
            {t('notice.dismiss')}
          </button>
        </div>
      )}

      {state.overviewStatus === 'error' && (
        <div className={clsx(css.noticeBar, css.noticeError)} role="alert">
          <span>{t('overview.error', { error: state.overviewError ?? t('error.unknown') })}</span>
          <button type="button" className={css.microButton} onClick={() => { void controller.loadOverview() }}>
            {t('overview.retry')}
          </button>
        </div>
      )}

      <div className={css.subHeader}>
        <nav className={css.tabBar} aria-label={t('header.title')}>
          {tabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={clsx(css.tabButton, state.activeTab === tab.id && css.tabButtonActive)}
              aria-current={state.activeTab === tab.id ? 'page' : undefined}
              onClick={() => { controller.setTab(tab.id) }}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className={css.statsRow}>
          {state.overviewStatus === 'loading' && overview === null && <span className={css.paneHint}>{t('overview.loading')}</span>}
          {!(state.overviewStatus === 'loading' && overview === null) && (
            <>
              <span className={css.statPill}>{t('stats.messages')} <strong className={css.statValue}>{overview?.messages ?? 0}</strong></span>
              <span className={css.statPill}>{t('stats.conversations')} <strong className={css.statValue}>{overview?.conversations ?? 0}</strong></span>
              <span className={css.statPill}>{t('stats.accounts')} <strong className={css.statValue}>{accountOptions.length}</strong></span>
              <span className={css.statPill}>{t('stats.media')} <strong className={css.statValue}>{overview?.media ?? 0}</strong></span>
              <span className={css.statPill}>{t('stats.transcribed')} <strong className={css.statValue}>{overview?.transcribed ?? 0}</strong></span>
              <span className={clsx(css.statPill, speechReady && css.speechBadgeReady)}>
                {speechReady ? t('ai.speechReady') : t('ai.speechUnavailable')}
              </span>
            </>
          )}
        </div>
      </div>

      {state.activeTab !== 'import' && state.activeTab !== 'collect' && (
        <div className={css.filterBar}>
          <select
            className={css.selectControl}
            value={state.filter.source ?? ''}
            aria-label={t('import.sourceLabel')}
            onChange={(event) => {
              const raw = event.target.value
              const source: Source | undefined = raw === 'wechat' || raw === 'wecom' ? raw : undefined
              const clearAccount = source !== state.filter.source
              void controller.updateFilter({
                source,
                ...(clearAccount ? { accountId: undefined } : {}),
              })
            }}
          >
            <option value="">{t('filter.sourceAll')}</option>
            <option value="wechat">{t('filter.sourceWechat')}</option>
            <option value="wecom">{t('filter.sourceWecom')}</option>
          </select>

          <select
            className={css.selectControl}
            value={
              state.filter.source !== undefined && state.filter.accountId !== undefined
                ? JSON.stringify([state.filter.source, state.filter.accountId])
                : ''
            }
            aria-label={t('filter.accountAll')}
            onChange={(event) => {
              const raw = event.target.value
              if (raw === '') {
                void controller.updateFilter({ accountId: undefined })
                return
              }
              const picked = parseAccountOption(raw)
              if (picked) void controller.updateFilter(picked)
            }}
          >
            <option value="">{t('filter.accountAll')}</option>
            {accountOptions.map(acc => (
              <option key={JSON.stringify([acc.source, acc.accountId])} value={JSON.stringify([acc.source, acc.accountId])}>
                {acc.source === 'wecom' ? t('filter.sourceWecom') : t('filter.sourceWechat')} · {acc.accountId} ({acc.messages})
              </option>
            ))}
          </select>

          <input
            type="text"
            className={clsx(css.textInput, css.senderInput)}
            value={senderInput}
            placeholder={t('filter.senderPlaceholder')}
            aria-label={t('filter.senderPlaceholder')}
            onChange={(event) => { setSenderInput(event.target.value) }}
          />
          <input
            type="date"
            className={css.dateInput}
            value={sinceInput}
            aria-label={t('filter.since')}
            onChange={(event) => { setSinceInput(event.target.value) }}
          />
          <input
            type="date"
            className={css.dateInput}
            value={untilInput}
            aria-label={t('filter.until')}
            onChange={(event) => { setUntilInput(event.target.value) }}
          />
          <Button variant="outline" size="sm" onClick={handleApplyFilter}>
            {t('filter.apply')}
          </Button>
          <Button variant="ghost" size="sm" onClick={handleResetFilter}>
            {t('filter.reset')}
          </Button>
        </div>
      )}

      <div className={css.workspace}>
        <main className={css.centerPane}>
          {state.activeTab === 'conversations' && (
            <div className={css.splitView}>
              <section className={css.convColumn} aria-label={t('conversations.heading')}>
                <div className={css.paneHeader}>
                  <h2 className={css.paneTitle}>{t('conversations.heading')}</h2>
                  <span className={css.paneHint}>{state.conversations.length}</span>
                </div>
                <div className={css.scrollArea}>
                  {state.conversationsStatus === 'loading' && (
                    <div className={css.stateBox}>{t('conversations.loading')}</div>
                  )}
                  {state.conversationsStatus === 'error' && (
                    <div className={css.stateBox}>
                      <span className={css.errorText}>{t('conversations.error', { error: state.conversationsError ?? t('error.unknown') })}</span>
                      <Button variant="outline" size="sm" onClick={handleReloadConversations}>
                        {t('overview.retry')}
                      </Button>
                    </div>
                  )}
                  {state.conversationsStatus === 'ready' && state.conversations.length === 0 && (
                    <div className={css.stateBox}>
                      <strong>{t('conversations.empty')}</strong>
                      <p className={css.mutedText}>{t('conversations.emptyHint')}</p>
                    </div>
                  )}
                  {state.conversations.map(conv => (
                    <button
                      key={conv.uid}
                      type="button"
                      className={clsx(css.convRow, state.selectedConvUid === conv.uid && css.convRowActive)}
                      onClick={() => { void controller.selectConversation(conv) }}
                    >
                      <div className={css.convRowTop}>
                        <span className={css.convName}>{conv.name}</span>
                        <span className={css.messageTime}>{formatUnixSeconds(conv.lastMessageAt)}</span>
                      </div>
                      <div className={css.convMeta}>
                        <span className={clsx(css.sourceBadge, conv.source === 'wecom' && css.sourceBadgeWecom)}>
                          {conv.source === 'wecom' ? t('filter.sourceWecom') : t('filter.sourceWechat')}
                        </span>
                        <span>{conv.accountId}</span>
                        <span>{t('conversations.count', { count: conv.messageCount })}</span>
                      </div>
                      <span className={css.convPreview}>{conv.lastPreview}</span>
                    </button>
                  ))}
                  {state.conversationsHasMore && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={state.conversationsStatus === 'loadingMore'}
                      onClick={handleLoadMoreConversations}
                    >
                      {state.conversationsStatus === 'loadingMore' ? t('conversations.loadingMore') : t('conversations.loadMore')}
                    </Button>
                  )}
                </div>
              </section>

              <section className={css.messageColumn} aria-label={t('messages.heading')}>
                <div className={clsx(css.paneHeader, css.analysisBar)}>
                  <h2 className={css.paneTitle}>{t('messages.heading')}</h2>
                  <div className={css.rowActions}>
                    <span className={css.paneHint}>{t('messages.orderHint')}</span>
                    {state.selectedConvUid !== null && (
                      <Button variant="outline" size="sm" onClick={handleToggleAnalysis}>
                        {state.analysisConvUid === state.selectedConvUid ? t('analysis.close') : t('analysis.open')}
                      </Button>
                    )}
                  </div>
                </div>
                {state.analysisConvUid !== null && state.analysisConvUid === state.selectedConvUid && (
                  <ConversationAnalysis
                    analysis={state.analysis}
                    status={state.analysisStatus}
                    error={state.analysisError}
                    aiEnabled={aiEnabled}
                    t={t}
                    onClose={handleCloseAnalysis}
                    onAskAi={handleAskAi}
                  />
                )}
                <div className={css.scrollArea}>
                  {state.selectedConvUid === null && state.messagesStatus !== 'loading' && (
                    <div className={css.stateBox}>
                      <strong>{t('onboarding.title')}</strong>
                      <p className={css.mutedText}>{t('onboarding.step1')}</p>
                      <p className={css.mutedText}>{t('onboarding.step2')}</p>
                      <p className={css.mutedText}>{t('onboarding.step3')}</p>
                      <div className={css.rowActions}>
                        <Button variant="primary" size="sm" onClick={handleOpenImportTab}>
                          {t('conversations.emptyCta')}
                        </Button>
                        <Button variant="outline" size="sm" onClick={handleDownloadSample}>
                          {t('onboarding.sampleCta')}
                        </Button>
                      </div>
                    </div>
                  )}
                  {state.messagesStatus === 'loading' && (
                    <div className={css.stateBox}>{t('messages.loading')}</div>
                  )}
                  {state.messagesStatus === 'error' && (
                    <div className={css.stateBox}>
                      <span className={css.errorText}>{t('messages.error', { error: state.messagesError ?? t('error.unknown') })}</span>
                      {state.selectedConvUid !== null && (
                        <Button variant="outline" size="sm" onClick={handleReloadMessages}>
                          {t('overview.retry')}
                        </Button>
                      )}
                    </div>
                  )}
                  {state.messagesStatus === 'ready' && state.selectedConvUid !== null && state.messages.length === 0 && (
                    <div className={css.stateBox}>{t('messages.emptyConv')}</div>
                  )}
                  {state.messages.map(msg => renderMessageCard(msg))}
                  {state.messagesHasMore && state.selectedConvUid !== null && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={state.messagesStatus === 'loadingMore'}
                      onClick={handleLoadMoreMessages}
                    >
                      {state.messagesStatus === 'loadingMore' ? t('messages.loadingMore') : t('messages.loadMore')}
                    </Button>
                  )}
                </div>

                {state.contextTargetUid !== null && (
                  <section className={css.contextDrawer} aria-label={t('context.heading')}>
                    <div className={css.paneHeader}>
                      <h3 className={css.paneTitle}>{t('context.heading')}</h3>
                      <button type="button" className={css.microButton} onClick={() => { controller.closeContext() }}>
                        {t('context.close')}
                      </button>
                    </div>
                    <div className={css.contextScroll}>
                      {state.contextStatus === 'loading' && <p className={css.mutedText}>{t('context.loading')}</p>}
                      {state.contextStatus === 'error' && (
                        <p className={css.errorText}>{t('context.error', { error: state.contextError ?? t('error.unknown') })}</p>
                      )}
                      {state.contextStatus === 'ready' && state.contextMessages.length === 0 && (
                        <p className={css.mutedText}>{t('context.empty')}</p>
                      )}
                      {state.contextMessages.map(msg => renderMessageCard(msg, { isAnchor: msg.uid === state.contextTargetUid }))}
                    </div>
                  </section>
                )}
              </section>
            </div>
          )}

          {state.activeTab === 'search' && (
            <div className={css.panelScroll}>
              <form className={css.searchForm} onSubmit={handleSearchSubmit}>
                <input
                  type="search"
                  className={clsx(css.textInput, css.searchInputWrap)}
                  value={state.searchQuery}
                  placeholder={t('search.placeholder')}
                  aria-label={t('search.placeholder')}
                  onChange={(event) => { controller.setSearchQuery(event.target.value) }}
                />
                <Button variant="primary" size="sm" type="submit">
                  {t('search.submit')}
                </Button>
              </form>

              {state.searchStatus === 'idle' && <div className={css.stateBox}>{t('search.empty')}</div>}
              {state.searchStatus === 'loading' && <div className={css.stateBox}>{t('search.loading')}</div>}
              {state.searchStatus === 'error' && (
                <div className={css.stateBox}>
                  <span className={css.errorText}>{t('search.error', { error: state.searchError ?? t('error.unknown') })}</span>
                </div>
              )}
              {state.searchStatus === 'ready' && (
                <>
                  <span className={css.paneHint}>
                    {state.searchResults.length === 0
                      ? t('search.noResults', { query: state.searchQuery })
                      : t('search.resultCount', { count: state.searchResults.length })}
                  </span>
                  {state.searchResults.map(msg => renderMessageCard(msg, {
                    highlightQuery: state.searchQuery,
                    badge: <span className={css.sourceBadge}>{msg.convName}</span>,
                  }))}
                </>
              )}

              {state.contextTargetUid !== null && (
                <section className={css.card} aria-label={t('context.heading')}>
                  <div className={css.cardTitle}>
                    <span>{t('context.heading')}</span>
                    <button type="button" className={css.microButton} onClick={() => { controller.closeContext() }}>
                      {t('context.close')}
                    </button>
                  </div>
                  {state.contextStatus === 'loading' && <p className={css.mutedText}>{t('context.loading')}</p>}
                  {state.contextStatus === 'error' && (
                    <p className={css.errorText}>{t('context.error', { error: state.contextError ?? t('error.unknown') })}</p>
                  )}
                  {state.contextStatus === 'ready' && state.contextMessages.length === 0 && (
                    <p className={css.mutedText}>{t('context.empty')}</p>
                  )}
                  {state.contextMessages.map(msg => renderMessageCard(msg, { isAnchor: msg.uid === state.contextTargetUid }))}
                </section>
              )}
            </div>
          )}

          {state.activeTab === 'digest' && (
            <div className={css.panelScroll}>
              <section className={css.card}>
                <div className={css.cardTitle}>
                  <span>{t('digest.heading')}</span>
                  <Button variant="outline" size="sm" onClick={handleOpenSchedule}>
                    {t('digest.scheduleCta')}
                  </Button>
                </div>
                <div className={css.disclaimerBanner}>{t('digest.disclaimer')}</div>
                <div className={css.digestControls}>
                  {digestPresets.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className={clsx(css.tabButton, state.digestPreset === preset.id && css.tabButtonActive)}
                      onClick={() => { void controller.generateDigest(preset.id) }}
                    >
                      {preset.label}
                    </button>
                  ))}
                  <Button variant="primary" size="sm" onClick={handleGenerateDigest}>
                    {t('digest.generate')}
                  </Button>
                </div>
              </section>

              {state.digestStatus === 'idle' && <div className={css.stateBox}>{t('digest.empty')}</div>}
              {state.digestStatus === 'loading' && <div className={css.stateBox}>{t('digest.loading')}</div>}
              {state.digestStatus === 'error' && (
                <div className={css.stateBox}>
                  <span className={css.errorText}>{t('digest.error', { error: state.digestError ?? t('error.unknown') })}</span>
                </div>
              )}
              {state.digestStatus === 'ready' && state.digest !== null && (
                <>
                  <div className={css.kpiGrid}>
                    <div className={css.kpiBox}>
                      <span className={css.kpiLabel}>{t('digest.totalMessages')}</span>
                      <span className={css.kpiValue}>{state.digest.total}</span>
                    </div>
                    <div className={css.kpiBox}>
                      <span className={css.kpiLabel}>{t('digest.activeConversations')}</span>
                      <span className={css.kpiValue}>{state.digest.conversations.length}</span>
                    </div>
                    <div className={css.kpiBox}>
                      <span className={css.kpiLabel}>{t('digest.actionItems')}</span>
                      <span className={css.kpiValue}>{state.digest.items.length}</span>
                    </div>
                  </div>

                  <section className={css.card}>
                    <h3 className={css.cardTitle}>{t('digest.actionItems')}</h3>
                    {state.digest.items.length === 0
                      ? <p className={css.mutedText}>{t('digest.noActions')}</p>
                      : state.digest.items.map(item => renderMessageCard(item.message, {
                        badge: (
                          <span className={clsx(
                            css.kindTag,
                            item.kind === 'todo' && css.kindTodo,
                            item.kind === 'question' && css.kindQuestion,
                            item.kind === 'unreplied' && css.kindUnreplied,
                          )}>
                            {t(kindLabelKey(item.kind))}
                          </span>
                        ),
                      }))}
                  </section>

                  {state.digest.conversations.length > 0 && (
                    <section className={css.card}>
                      <h3 className={css.cardTitle}>{t('digest.activeConversations')}</h3>
                      {state.digest.conversations.map(conv => (
                        <button
                          key={conv.uid}
                          type="button"
                          className={css.convRow}
                          onClick={() => { void controller.selectConversation(conv) }}
                        >
                          <div className={css.convRowTop}>
                            <span className={css.convName}>{conv.name}</span>
                            <span className={css.paneHint}>{t('conversations.count', { count: conv.messageCount })}</span>
                          </div>
                          <span className={css.convPreview}>{conv.lastPreview}</span>
                        </button>
                      ))}
                    </section>
                  )}

                  {state.contextTargetUid !== null && (
                    <section className={css.card} aria-label={t('context.heading')}>
                      <div className={css.cardTitle}>
                        <span>{t('context.heading')}</span>
                        <button type="button" className={css.microButton} onClick={() => { controller.closeContext() }}>
                          {t('context.close')}
                        </button>
                      </div>
                      {state.contextStatus === 'loading' && <p className={css.mutedText}>{t('context.loading')}</p>}
                      {state.contextStatus === 'error' && (
                        <p className={css.errorText}>{t('context.error', { error: state.contextError ?? t('error.unknown') })}</p>
                      )}
                      {state.contextStatus === 'ready' && state.contextMessages.length === 0 && (
                        <p className={css.mutedText}>{t('context.empty')}</p>
                      )}
                      {state.contextMessages.map(msg => renderMessageCard(msg, { isAnchor: msg.uid === state.contextTargetUid }))}
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {state.activeTab === 'collect' && (
            <CollectPanel
              collectorStatus={state.collectorStatus}
              collector={state.collector}
              source={state.collectSource}
              collectorError={state.collectorError}
              localStatus={state.localStatus}
              localAccount={state.localAccount}
              localConversations={state.localConversations}
              localError={state.localError}
              localQuery={state.localQuery}
              localSelected={state.localSelected}
              progress={state.collectProgress}
              t={t}
              onRefreshStatus={handleRefreshCollector}
              onSource={handleCollectSource}
              onAccount={handleLocalAccount}
              onLoadLocal={handleLoadLocal}
              onLocalQuery={handleLocalQuery}
              onToggleLocal={handleToggleLocal}
              onSelectAll={handleSelectLocal}
              onAcquireKeys={handleAcquireKeysClick}
              onCollect={handleCollectClick}
              onExport={handleExportClick}
              onDelete={handleDeleteClick}
              withMedia={state.withMedia}
              onWithMedia={handleWithMedia}
              exportRoot={state.exportRoot}
              onCancel={handleCancelCollect}
              onDismiss={handleDismissCollect}
              onNotify={showNotice}
            />
          )}

          {state.activeTab === 'import' && (
            <ImportPanel
              importState={state.importState}
              t={t}
              onStartImport={handleStartImport}
              onCancelImport={handleCancelImport}
              onNotify={showNotice}
            />
          )}
        </main>

        <InspectorPanel
          message={selectedMessage}
          speechReady={speechReady}
          evidence={state.evidence}
          previews={state.previews}
          uploadBusy={state.uploadBusy}
          mediaBusyId={state.mediaBusyId}
          transcribeBusyId={state.transcribeBusyId}
          draftText={state.draftText}
          draftMode={state.draftMode}
          t={t}
          onAttachMedia={handleAttachMedia}
          onPreviewMedia={handlePreviewMedia}
          onClosePreview={handleClosePreview}
          onTranscribeMedia={handleTranscribeMedia}
          onDraftChange={handleDraftChange}
          onDraftModeChange={handleDraftModeChange}
          onRegenerateDraft={handleRegenerateDraft}
          onSendDraft={handleSendDraft}
          onOpenContext={handleOpenContext}
          onPinToggle={handlePinToggle}
          onUnpinEvidence={handleUnpinEvidence}
          onNotify={showNotice}
        />
      </div>

      <Modal
        open={deletePending !== null}
        onClose={handleCloseDelete}
        title={t('collect.deleteTitle')}
        description={t('collect.deleteDesc', { count: deletePending?.length ?? 0 })}
        closeLabel={t('collect.cancelBtn')}
        footer={(
          <div className={css.rowActions}>
            <Button variant="ghost" size="sm" onClick={handleCloseDelete}>{t('collect.cancelBtn')}</Button>
            <Button variant="primary" size="sm" onClick={handleDeleteConfirm}>{t('collect.deleteConfirmBtn')}</Button>
          </div>
        )}
      >
        {null}
      </Modal>

      <Modal
        open={scheduleOpen}
        onClose={handleCloseSchedule}
        title={t('digest.scheduleTitle')}
        description={t('digest.scheduleDesc')}
        closeLabel={t('notice.dismiss')}
        footer={(
          <div className={css.rowActions}>
            <Button variant="ghost" size="sm" onClick={handleCloseSchedule}>
              {t('digest.scheduleCancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={state.scheduleBusy}
              onClick={handleConfirmSchedule}
            >
              {t('digest.scheduleConfirm')}
            </Button>
          </div>
        )}
      >
        <div className={css.formGrid}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('digest.scheduleHour')}</span>
            <input
              type="number"
              min={0}
              max={23}
              step={1}
              className={css.textInput}
              value={scheduleHour}
              onChange={(event) => { setScheduleHour(event.target.value) }}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('digest.scheduleZone')}</span>
            <input
              type="text"
              className={css.textInput}
              value={scheduleZone}
              onChange={(event) => { setScheduleZone(event.target.value) }}
            />
          </label>
        </div>
        {scheduleError !== null && <p className={css.errorText} role="alert">{scheduleError}</p>}
      </Modal>
    </div>
  )
}
