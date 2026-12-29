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
  media(id: number): Promise<Uint8Array>
  transcribe(id: number): Promise<string>
  scheduleDigest(hour: number, timeZone: string): Promise<string>
}
