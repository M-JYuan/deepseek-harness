/** Attachment bytes for local preview; wrapped because the Gateway only carries nested binary fields. */
export interface MediaBytes {
  bytes: Uint8Array
}

/** Application chosen explicitly on import. */
export type Source = 'wechat' | 'wecom'

/** Native identifiers are scoped by application and user-provided account label. */
export interface Account {
  source: Source
  accountId: string
}

/** Account counters; lastSyncAt is in milliseconds. */
export interface AccountStats extends Account {
  messages: number
  conversations: number
  lastSyncAt: number
}

/** Archive statistics, including the explicit opt-in for model access. */
export interface Overview {
  accounts: AccountStats[]
  messages: number
  conversations: number
  media: number
  transcribed: number
  aiEnabled: boolean
  speechReady: boolean
}

/** Cursor for a single browser-selected chunk of a plain export. */
export interface ImportBatch extends Account {
  jsonl: string
}

/** Counts for one transaction. */
export interface ImportResult {
  added: number
  updated: number
  unchanged: number
  rejected: number
}

/** Query filters; all message times are Unix seconds. */
export interface Filter {
  source?: Source
  accountId?: string
  convUid?: string
  since?: number
  until?: number
  query?: string
  sender?: string
  offset?: number
  limit?: number
}

/** One indexed thread, independent of the Harness session log. */
export interface Conversation extends Account {
  uid: string
  name: string
  messageCount: number
  lastMessageAt: number
  lastPreview: string
}

/** Locally stored attachment; never a host path. */
export interface Attachment {
  id: number
  name: string
  mime: string
}

/** An imported message and its citation anchor. */
export interface Message extends Account {
  uid: string
  convUid: string
  convName: string
  senderName: string
  isSelf: boolean
  timestamp: number
  text: string
  type: string
  voiceTranscript: string
  media: Attachment[]
}

/** Heuristics are candidates, not model conclusions. */
export interface ActionItem {
  kind: 'mention' | 'todo' | 'question' | 'unreplied'
  message: Message
}

/** Bounded digest with evidence. */
export interface Digest {
  total: number
  conversations: Conversation[]
  items: ActionItem[]
}

/** Binary data from a file selector, never a filesystem path. */
export interface Upload {
  messageUid: string
  name: string
  base64: string
}

/** Scoped RPC signatures; generated client methods return RemoteResult of each value. */
export interface Workbench {
  overview(): Promise<Overview>
  importBatch(input: ImportBatch): Promise<ImportResult>
  listConversations(filter: Filter): Promise<Conversation[]>
  getMessages(filter: Filter): Promise<Message[]>
  searchMessages(filter: Filter): Promise<Message[]>
  getContext(messageUid: string): Promise<Message[]>
  digest(filter: Filter): Promise<Digest>
  setAiEnabled(enabled: boolean): Promise<boolean>
  attach(input: Upload): Promise<Attachment>
  media(id: number): Promise<MediaBytes>
  transcribe(id: number): Promise<string>
  scheduleDigest(hour: number, timeZone: string): Promise<string>
  analyze(filter: Filter): Promise<ConversationAnalysis>
}

/** Author of one analysis bucket; `isSelf` marks the archive owner. */
export interface ParticipantStat {
  senderName: string
  isSelf: boolean
  messages: number
}

/** Message count of one native type in the analyzed thread. */
export interface TypeStat {
  type: string
  count: number
}

/** Message count of one calendar day (local `YYYY-MM-DD`). */
export interface DayStat {
  day: string
  count: number
}

/** Deterministic single-thread analysis; counts and candidate items only, never model output. */
export interface ConversationAnalysis {
  conversation: Conversation
  messages: number
  firstAt: number
  lastAt: number
  participants: ParticipantStat[]
  types: TypeStat[]
  days: DayStat[]
  hours: number[]
  items: ActionItem[]
}

/** One local WeCom account and whether its master key is available and valid. */
export interface WecomAccount {
  account: string
  dataDir: string
  hasKey: boolean
  masterOk: boolean
  error: string
}

/** Environment facts of the local collector; counts and paths, never content or keys. */
export interface CollectorStatus {
  python: string
  platform: string
  wechat: { installed: boolean; running: number }
  accounts: { wxid: string; dataDir: string }[]
  keys: { databases: number; keyed: number; messageDatabases: number; messageKeyed: number; missing: string[] }
  wxkit: { path: string; version: string } | null
  home: string
  mirror: string
  wecom: { installed: boolean; running: number; accounts: WecomAccount[]; mirror: string }
}

/** One local conversation the collector can export. */
export interface LocalConversation {
  user: string
  name: string
  rows: number
  lastTime: number
  kind: 'group' | 'chat'
  hidden: boolean
}

/** Which local client a collector call addresses. */
export type CollectorSource = Source

/** Scope of one collection run; an empty `conversations` list selects every local thread. */
export interface CollectRequest {
  accountId: string
  conversations: readonly string[]
  source?: Source | undefined
  /** Export local images and voice with the thread and attach them to the archived messages. */
  withMedia?: boolean | undefined
}

/** An export-to-disk request; `outDir` must be an absolute path under the Host's export root. */
export interface ExportRequest {
  accountId: string
  conversations: readonly string[]
  source?: Source | undefined
  outDir: string
}

/** Result of removing threads from the archive. */
export interface DeleteResult {
  removed: number
}

/** Where exports may be written. */
export interface ExportRoot {
  root: string
}

/** The current WeCom account has no usable master key; the key file is named in the message. */
export interface WecomKeyMissing {
  account: string
}

/** Progress frames of one collector run; `done` is always last. */
export type CollectorEvent =
  | { type: 'phase'; phase: 'launch' | 'scan' | 'export' | 'ingest' | 'decrypt'; total?: number }
  | { type: 'progress'; percent: number; found: number; dbs: number; elapsed: number }
  | { type: 'listProgress'; stage: 'wait' | 'dump' | 'decrypt'; percent: number; elapsed: number; detail: string; done: number; total: number }
  | { type: 'conversations'; conversations: LocalConversation[] }
  | { type: 'exported'; outDir: string }
  | { type: 'conversation'; user: string; name: string; rows: number; added: number; updated: number; unchanged: number; rejected: number; attached?: number | undefined }
  | { type: 'skipped'; user: string; name: string; reason: string }
  | { type: 'done'; conversations: number; skipped: number; messages: number }

/** Scoped RPC signatures of the local collector. */
export interface Collector {
  status(): Promise<CollectorStatus>
  listLocal(accountId: string, source: CollectorSource | undefined, signal: AbortSignal): AsyncIterable<CollectorEvent>
  acquireKeys(signal: AbortSignal): AsyncIterable<CollectorEvent>
  collectLocal(request: CollectRequest, signal: AbortSignal): AsyncIterable<CollectorEvent>
  exportLocal(request: ExportRequest, signal: AbortSignal): AsyncIterable<CollectorEvent>
  exportRoot(): Promise<ExportRoot>
  deleteThreads(accountId: string, source: Source | undefined, conversations: readonly string[]): Promise<DeleteResult>
}
