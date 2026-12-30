/** Type-only contract bindings over `@deepseek-ai/dsh-wxchat-core/types`. */
import type { RemoteDecoded, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  Account,
  AccountStats,
  ActionItem,
  Attachment,
  CollectorEvent,
  CollectorStatus,
  CollectRequest,
  Conversation,
  ConversationAnalysis,
  DayStat,
  DeleteResult,
  ExportRequest,
  ExportRoot,
  MediaBytes,
  Digest,
  Filter,
  ImportBatch,
  ImportResult,
  LocalConversation,
  Message,
  Overview,
  ParticipantStat,
  Source,
  TypeStat,
  Upload,
  WecomAccount,
  Workbench,
} from '@deepseek-ai/dsh-wxchat-core/types'

export type {
  Account,
  AccountStats,
  ActionItem,
  Attachment,
  CollectorEvent,
  CollectorStatus,
  CollectRequest,
  Conversation,
  ConversationAnalysis,
  DayStat,
  Digest,
  Filter,
  ImportBatch,
  ImportResult,
  LocalConversation,
  Message,
  Overview,
  ParticipantStat,
  Source,
  TypeStat,
  Upload,
  WecomAccount,
  Workbench,
  DeleteResult,
  ExportRequest,
  ExportRoot,
  MediaBytes,
}

/** Remote face matching the generated `wxchat` namespace methods. */
export type WxchatRemote = {
  [K in keyof Workbench]: (
    ...args: Parameters<Workbench[K]>
  ) => Promise<RemoteResult<RemoteDecoded<Awaited<ReturnType<Workbench[K]>>>>>
}

/** Remote face matching the generated `wxchatCollector` namespace; stream methods stay async-iterable. */
export type WxchatCollectorRemote = {
  status: (signal?: AbortSignal) => Promise<RemoteResult<RemoteDecoded<CollectorStatus>>>
  listLocal: (
    accountId: string, source: Source | undefined, signal?: AbortSignal,
  ) => AsyncIterable<RemoteDecoded<CollectorEvent>>
  acquireKeys: (signal?: AbortSignal) => AsyncIterable<RemoteDecoded<CollectorEvent>>
  collectLocal: (request: CollectRequest, signal?: AbortSignal) => AsyncIterable<RemoteDecoded<CollectorEvent>>
  exportLocal: (request: ExportRequest, signal?: AbortSignal) => AsyncIterable<RemoteDecoded<CollectorEvent>>
  exportRoot: (signal?: AbortSignal) => Promise<RemoteResult<RemoteDecoded<ExportRoot>>>
  deleteThreads: (
    accountId: string, source: Source | undefined, conversations: readonly string[], signal?: AbortSignal,
  ) => Promise<RemoteResult<RemoteDecoded<DeleteResult>>>
}

/** Primary view tabs inside the workbench main panel. */
export type WorkbenchTab = 'conversations' | 'search' | 'digest' | 'collect' | 'import'

/** Date preset for the daily digest view. */
export type DigestPreset = 'today' | '24h' | '7d' | 'custom'

/** Pinned citation anchor containing identifiers and display metadata only (never auto-sent text). */
export interface EvidencePin {
  readonly uid: string
  readonly convUid: string
  readonly convName: string
  readonly source: Source
  readonly accountId: string
  readonly timestamp: number
  readonly kind?: ActionItem['kind']
  readonly label?: string
}

/** Live progress reported during streaming JSONL import. */
export interface ImportProgress {
  readonly status: 'idle' | 'running' | 'done' | 'error' | 'cancelled'
  readonly fileIndex: number
  readonly totalFiles: number
  readonly fileName: string
  readonly bytesRead: number
  readonly totalBytes: number
  readonly batchesSent: number
  readonly added: number
  readonly updated: number
  readonly unchanged: number
  readonly rejected: number
  readonly error?: string | undefined
}

/** Cached blob URL preview for a locally stored attachment. */
export interface MediaPreview {
  readonly attachmentId: number
  readonly name: string
  readonly mime: string
  readonly url: string
}

/** One progress line, translated at render time. */
export interface CollectLogLine {
  readonly key: 'collect.phaseLaunch' | 'collect.phaseScan' | 'collect.phaseExport' | 'collect.phaseIngest' | 'collect.phaseDecrypt' | 'collect.phaseList'
    | 'collect.logIngested' | 'collect.logSkipped' | 'collect.scanProgress' | 'collect.waitProgress' | 'collect.dumpProgress' | 'collect.decryptProgress' | 'collect.phaseExportDisk'
  readonly vars?: Readonly<Record<string, unknown>> | undefined
}

/** Live progress of one local key acquisition or collection run. */
export interface CollectProgress {
  readonly status: 'idle' | 'running' | 'done' | 'error' | 'cancelled'
  readonly phase: 'launch' | 'scan' | 'export' | 'ingest' | 'decrypt' | 'list' | 'exportDisk' | null
  readonly exportDir: string | null
  readonly scanPercent: number | null
  readonly detail: string
  readonly total: number
  readonly done: number
  readonly skipped: number
  readonly messages: number
  readonly added: number
  readonly updated: number
  readonly unchanged: number
  readonly rejected: number
  readonly current: string
  readonly log: readonly CollectLogLine[]
  readonly error?: string | undefined
}

/** Transient user feedback banner inside the workbench. */
export interface WorkbenchNotice {
  readonly id: number
  readonly tone: 'info' | 'success' | 'warning' | 'error'
  readonly message: string
}

/** Complete immutable state snapshot rendered by the workbench and right-sidebar evidence tab. */
export interface WorkbenchState {
  readonly activeTab: WorkbenchTab
  readonly overviewStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly overview: Overview | null
  readonly overviewError?: string | undefined
  readonly filter: Filter
  readonly conversationsStatus: 'idle' | 'loading' | 'loadingMore' | 'ready' | 'error'
  readonly conversations: readonly Conversation[]
  readonly conversationsHasMore: boolean
  readonly conversationsError?: string | undefined
  readonly messagesStatus: 'idle' | 'loading' | 'loadingMore' | 'ready' | 'error'
  readonly messages: readonly Message[]
  readonly messagesHasMore: boolean
  readonly messagesError?: string | undefined
  readonly selectedConvUid: string | null
  readonly selectedMessageUid: string | null
  readonly searchStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly searchQuery: string
  readonly searchResults: readonly Message[]
  readonly searchError?: string | undefined
  readonly contextTargetUid: string | null
  readonly contextStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly contextMessages: readonly Message[]
  readonly contextError?: string | undefined
  readonly digestPreset: DigestPreset
  readonly digestStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly digest: Digest | null
  readonly digestError?: string | undefined
  readonly evidence: readonly EvidencePin[]
  readonly draftText: string
  readonly draftDirty: boolean
  readonly draftMode: 'append' | 'replace'
  readonly importState: ImportProgress
  readonly aiBusy: boolean
  readonly mediaBusyId: number | null
  readonly uploadBusy: boolean
  readonly transcribeBusyId: number | null
  readonly previews: Readonly<Record<number, MediaPreview>>
  readonly scheduleBusy: boolean
  readonly lastScheduleId: string | null
  readonly collectorStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly collector: CollectorStatus | null
  readonly collectSource: Source
  readonly withMedia: boolean
  readonly exportRoot: string | null
  readonly collectorError?: string | undefined
  readonly localStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly localAccount: string | null
  readonly localConversations: readonly LocalConversation[]
  readonly localError?: string | undefined
  readonly localQuery: string
  readonly localSelected: readonly string[]
  readonly collectProgress: CollectProgress
  readonly analysisConvUid: string | null
  readonly analysisStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly analysis: ConversationAnalysis | null
  readonly analysisError?: string | undefined
  readonly notice: WorkbenchNotice | null
}
