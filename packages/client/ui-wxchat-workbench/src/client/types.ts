/** Type-only contract bindings over `@deepseek-ai/dsh-wxchat-core/types`. */
import type { RemoteDecoded, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  Account,
  AccountStats,
  ActionItem,
  Attachment,
  Conversation,
  Digest,
  Filter,
  ImportBatch,
  ImportResult,
  Message,
  Overview,
  Source,
  Upload,
  Workbench,
} from '@deepseek-ai/dsh-wxchat-core/types'

export type {
  Account,
  AccountStats,
  ActionItem,
  Attachment,
  Conversation,
  Digest,
  Filter,
  ImportBatch,
  ImportResult,
  Message,
  Overview,
  Source,
  Upload,
  Workbench,
}

/** Remote face matching the generated `wxchat` namespace methods. */
export type WxchatRemote = {
  [K in keyof Workbench]: (
    ...args: Parameters<Workbench[K]>
  ) => Promise<RemoteResult<RemoteDecoded<Awaited<ReturnType<Workbench[K]>>>>>
}

/** Primary view tabs inside the workbench main panel. */
export type WorkbenchTab = 'conversations' | 'search' | 'digest' | 'import'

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
  readonly notice: WorkbenchNotice | null
}
