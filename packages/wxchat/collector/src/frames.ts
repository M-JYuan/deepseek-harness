/**
 * Decoders for the Python runtime's JSON lines. Process stdout is an untrusted boundary, so every
 * field is checked here and missing or malformed values fall back to empty defaults; unknown frame
 * types are dropped rather than forwarded.
 */
import type { CollectorEvent, CollectorStatus, LocalConversation } from '@deepseek-ai/dsh-wxchat-core/types'

/** A conversation the runtime exported; `file` names the shard the Host ingests next. */
export interface ConversationShardEvent {
  readonly type: 'conversation'
  readonly user: string
  readonly name: string
  readonly rows: number
  readonly sourceRows: number
  readonly file: string
  readonly media?: string | undefined
}

/** Runtime progress frames; every conversation frame names the shard it wrote. */
export type RuntimeEvent = Exclude<CollectorEvent, { type: 'conversation' }> | ConversationShardEvent

/** Phase names the Host understands; anything else maps to `export`. */
const PHASES = ['launch', 'scan', 'export', 'ingest'] as const
const KINDS = ['group', 'chat'] as const

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function oneOf<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.find(option => option === value) ?? fallback
}

/**
 * Decode the WeCom section of the status frame.
 * @param value - Raw `wecom` field.
 * @returns Install flag, accounts with key state, and the mirror path.
 */
function parseWecom(value: unknown): CollectorStatus['wecom'] {
  const wecom = record(value)
  return {
    installed: wecom.installed === true,
    running: number(wecom.running),
    accounts: list(wecom.accounts).map((item) => {
      const acc = record(item)
      return { account: string(acc.account), dataDir: string(acc.dataDir), hasKey: acc.hasKey === true, masterOk: acc.masterOk === true,
        error: string(acc.error) }
    }).filter(acc => acc.account !== ''),
    mirror: string(wecom.mirror),
  }
}

/**
 * Decode the `status` frame.
 * @param frame - Parsed stdout line.
 * @returns Environment facts with defaults for absent fields.
 */
export function parseStatus(frame: Record<string, unknown>): CollectorStatus {
  const wechat = record(frame.wechat)
  const keys = record(frame.keys)
  const wxkit = record(frame.wxkit)
  return {
    python: string(frame.python), platform: string(frame.platform),
    wechat: { installed: wechat.installed === true, running: number(wechat.running) },
    accounts: list(frame.accounts).map(item => ({ wxid: string(record(item).wxid), dataDir: string(record(item).dataDir) })),
    wecom: parseWecom(frame.wecom),
    keys: { databases: number(keys.databases), keyed: number(keys.keyed), messageDatabases: number(keys.messageDatabases),
      messageKeyed: number(keys.messageKeyed), missing: list(keys.missing).map(string) },
    wxkit: string(wxkit.path) === '' ? null : { path: string(wxkit.path), version: string(wxkit.version) },
    home: string(frame.home), mirror: string(frame.mirror),
  }
}

/**
 * Decode the `conversations` frame.
 * @param frame - Parsed stdout line.
 * @returns Threads with defaults for absent fields.
 */
export function parseConversations(frame: Record<string, unknown>): LocalConversation[] {
  return list(frame.conversations).map((item) => {
    const conv = record(item)
    return {
      user: string(conv.user), name: string(conv.name), rows: number(conv.rows), lastTime: number(conv.lastTime),
      kind: oneOf(conv.kind, KINDS, 'chat'), hidden: conv.hidden === true,
    }
  }).filter(conv => conv.user !== '')
}

/**
 * Decode one progress frame.
 * @param frame - Parsed stdout line.
 * @returns The typed frame, or `undefined` for frames the Host does not act on.
 */
export function parseEvent(frame: Record<string, unknown>): RuntimeEvent | undefined {
  switch (frame.type) {
    case 'phase':
      return { type: 'phase', phase: oneOf(frame.phase, PHASES, 'export'), ...(frame.total === undefined ? {} : { total: number(frame.total) }) }
    case 'conversation': {
      const file = string(frame.file)
      if (file === '') return undefined
      const media = string(frame.media)
      return { type: 'conversation', user: string(frame.user), name: string(frame.name), rows: number(frame.rows),
        sourceRows: number(frame.sourceRows), file, ...(media === '' ? {} : { media }) }
    }
    case 'progress': {
      const stage = frame.stage
      if (stage === 'wait') {
        return { type: 'listProgress', stage: 'wait', percent: 0, elapsed: number(frame.elapsed), detail: number(frame.activity) > 0 ? 'activity' : '', done: 0, total: 0 }
      }
      if (stage === 'dump' || stage === 'decrypt') {
        const detail = stage === 'dump' ? string(frame.comm) : string(frame.db)
        const total = stage === 'dump' ? number(frame.count) : number(frame.total)
        const done = stage === 'dump' ? number(frame.index) : number(frame.done)
        return { type: 'listProgress', stage, percent: number(frame.percent), elapsed: 0, detail, done, total }
      }
      return { type: 'progress', percent: number(frame.percent), found: number(frame.found), dbs: number(frame.dbs), elapsed: number(frame.elapsed) }
    }
    case 'conversations':
      return { type: 'conversations', conversations: parseConversations(frame) }
    case 'skipped':
      return { type: 'skipped', user: string(frame.user), name: string(frame.name), reason: string(frame.reason) }
    case 'done':
      return { type: 'done', conversations: number(frame.conversations), skipped: number(frame.skipped), messages: number(frame.messages) }
    default:
      return undefined
  }
}
