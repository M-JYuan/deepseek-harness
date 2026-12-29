/** Parse selected plain exports. External field names never reach SQL. */
import { createHash } from 'node:crypto'
import type { Account, ImportBatch, Message } from './types.ts'

type Row = Record<string, unknown>

function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function field(row: Row, ...keys: string[]): unknown {
  for (const key of keys) if (Object.hasOwn(row, key) && row[key] != null) return row[key]
  return undefined
}

function label(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (typeof value !== 'string' || value.length > 256 || /[\x00-\x1f]/u.test(value)) return ''
  return value.trim()
}

function seconds(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') return 0
  let n = Number(value)
  if (typeof value === 'string' && !Number.isFinite(n)) n = Date.parse(value) / 1000
  if (n >= 1e12) n /= 1000
  if (!Number.isFinite(n) || n < 1 || n > 253402300799) return 0
  return Math.trunc(n)
}

function reference(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
}

/**
 * Limit each transaction independently of browser batching.
 * @param input - Source label, account and raw JSONL.
 * @returns The validated account scope and non-blank lines.
 */
export function readBatch(input: ImportBatch): { account: Account; rows: string[] } {
  const accountId = label(input.accountId)
  if (!accountId || accountId.length > 100 || !['wechat', 'wecom'].includes(input.source)) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Invalid account')
  if (Buffer.byteLength(input.jsonl) > 512 * 1024) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Batch exceeds 512 KiB')
  const rows = input.jsonl.replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(line => line.trim())
  if (rows.length > 500) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Batch exceeds 500 messages')
  return { account: { source: input.source, accountId }, rows }
}

/**
 * Distinguish rejected rows from empty but valid media messages.
 * @param line - One complete JSON record.
 * @param account - Authoritative source and account scope for the batch.
 * @returns A normalized message with an explicit-name flag, or undefined on rejection.
 */
export function parseMessage(line: string, account: Account): (Message & { named: boolean }) | undefined {
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  if (!record(row)) return undefined
  const source = field(row, 'source', 'platform')
  const owner = field(row, 'accountId', 'account_id')
  if (source !== undefined && source !== account.source) return undefined
  if (owner !== undefined && label(owner) !== account.accountId) return undefined
  const personal = account.source === 'wechat'
  const convId = label(field(row, 'convId', 'conv_id', 'conversation_id', personal ? 'talker' : 'roomid'))
  const msgId = label(field(row, 'msgId', 'msg_id', 'message_id', 'id', personal ? 'local_id' : 'msgid'))
  const timestamp = seconds(field(row, 'timestamp', 'create_time', 'time', 'ts', 'msgtime'))
  const text = field(row, 'text', 'content', 'message_content')
  const transcript = field(row, 'voiceTranscript', 'voice_transcript', 'transcript') ?? ''
  const kind = label(field(row, 'type', 'msg_type', 'msgtype')) || 'text'
  if (!convId || !msgId || !timestamp || typeof transcript !== 'string') return undefined
  if (text !== undefined && typeof text !== 'string') return undefined
  if (!text && !transcript && kind === 'text') return undefined
  if ((text?.length ?? 0) + transcript.length > 65536 || kind.length > 32) return undefined
  const convUid = reference(account.source, account.accountId, convId)
  const self = field(row, 'isSelf', 'is_self', 'is_send')
  const senderName = label(field(row, 'senderName', 'sender_name', 'sender', 'from', 'sender_id'))
  const convName = label(field(row, 'convName', 'conv_name', 'conversation_name', 'chat_name'))
  return {
    ...account, uid: reference(convUid, msgId), convUid, convName: convName || convId, named: Boolean(convName),
    senderName: senderName || '—', isSelf: self === true || self === 1 || self === '1', timestamp,
    type: kind, text: text ?? '', voiceTranscript: transcript, media: [],
  }
}
