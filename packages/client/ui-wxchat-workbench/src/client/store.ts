/**
 * Framework-free state controller for the WeChat AI Workbench and its right-sidebar evidence tab.
 * Owns RPC orchestration, streaming import cancellation, revocable Blob URL lifetimes,
 * citation pins, and reference-only draft generation.
 */
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteDecoded } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { buildReferenceDraft, digestWindow, validateScheduleInput } from './draft.ts'
import { importJsonlFiles, validateAccountId } from './importer.ts'
import { BlobUrlRegistry, bytesToBase64, validateMediaFile } from './media.ts'
import type {
  ActionItem,
  Attachment,
  CollectLogLine,
  CollectProgress,
  CollectorEvent,
  CollectorStatus,
  Conversation,
  LocalConversation,
  DigestPreset,
  EvidencePin,
  Filter,
  ImportProgress,
  Message,
  Source,
  WorkbenchNotice,
  WorkbenchState,
  WorkbenchTab,
  WxchatCollectorRemote,
  WxchatRemote,
} from './types.ts'

/** Default conversation page size. */
export const CONVERSATION_PAGE_SIZE = 50

/** Default message page size when browsing a conversation. */
export const MESSAGE_PAGE_SIZE = 30

/** Default search result limit. */
export const SEARCH_LIMIT = 50

const IDLE_IMPORT: ImportProgress = {
  status: 'idle',
  fileIndex: 0,
  totalFiles: 0,
  fileName: '',
  bytesRead: 0,
  totalBytes: 0,
  batchesSent: 0,
  added: 0,
  updated: 0,
  unchanged: 0,
  rejected: 0,
}

const IDLE_COLLECT: CollectProgress = {
  status: 'idle', phase: null, scanPercent: null, detail: '', exportDir: null, total: 0, done: 0, skipped: 0, messages: 0, added: 0, updated: 0, unchanged: 0, rejected: 0, current: '', log: [],
}

/** Locale key of one collector phase. */
function phaseKey(phase: 'launch' | 'scan' | 'export' | 'ingest' | 'decrypt'): CollectLogLine['key'] {
  if (phase === 'launch') return 'collect.phaseLaunch'
  if (phase === 'scan') return 'collect.phaseScan'
  if (phase === 'export') return 'collect.phaseExport'
  if (phase === 'decrypt') return 'collect.phaseDecrypt'
  return 'collect.phaseIngest'
}

/** Locale key of a collector phase for the progress card title. */
export function phaseTitleKey(phase: CollectProgress['phase'], t: (key: 'collect.phaseList' | 'collect.phaseExportDisk', vars?: Record<string, unknown>) => string): string | undefined {
  if (phase === 'list') return t('collect.phaseList')
  if (phase === 'exportDisk') return t('collect.phaseExportDisk')
  return undefined
}

/** Keep the newest `limit` log lines. */
function appendLog(log: readonly CollectLogLine[], line: CollectLogLine, limit = 30): readonly CollectLogLine[] {
  return [...log, line].slice(-limit)
}

function initialState(): WorkbenchState {
  const filter: Filter = {}
  return {
    activeTab: 'conversations',
    overviewStatus: 'idle',
    overview: null,
    filter,
    conversationsStatus: 'idle',
    conversations: [],
    conversationsHasMore: false,
    messagesStatus: 'idle',
    messages: [],
    messagesHasMore: false,
    selectedConvUid: null,
    selectedMessageUid: null,
    searchStatus: 'idle',
    searchQuery: '',
    searchResults: [],
    contextTargetUid: null,
    contextStatus: 'idle',
    contextMessages: [],
    digestPreset: 'today',
    digestStatus: 'idle',
    digest: null,
    evidence: [],
    draftText: buildReferenceDraft({ filter, evidence: [] }),
    draftDirty: false,
    draftMode: 'append',
    importState: IDLE_IMPORT,
    aiBusy: false,
    mediaBusyId: null,
    uploadBusy: false,
    transcribeBusyId: null,
    previews: {},
    scheduleBusy: false,
    lastScheduleId: null,
    collectorStatus: 'idle',
    collector: null,
    collectSource: 'wechat',
    withMedia: true,
    exportRoot: null,
    localStatus: 'idle',
    localAccount: null,
    localConversations: [],
    localQuery: '',
    localSelected: [],
    collectProgress: IDLE_COLLECT,
    analysisConvUid: null,
    analysisStatus: 'idle',
    analysis: null,
    notice: null,
  }
}

function errorText(result: RemoteResult<unknown> | undefined, fallback: string): string {
  if (result === undefined) return fallback
  return result.ok ? fallback : result.error.message || fallback
}

async function settle<T>(call: () => Promise<RemoteResult<T>>): Promise<RemoteResult<T> | undefined> {
  try {
    return await call()
  } catch {
    return undefined
  }
}

function pinFromMessage(message: Message, kind?: ActionItem['kind']): EvidencePin {
  return {
    uid: message.uid,
    convUid: message.convUid,
    convName: message.convName,
    source: message.source,
    accountId: message.accountId,
    timestamp: message.timestamp,
    ...(kind === undefined ? {} : { kind }),
  }
}

function patchMessage(list: readonly Message[], updated: Message): readonly Message[] {
  return list.map(item => (item.uid === updated.uid ? updated : item))
}

function appendAttachment(message: Message, attachment: Attachment): Message {
  if (message.media.some(item => item.id === attachment.id)) return message
  return { ...message, media: [...message.media, attachment] }
}

function applyTranscript(message: Message, transcript: string): Message {
  return { ...message, voiceTranscript: transcript }
}

/** Reactive workbench controller shared by the main panel and right-sidebar evidence tab. */
export class WorkbenchController {
  /** Immutable reactive state snapshot subscribed to by UI components. */
  readonly store: SnapshotStore<WorkbenchState>
  private readonly blobUrls = new BlobUrlRegistry()
  private importAbort: AbortController | null = null
  private noticeSeq = 0
  private overviewReq = 0
  private convReq = 0
  private msgReq = 0
  private searchReq = 0
  private contextReq = 0
  private digestReq = 0
  private collectorReq = 0
  private localReq = 0
  private analysisReq = 0
  private collectAbort: AbortController | null = null
  private loadedMessagesConvUid: string | null = null
  private disposed = false

  constructor(private readonly remote: WxchatRemote, private readonly collector: WxchatCollectorRemote) {
    this.store = createSnapshotStore(initialState())
  }

  private get state(): WorkbenchState {
    return this.store.getSnapshot()
  }

  private patch(partial: Partial<WorkbenchState>): void {
    if (this.disposed) return
    const current = this.state
    this.store.set({ ...current, ...partial })
  }

  private pushNotice(tone: WorkbenchNotice['tone'], message: string): void {
    this.noticeSeq += 1
    this.patch({ notice: { id: this.noticeSeq, tone, message } })
  }

  /** Dismiss the active workbench notice banner. */
  dismissNotice(): void {
    this.patch({ notice: null })
  }

  /**
   * Switch the active main workbench tab.
   * @param tab - Target tab identifier.
   */
  setTab(tab: WorkbenchTab): void {
    this.patch({ activeTab: tab })
  }

  /**
   * Update the editable reference-only draft text and mark it dirty.
   * @param text - New draft text entered by the user.
   */
  setDraftText(text: string): void {
    this.patch({ draftText: text, draftDirty: true })
  }

  /**
   * Select how the draft merges into the session composer.
   * @param mode - `'append'` or `'replace'`.
   */
  setDraftMode(mode: 'append' | 'replace'): void {
    this.patch({ draftMode: mode })
  }

  /**
   * Regenerate the reference-only draft template from current opaque state.
   * @param force - When true, overwrites manual edits.
   */
  regenerateDraft(force = false): void {
    const s = this.state
    if (!force && s.draftDirty) return
    this.patch({
      draftText: buildReferenceDraft({
        filter: s.filter,
        selectedConvUid: s.selectedConvUid,
        selectedMessageUid: s.selectedMessageUid,
        evidence: s.evidence,
      }),
      draftDirty: false,
    })
  }

  private syncDraftIfClean(): void {
    if (!this.state.draftDirty) this.regenerateDraft(true)
  }

  /** Load overview stats and refresh the conversation list for the active filter. */
  async refreshAll(): Promise<void> {
    await Promise.all([this.loadOverview(), this.loadConversations()])
  }

  /** Load archive overview statistics and flags from the Host API. */
  async loadOverview(): Promise<void> {
    const req = ++this.overviewReq
    this.patch({ overviewStatus: 'loading', overviewError: undefined })
    const result = await settle(() => this.remote.overview())
    if (this.disposed || req !== this.overviewReq) return
    if (result === undefined || !result.ok) {
      this.patch({ overviewStatus: 'error', overviewError: errorText(result, 'Overview unavailable') })
      return
    }
    this.patch({ overviewStatus: 'ready', overview: result.value, overviewError: undefined })
  }

  private filterKey(filter: Filter): string {
    const clean = this.scopedFilter(filter)
    return JSON.stringify([clean.source ?? null, clean.accountId ?? null, clean.sender ?? null, clean.since ?? null, clean.until ?? null])
  }

  /**
   * Load or append a page of conversations matching the given or current filter.
   * Always reloads the active conversation timeline when not appending.
   * @param nextFilter - Optional replacement filter.
   * @param append - When true, fetches the next page and deduplicates by UID.
   */
  async loadConversations(nextFilter?: Filter, append = false): Promise<void> {
    const filter = nextFilter ?? this.state.filter
    const filterChanged = !append && this.filterKey(filter) !== this.filterKey(this.state.filter)
    const req = ++this.convReq
    const offset = append ? this.state.conversations.length : 0

    if (filterChanged) {
      this.msgReq += 1
      this.searchReq += 1
      this.contextReq += 1
      this.digestReq += 1
      this.loadedMessagesConvUid = null
      this.patch({
        filter,
        conversationsStatus: 'loading',
        conversationsError: undefined,
        conversationsHasMore: false,
        messagesStatus: 'idle',
        messages: [],
        messagesHasMore: false,
        messagesError: undefined,
        selectedMessageUid: null,
        searchStatus: 'idle',
        searchResults: [],
        searchError: undefined,
        contextTargetUid: null,
        contextStatus: 'idle',
        contextMessages: [],
        contextError: undefined,
        digestStatus: 'idle',
        digest: null,
        digestError: undefined,
      })
    } else {
      this.patch({
        filter,
        conversationsStatus: append ? 'loadingMore' : 'loading',
        conversationsError: undefined,
      })
    }

    const requestFilter: Filter = {
      ...this.scopedFilter(filter),
      offset,
      limit: CONVERSATION_PAGE_SIZE,
    }
    const result = await settle(() => this.remote.listConversations(requestFilter))
    if (this.disposed || req !== this.convReq) return
    if (result === undefined || !result.ok) {
      this.patch({ conversationsStatus: 'error', conversationsError: errorText(result, 'Conversations unavailable') })
      return
    }
    const page = result.value
    const conversations = append
      ? [...this.state.conversations, ...page.filter(conv => !this.state.conversations.some(existing => existing.uid === conv.uid))]
      : page
    const conversationsHasMore = page.length >= CONVERSATION_PAGE_SIZE
    const keepSelected = conversations.some(conv => conv.uid === this.state.selectedConvUid)
    const nextConvUid = keepSelected ? this.state.selectedConvUid : (conversations[0]?.uid ?? null)
    const selectionChanged = nextConvUid !== this.state.selectedConvUid
    if (!append && selectionChanged) {
      this.contextReq += 1
      this.loadedMessagesConvUid = null
    }
    this.patch({
      conversationsStatus: 'ready',
      conversations,
      conversationsHasMore,
      conversationsError: undefined,
      selectedConvUid: nextConvUid,
      ...(!append && selectionChanged ? {
        contextTargetUid: null,
        contextStatus: 'idle',
        contextMessages: [],
        contextError: undefined,
        selectedMessageUid: null,
        messages: [],
        messagesHasMore: false,
      } : {}),
    })
    this.syncDraftIfClean()
    if (append) return
    if (nextConvUid !== null) {
      // Always reload the active conversation timeline after refresh/filter changes so imports and filters take effect.
      await this.loadMessages(nextConvUid, false)
    } else {
      this.msgReq += 1
      this.loadedMessagesConvUid = null
      this.patch({ messages: [], messagesHasMore: false, messagesStatus: 'ready', selectedMessageUid: null })
    }
  }

  private scopedFilter(filter: Filter): Filter {
    const clean: Filter = {}
    if (filter.source !== undefined) clean.source = filter.source
    if (filter.accountId !== undefined && filter.accountId !== '') clean.accountId = filter.accountId
    if (filter.sender !== undefined && filter.sender.trim() !== '') clean.sender = filter.sender.trim()
    if (filter.since !== undefined) clean.since = filter.since
    if (filter.until !== undefined) clean.until = filter.until
    return clean
  }

  /**
   * Merge filter updates and reload conversations and derived views.
   * @param partial - Filter fields to set or clear (`undefined` removes a field).
   */
  async updateFilter(partial: { [K in keyof Filter]?: Filter[K] | undefined }): Promise<void> {
    const merged: Filter = { ...this.state.filter }
    if ('source' in partial) {
      if (partial.source === undefined) delete merged.source
      else merged.source = partial.source
    }
    if ('accountId' in partial) {
      if (partial.accountId === undefined) delete merged.accountId
      else merged.accountId = partial.accountId
    }
    if ('sender' in partial) {
      if (partial.sender === undefined) delete merged.sender
      else merged.sender = partial.sender
    }
    if ('since' in partial) {
      if (partial.since === undefined) delete merged.since
      else merged.since = partial.since
    }
    if ('until' in partial) {
      if (partial.until === undefined) delete merged.until
      else merged.until = partial.until
    }
    await this.loadConversations(merged)
  }

  /** Clear every active filter field and reload conversations. */
  async resetFilter(): Promise<void> {
    await this.loadConversations({})
  }

  /**
   * Select a conversation, clear any active/pending context, and load its newest-first message page.
   * @param conv - Conversation row selected by the user.
   */
  async selectConversation(conv: Conversation): Promise<void> {
    const changed = conv.uid !== this.state.selectedConvUid || conv.uid !== this.loadedMessagesConvUid
    const clearContext = changed || this.state.contextTargetUid !== null || this.state.contextStatus === 'loading'
    if (clearContext) {
      this.contextReq += 1
    }
    if (changed) {
      this.loadedMessagesConvUid = null
      this.patch({
        selectedConvUid: conv.uid,
        selectedMessageUid: null,
        activeTab: 'conversations',
        messages: [],
        messagesHasMore: false,
        messagesError: undefined,
        contextTargetUid: null,
        contextStatus: 'idle',
        contextMessages: [],
        contextError: undefined,
      })
    } else {
      this.patch({
        activeTab: 'conversations',
        ...(clearContext ? {
          contextTargetUid: null,
          contextStatus: 'idle',
          contextMessages: [],
          contextError: undefined,
        } : {}),
      })
    }
    this.syncDraftIfClean()
    await this.loadMessages(conv.uid, false)
  }

  /**
   * Load paginated messages for a conversation (`getMessages` returns newest first).
   * @param convUid - Target opaque conversation UID.
   * @param append - When true, appends the next older page and deduplicates by UID.
   * @param preserveMessageUid - Optional message UID to retain as the selected anchor after reload.
   */
  async loadMessages(convUid: string, append: boolean, preserveMessageUid?: string): Promise<void> {
    if (append && convUid !== this.loadedMessagesConvUid) return
    const req = ++this.msgReq
    const offset = append ? this.state.messages.length : 0
    const switchingThread = !append && convUid !== this.loadedMessagesConvUid
    if (switchingThread) this.loadedMessagesConvUid = null
    this.patch({
      messagesStatus: append ? 'loadingMore' : 'loading',
      messagesError: undefined,
      ...(switchingThread ? { messages: [], messagesHasMore: false } : {}),
    })
    const filter: Filter = {
      ...this.scopedFilter(this.state.filter),
      convUid,
      offset,
      limit: MESSAGE_PAGE_SIZE,
    }
    const result = await settle(() => this.remote.getMessages(filter))
    if (this.disposed || req !== this.msgReq) return
    if (result === undefined || !result.ok) {
      this.patch({ messagesStatus: 'error', messagesError: errorText(result, 'Messages unavailable') })
      return
    }
    const page = result.value
    const merged = append
      ? [...this.state.messages, ...page.filter(item => !this.state.messages.some(existing => existing.uid === item.uid))]
      : page
    this.loadedMessagesConvUid = convUid
    this.patch({
      messagesStatus: 'ready',
      messages: merged,
      messagesHasMore: page.length >= MESSAGE_PAGE_SIZE,
      messagesError: undefined,
      selectedConvUid: convUid,
      selectedMessageUid: append ? this.state.selectedMessageUid : (preserveMessageUid ?? page[0]?.uid ?? null),
    })
    this.syncDraftIfClean()
  }

  /**
   * Select a message anchor and keep timeline, context, and draft consistent across threads.
   * Also invalidates any pending or mismatched context request on the same thread.
   * @param message - Message selected by the user.
   */
  selectMessage(message: Message): void {
    const crossThread = message.convUid !== this.state.selectedConvUid || message.convUid !== this.loadedMessagesConvUid
    const clearContext = crossThread
      || this.state.contextStatus === 'loading'
      || (this.state.contextTargetUid !== null && this.state.contextTargetUid !== message.uid)
    if (clearContext) {
      this.contextReq += 1
    }
    if (crossThread) {
      this.loadedMessagesConvUid = null
      this.patch({
        selectedMessageUid: message.uid,
        selectedConvUid: message.convUid,
        messages: [],
        messagesHasMore: false,
        messagesError: undefined,
        contextTargetUid: null,
        contextStatus: 'idle',
        contextMessages: [],
        contextError: undefined,
      })
      this.syncDraftIfClean()
      void this.loadMessages(message.convUid, false, message.uid)
      return
    }
    this.patch({
      selectedMessageUid: message.uid,
      selectedConvUid: message.convUid,
      ...(clearContext ? {
        contextTargetUid: null,
        contextStatus: 'idle',
        contextMessages: [],
        contextError: undefined,
      } : {}),
    })
    this.syncDraftIfClean()
  }

  /**
   * Find a loaded message by uid across messages, search results, context, and digest items.
   * @param uid - Opaque message UID or null.
   * @returns Matching loaded message, or undefined.
   */
  findMessage(uid: string | null): Message | undefined {
    if (uid === null) return undefined
    const s = this.state
    return s.messages.find(item => item.uid === uid)
      ?? s.contextMessages.find(item => item.uid === uid)
      ?? s.searchResults.find(item => item.uid === uid)
      ?? s.digest?.items.find(item => item.message.uid === uid)?.message
  }

  /**
   * Run global keyword search across indexed messages.
   * @param query - Optional keyword override; defaults to current search input.
   */
  async search(query?: string): Promise<void> {
    const trimmed = (query ?? this.state.searchQuery).trim()
    this.patch({ searchQuery: trimmed, activeTab: 'search' })
    if (trimmed.length === 0) {
      this.patch({ searchStatus: 'idle', searchResults: [], searchError: undefined })
      return
    }
    const req = ++this.searchReq
    this.patch({ searchStatus: 'loading', searchError: undefined })
    const filter: Filter = { ...this.scopedFilter(this.state.filter), query: trimmed, limit: SEARCH_LIMIT }
    const result = await settle(() => this.remote.searchMessages(filter))
    if (this.disposed || req !== this.searchReq) return
    if (result === undefined || !result.ok) {
      this.patch({ searchStatus: 'error', searchError: errorText(result, 'Search unavailable') })
      return
    }
    this.patch({ searchStatus: 'ready', searchResults: result.value, searchError: undefined })
    this.syncDraftIfClean()
  }

  /**
   * Update the search input box text without submitting yet.
   * @param query - Draft keyword text.
   */
  setSearchQuery(query: string): void {
    this.patch({ searchQuery: query })
  }

  /**
   * Load chronological context surrounding a message anchor via `getContext`.
   * Clears any previous context immediately on loading and errors, and keeps the
   * conversation timeline synchronized when opening context for another thread.
   * @param messageUid - Opaque anchor message UID.
   */
  async openContext(messageUid: string): Promise<void> {
    const req = ++this.contextReq
    const knownConvUid = this.findMessage(messageUid)?.convUid
    const knownThreadMismatch = knownConvUid !== undefined
      && (knownConvUid !== this.state.selectedConvUid || knownConvUid !== this.loadedMessagesConvUid)
    if (knownThreadMismatch) {
      this.loadedMessagesConvUid = null
    }
    this.patch({
      contextTargetUid: messageUid,
      selectedMessageUid: messageUid,
      contextStatus: 'loading',
      contextMessages: [],
      contextError: undefined,
      ...(knownThreadMismatch ? {
        selectedConvUid: knownConvUid,
        messages: [],
        messagesHasMore: false,
        messagesError: undefined,
      } : {}),
    })
    this.syncDraftIfClean()
    const timelineSync = knownThreadMismatch
      ? this.loadMessages(knownConvUid, false, messageUid)
      : undefined
    const result = await settle(() => this.remote.getContext(messageUid))
    if (this.disposed || req !== this.contextReq) return
    if (result === undefined || !result.ok) {
      this.patch({
        contextStatus: 'error',
        contextMessages: [],
        contextError: errorText(result, 'Context unavailable'),
      })
      if (timelineSync !== undefined) await timelineSync
      return
    }
    const anchor = result.value.find(item => item.uid === messageUid)
    const targetConvUid = anchor?.convUid ?? knownConvUid ?? this.state.selectedConvUid
    const resolvedThreadMismatch = targetConvUid !== null && targetConvUid !== this.loadedMessagesConvUid && !knownThreadMismatch
    if (resolvedThreadMismatch) {
      this.loadedMessagesConvUid = null
    }
    this.patch({
      contextStatus: 'ready',
      contextMessages: result.value,
      contextError: undefined,
      selectedConvUid: targetConvUid,
      selectedMessageUid: messageUid,
      ...(resolvedThreadMismatch ? {
        messages: [],
        messagesHasMore: false,
        messagesError: undefined,
      } : {}),
    })
    this.syncDraftIfClean()
    if (timelineSync !== undefined) {
      await timelineSync
    } else if (resolvedThreadMismatch) {
      await this.loadMessages(targetConvUid, false, messageUid)
    }
  }

  /** Close the context drawer and invalidate any in-flight context read. */
  closeContext(): void {
    this.contextReq += 1
    this.patch({ contextTargetUid: null, contextStatus: 'idle', contextMessages: [], contextError: undefined })
  }

  /**
   * Choose a preset window for the daily digest view.
   * @param preset - Digest window preset.
   */
  setDigestPreset(preset: DigestPreset): void {
    this.patch({ digestPreset: preset })
  }

  /**
   * Generate a bounded daily digest with heuristic action candidates.
   * @param preset - Optional window preset override.
   */
  async generateDigest(preset?: DigestPreset): Promise<void> {
    const chosen = preset ?? this.state.digestPreset
    const req = ++this.digestReq
    this.patch({ activeTab: 'digest', digestPreset: chosen, digestStatus: 'loading', digestError: undefined })
    const windowBounds = digestWindow(chosen)
    const base = this.scopedFilter(this.state.filter)
    const filter: Filter = chosen === 'custom'
      ? base
      : { ...base, ...windowBounds }
    const result = await settle(() => this.remote.digest(filter))
    if (this.disposed || req !== this.digestReq) return
    if (result === undefined || !result.ok) {
      this.patch({ digestStatus: 'error', digestError: errorText(result, 'Digest unavailable') })
      return
    }
    this.patch({ digestStatus: 'ready', digest: result.value, digestError: undefined })
  }

  /**
   * Pin a message citation anchor to the shared evidence queue.
   * @param message - Message to pin.
   * @param kind - Optional heuristic candidate kind from a digest item.
   */
  pinMessage(message: Message, kind?: ActionItem['kind']): void {
    if (this.state.evidence.some(item => item.uid === message.uid)) return
    const next = [...this.state.evidence, pinFromMessage(message, kind)]
    this.patch({ evidence: next })
    this.syncDraftIfClean()
  }

  /**
   * Remove one citation anchor from the evidence queue.
   * @param uid - Opaque message UID to unpin.
   */
  unpinEvidence(uid: string): void {
    this.patch({ evidence: this.state.evidence.filter(item => item.uid !== uid) })
    this.syncDraftIfClean()
  }

  /** Clear all pinned evidence anchors. */
  clearEvidence(): void {
    this.patch({ evidence: [] })
    this.syncDraftIfClean()
  }

  /**
   * Explicitly toggle AI access consent via `setAiEnabled`.
   * @param enabled - Desired AI authorization state.
   * @returns True when the Host accepted and updated the consent flag.
   */
  async setAiEnabled(enabled: boolean): Promise<boolean> {
    if (this.state.aiBusy) return false
    this.patch({ aiBusy: true })
    const result = await settle(() => this.remote.setAiEnabled(enabled))
    if (this.disposed) return false
    if (result === undefined || !result.ok) {
      this.patch({ aiBusy: false })
      this.pushNotice('error', errorText(result, 'Failed to update AI consent'))
      return false
    }
    const currentOverview = this.state.overview
    this.patch({
      aiBusy: false,
      overview: currentOverview === null ? null : { ...currentOverview, aiEnabled: result.value },
    })
    return true
  }

  /**
   * Stream one or more user-selected JSONL files into bounded chunks.
   * @param source - Explicit message source (`wechat` or `wecom`).
   * @param rawAccountId - User-supplied account label.
   * @param files - User-selected JSONL files to stream.
   * @returns Final aggregated import progress snapshot, or undefined when inputs are invalid.
   */
  async runImport(source: Source, rawAccountId: string, files: readonly File[]): Promise<ImportProgress | undefined> {
    const accountId = validateAccountId(rawAccountId)
    if (accountId === undefined || files.length === 0) return undefined
    this.importAbort?.abort()
    const controller = new AbortController()
    this.importAbort = controller
    const final = await importJsonlFiles({
      source,
      accountId,
      files,
      signal: controller.signal,
      sendBatch: input => this.remote.importBatch(input),
      onProgress: (progress) => {
        if (!this.disposed && this.importAbort === controller) {
          this.patch({ importState: progress })
        }
      },
    })
    if (this.importAbort === controller) this.importAbort = null
    if (!this.disposed && final.status === 'done') {
      await this.refreshAll()
    }
    return final
  }

  /** Abort any running streaming JSONL import. */
  cancelImport(): void {
    this.importAbort?.abort()
  }

  /**
   * Validate and attach a user-selected image/audio file to a message.
   * Patches loaded messages, context, search results, and digest items.
   * @param messageUid - Opaque target message UID.
   * @param file - User-selected image or audio file.
   * @returns Upload outcome with attachment metadata or structured failure reason.
   */
  async attachMedia(
    messageUid: string,
    file: File,
  ): Promise<{ ok: true; attachment: Attachment } | { ok: false; reason: 'size' | 'type' | 'rpc'; message?: string }> {
    const validation = await validateMediaFile(file)
    if (!validation.ok) return validation
    this.patch({ uploadBusy: true })
    const result = await settle(() => this.remote.attach({
      messageUid,
      name: validation.name,
      base64: bytesToBase64(validation.bytes),
    }))
    if (this.disposed) return { ok: false, reason: 'rpc' }
    if (result === undefined || !result.ok) {
      this.patch({ uploadBusy: false })
      return { ok: false, reason: 'rpc', message: errorText(result, 'Upload failed') }
    }
    const attachment = result.value
    const target = this.findMessage(messageUid)
    if (target !== undefined) {
      const updated = appendAttachment(target, attachment)
      const currentDigest = this.state.digest
      this.patch({
        uploadBusy: false,
        messages: patchMessage(this.state.messages, updated),
        contextMessages: patchMessage(this.state.contextMessages, updated),
        searchResults: patchMessage(this.state.searchResults, updated),
        digest: currentDigest === null ? null : {
          ...currentDigest,
          items: currentDigest.items.map(item => (item.message.uid === updated.uid ? { ...item, message: updated } : item)),
        },
      })
    } else {
      this.patch({ uploadBusy: false })
    }
    await this.loadOverview()
    return { ok: true, attachment }
  }

  /**
   * Fetch attachment bytes and expose a revocable Blob URL preview.
   * @param attachment - Locally stored attachment metadata.
   * @returns True when preview bytes loaded and a Blob URL was created.
   */
  async previewMedia(attachment: Attachment): Promise<boolean> {
    this.patch({ mediaBusyId: attachment.id })
    const result = await settle(() => this.remote.media(attachment.id))
    if (this.disposed) return false
    if (result === undefined || !result.ok) {
      this.patch({ mediaBusyId: null })
      this.pushNotice('error', errorText(result, 'Preview failed'))
      return false
    }
    const url = this.blobUrls.create(attachment.id, result.value.bytes, attachment.mime)
    this.patch({
      mediaBusyId: null,
      previews: {
        ...this.state.previews,
        [attachment.id]: {
          attachmentId: attachment.id,
          name: attachment.name,
          mime: attachment.mime,
          url,
        },
      },
    })
    return true
  }

  /**
   * Close an attachment preview and revoke its Blob URL.
   * @param attachmentId - Attachment identifier.
   */
  closePreview(attachmentId: number): void {
    this.blobUrls.revoke(attachmentId)
    if (!(attachmentId in this.state.previews)) return
    const next = Object.fromEntries(
      Object.entries(this.state.previews).filter(([key]) => Number(key) !== attachmentId),
    )
    this.patch({ previews: next })
  }

  /**
   * Invoke local transcription for a WAV audio attachment when `speechReady` is true.
   * Patches loaded messages, context, search results, and digest items.
   * @param messageUid - Opaque owning message UID.
   * @param attachmentId - WAV attachment identifier.
   * @returns True when transcription succeeded and updated state.
   */
  async transcribeMedia(messageUid: string, attachmentId: number): Promise<boolean> {
    if (this.state.overview?.speechReady !== true) return false
    const existing = this.findMessage(messageUid)?.media.find(item => item.id === attachmentId)
    if (existing !== undefined && existing.mime !== 'audio/wav') return false
    this.patch({ transcribeBusyId: attachmentId })
    const result = await settle(() => this.remote.transcribe(attachmentId))
    if (this.disposed) return false
    if (result === undefined || !result.ok) {
      this.patch({ transcribeBusyId: null })
      this.pushNotice('error', errorText(result, 'Transcription failed'))
      return false
    }
    const target = this.findMessage(messageUid)
    if (target !== undefined) {
      const updated = applyTranscript(target, result.value)
      const currentDigest = this.state.digest
      this.patch({
        transcribeBusyId: null,
        messages: patchMessage(this.state.messages, updated),
        contextMessages: patchMessage(this.state.contextMessages, updated),
        searchResults: patchMessage(this.state.searchResults, updated),
        digest: currentDigest === null ? null : {
          ...currentDigest,
          items: currentDigest.items.map(item => (item.message.uid === updated.uid ? { ...item, message: updated } : item)),
        },
      })
    } else {
      this.patch({ transcribeBusyId: null })
    }
    await this.loadOverview()
    return true
  }

  /**
   * Schedule an opt-in daily digest task after explicit confirmation in the UI.
   * @param hour - Hour of day integer (0–23).
   * @param timeZone - IANA time zone identifier.
   * @returns Scheduled task ID or failure message.
   */
  async scheduleDigest(hour: number, timeZone: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
    const valid = validateScheduleInput(hour, timeZone)
    if (!valid.ok) return { ok: false, message: 'Invalid hour or time zone' }
    this.patch({ scheduleBusy: true })
    const result = await settle(() => this.remote.scheduleDigest(valid.hour, valid.timeZone))
    if (this.disposed) return { ok: false, message: 'Disposed' }
    if (result === undefined || !result.ok) {
      const message = errorText(result, 'Schedule failed')
      this.patch({ scheduleBusy: false })
      return { ok: false, message }
    }
    this.patch({ scheduleBusy: false, lastScheduleId: result.value })
    return { ok: true, id: result.value }
  }

  /** Load collector environment facts: runtime, WeChat state, key coverage and wxkit. */
  async loadCollectorStatus(): Promise<void> {
    const req = ++this.collectorReq
    this.patch({ collectorStatus: 'loading', collectorError: undefined })
    const result = await settle(() => this.collector.status())
    if (this.disposed || req !== this.collectorReq) return
    if (result === undefined || !result.ok) {
      this.patch({ collectorStatus: 'error', collectorError: errorText(result, 'Collector unavailable') })
      return
    }
    this.patch({ collectorStatus: 'ready', collector: result.value, collectorError: undefined,
      localAccount: this.state.localAccount ?? this.firstAccount(result.value, this.state.collectSource) })
    const root = await settle(() => this.collector.exportRoot())
    if (root?.ok) this.patch({ exportRoot: root.value.root })
  }

  /** Default local account of a source in a status value: the first WeCom account with a usable key, else the first. */
  private firstAccount(collector: CollectorStatus | null, source: Source): string | null {
    if (collector === null) return null
    if (source === 'wecom') return collector.wecom.accounts.find(acc => acc.masterOk)?.account ?? collector.wecom.accounts[0]?.account ?? null
    return collector.accounts[0]?.wxid ?? null
  }

  /**
   * Switch the local account whose threads are listed; resets the thread list.
   * @param accountId - Local account id.
   */
  setLocalAccount(accountId: string): void {
    if (accountId === this.state.localAccount) return
    this.localReq++
    this.patch({ localAccount: accountId, localStatus: 'idle', localConversations: [], localSelected: [], localQuery: '', localError: undefined })
  }

  /**
   * Switch between personal WeChat and WeCom as the collection source; resets the thread list.
   * @param source - Source to collect from.
   */
  setCollectSource(source: Source): void {
    if (source === this.state.collectSource) return
    this.localReq++
    this.patch({ collectSource: source, localStatus: 'idle', localConversations: [], localSelected: [], localQuery: '',
      localAccount: this.firstAccount(this.state.collector, source), localError: undefined })
  }

  /**
   * List exportable local threads of one local account.
   * @param accountId - Local account directory name; defaults to the active local account.
   * @param source - Source; defaults to the active source.
   */
  async loadLocalConversations(accountId: string = this.state.localAccount ?? '', source: Source = this.state.collectSource): Promise<void> {
    if (!accountId) return
    const req = ++this.localReq
    this.patch({ localStatus: 'loading', localAccount: accountId, localError: undefined })
    let conversations: LocalConversation[] | null = null
    await this.runCollect(signal => this.collector.listLocal(accountId, source, signal), {
      initial: { phase: 'list', log: [{ key: 'collect.phaseList' }] },
      onFrame: (frame) => {
        if (frame.type === 'conversations') conversations = frame.conversations
      },
      req,
      onDone: () => {
        const selected = new Set(this.state.localSelected)
        this.patch({ localStatus: 'ready', localConversations: conversations ?? [],
          localSelected: (conversations ?? []).filter(conv => selected.has(conv.user)).map(conv => conv.user) })
      },
      quiet: true,
      onError: (code, message) => {
        this.patch({ localStatus: 'error', localError: code ?? message })
      },
      onCancel: () => {
        this.patch({ localStatus: 'idle' })
      },
    })
  }

  /**
   * Filter the local thread list by literal text.
   * @param query - Literal text matched against names and usernames.
   */
  setLocalQuery(query: string): void {
    this.patch({ localQuery: query })
  }

  /**
   * Toggle one local thread's selection for the next collection.
   * @param user - Thread username.
   */
  toggleLocal(user: string): void {
    const selected = new Set(this.state.localSelected)
    if (selected.has(user)) selected.delete(user)
    else selected.add(user)
    this.patch({ localSelected: [...selected] })
  }

  /**
   * Select or clear every local thread at once.
   * @param users - Thread usernames to select.
   */
  setLocalSelected(users: readonly string[]): void {
    this.patch({ localSelected: [...users] })
  }

  private collectRunning(progress: CollectProgress): boolean {
    return progress.status === 'running'
  }

  private applyCollectFrame(frame: RemoteDecoded<CollectorEvent>): void {
    const p = this.state.collectProgress
    if (frame.type === 'phase') {
      const key = phaseKey(frame.phase)
      this.patch({ collectProgress: { ...p, phase: frame.phase, total: frame.total ?? p.total,
        log: appendLog(p.log, frame.phase === 'export' ? { key, vars: { total: frame.total ?? p.total } } : { key }) } })
      return
    }
    if (frame.type === 'conversation') {
      const name = frame.name || frame.user
      this.patch({ collectProgress: { ...p, phase: 'ingest', done: p.done + 1, messages: p.messages + frame.rows, added: p.added + frame.added,
        updated: p.updated + frame.updated, unchanged: p.unchanged + frame.unchanged, rejected: p.rejected + frame.rejected,
        current: name, log: appendLog(p.log, { key: 'collect.logIngested',
          vars: { name, rows: frame.rows, added: frame.added, attached: frame.attached ? `|${frame.attached}` : '' } }) } })
      return
    }
    if (frame.type === 'progress') {
      this.patch({ collectProgress: { ...p, phase: 'scan', scanPercent: frame.percent,
        log: appendLog(p.log, { key: 'collect.scanProgress', vars: { percent: frame.percent, found: frame.found, dbs: frame.dbs } }) } })
      return
    }
    if (frame.type === 'listProgress') {
      const key = frame.stage === 'wait' ? 'collect.waitProgress' : frame.stage === 'dump' ? 'collect.dumpProgress' : 'collect.decryptProgress'
      const vars = frame.stage === 'wait' ? { elapsed: frame.elapsed, activity: frame.detail ? 'yes' : '' }
        : frame.stage === 'dump' ? { index: frame.done + 1, count: frame.total, comm: frame.detail, percent: frame.percent }
          : { done: frame.done + 1, total: frame.total, db: frame.detail, percent: frame.percent }
      this.patch({ collectProgress: { ...p, phase: frame.stage === 'decrypt' ? 'decrypt' : p.phase ?? 'launch', scanPercent: frame.percent || null, detail: frame.detail,
        log: appendLog(p.log, { key, vars }) } })
      return
    }
    if (frame.type === 'skipped') {
      const name = frame.name || frame.user
      this.patch({ collectProgress: { ...p, skipped: p.skipped + 1, current: name,
        log: appendLog(p.log, { key: 'collect.logSkipped', vars: { name, reason: frame.reason } }) } })
      return
    }
    this.patch({ collectProgress: { ...p, status: 'done', phase: null } })
  }

  /**
   * Run one collector stream to completion, cancellation or failure.
   * @param start - Opens the stream with the owned abort signal.
   * @returns The final progress snapshot.
   */
  private async runCollect(start: (signal: AbortSignal) => AsyncIterable<RemoteDecoded<CollectorEvent>>, hooks?: {
    readonly initial?: Partial<CollectProgress>
    readonly onFrame?: (frame: RemoteDecoded<CollectorEvent>) => void
    readonly onError?: (code: string | undefined, message: string) => void
    readonly onCancel?: () => void
    readonly onDone?: () => void
    readonly req?: number
    readonly quiet?: boolean
  }): Promise<CollectProgress> {
    this.collectAbort?.abort()
    const controller = new AbortController()
    this.collectAbort = controller
    this.patch({ collectProgress: { ...IDLE_COLLECT, ...hooks?.initial, status: 'running' } })
    let final = this.state.collectProgress
    try {
      for await (const frame of start(controller.signal)) {
        if (this.disposed || this.collectAbort !== controller) return this.state.collectProgress
        if (hooks?.req !== undefined && hooks.req !== this.localReq) return this.state.collectProgress
        hooks?.onFrame?.(frame)
        this.applyCollectFrame(frame)
        final = this.state.collectProgress
      }
      if (final.status === 'running') this.patch({ collectProgress: { ...final, status: 'done', phase: null } })
      hooks?.onDone?.()
    } catch (error) {
      if (!this.disposed && this.collectAbort === controller) {
        const code = (error as { code?: string }).code
        const message = error instanceof Error ? error.message : String(error)
        const stale = hooks?.req !== undefined && hooks.req !== this.localReq
        const cancelled = controller.signal.aborted
        this.patch({ collectProgress: { ...this.state.collectProgress, status: cancelled ? 'cancelled' : 'error', phase: null,
          error: code ?? message, detail: message } })
        if (!stale) {
          if (cancelled) hooks?.onCancel?.()
          else hooks?.onError?.(code, message)
        }
      }
    } finally {
      if (this.collectAbort === controller) this.collectAbort = null
    }
    final = this.state.collectProgress
    if (final.status === 'done' && hooks?.quiet !== true) await Promise.all([this.refreshAll(), this.loadCollectorStatus()])
    return final
  }

  /**
   * Launch WeChat through the runtime to derive database keys; WeChat must be closed.
   * @returns The final progress snapshot.
   */
  acquireKeys(): Promise<CollectProgress> {
    return this.runCollect(signal => this.collector.acquireKeys(signal))
  }

  /**
   * Export and ingest the selected local threads; an empty list selects all.
   * @param accountId - Local account directory name.
   * @param users - Thread usernames.
   * @returns The final progress snapshot.
   */
  collectLocal(accountId: string, users: readonly string[], source: Source = this.state.collectSource): Promise<CollectProgress> {
    const { withMedia } = this.state
    return this.runCollect(signal => this.collector.collectLocal({ accountId, conversations: users, source, withMedia }, signal))
  }

  /** Toggle whether collection also exports local images and voice into the archive. */
  setWithMedia(enabled: boolean): void {
    this.patch({ withMedia: enabled })
  }

  /**
   * Export threads to HTML with media under the export root.
   * @param accountId - Local account directory name.
   * @param users - Thread usernames.
   * @param subDir - Subdirectory of the export root, or '' for the root itself.
   * @param source - Source; defaults to the active source.
   * @returns The final progress snapshot, with `exportDir` set on success.
   */
  exportLocal(
    accountId: string, users: readonly string[], subDir: string, source: Source = this.state.collectSource,
  ): Promise<CollectProgress> {
    return this.runCollect(signal => this.collector.exportLocal({ accountId, conversations: users, source, outDir: subDir }, signal), {
      initial: { phase: 'exportDisk', log: [{ key: 'collect.phaseExportDisk' }] },
      onFrame: (frame) => {
        if (frame.type === 'exported') this.patch({ collectProgress: { ...this.state.collectProgress, exportDir: frame.outDir } })
      },
    })
  }

  /**
   * Remove threads from the archive.
   * @param accountId - Local account directory name.
   * @param users - Thread usernames.
   * @param source - Source; defaults to the active source.
   * @returns How many threads were removed, or `undefined` on failure.
   */
  async deleteThreads(
    accountId: string, users: readonly string[], source: Source = this.state.collectSource,
  ): Promise<{ removed: number } | { error: string }> {
    const result = await settle(() => this.collector.deleteThreads(accountId, source, users))
    if (result === undefined) return { error: 'unavailable' }
    if (!result.ok) return { error: result.error.message }
    await this.refreshAll()
    return { removed: result.value.removed }
  }

  /** Abort the active key acquisition or collection. */
  cancelCollect(): void {
    this.collectAbort?.abort()
  }

  /** Reset the progress card after a finished run. */
  dismissCollect(): void {
    if (this.collectRunning(this.state.collectProgress)) return
    this.patch({ collectProgress: IDLE_COLLECT })
  }

  /**
   * Aggregate one imported thread without calling a model; `null` closes the panel.
   * @param convUid - Opaque thread reference.
   */
  async analyze(convUid: string | null): Promise<void> {
    if (convUid === null) {
      this.analysisReq++
      this.patch({ analysisConvUid: null, analysisStatus: 'idle', analysis: null, analysisError: undefined })
      return
    }
    const req = ++this.analysisReq
    this.patch({ analysisConvUid: convUid, analysisStatus: 'loading', analysisError: undefined })
    const result = await settle(() => this.remote.analyze({ convUid }))
    if (this.disposed || req !== this.analysisReq) return
    if (result === undefined || !result.ok) {
      this.patch({ analysisStatus: 'error', analysisError: errorText(result, 'Analysis unavailable') })
      return
    }
    this.patch({ analysisStatus: 'ready', analysis: result.value, analysisError: undefined })
  }

  /**
   * Release the store, abort running work and revoke blob URLs.
   * @returns Nothing.
   */
  dispose(): void {
    this.collectAbort?.abort()
    this.disposed = true
    this.importAbort?.abort()
    this.importAbort = null
    this.blobUrls.revokeAll()
  }
}
