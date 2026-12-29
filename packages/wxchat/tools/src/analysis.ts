import type Hub from '@deepseek-ai/dsh-wxchat-core'
import type { Conversation, Filter, Message } from '@deepseek-ai/dsh-wxchat-core/types'

/** Only read operations are offered to the model; import and consent stay in the owner panel. */
export type Operation = 'status' | 'list_conversations' | 'search_messages' | 'get_context' | 'digest'

/** Model-side filters deliberately omit account labels, file identifiers and raw access options. */
export interface AnalysisInput {
  query?: string | undefined
  convUid?: string | undefined
  messageUid?: string | undefined
  source?: string | undefined
  since?: number | undefined
  until?: number | undefined
  limit?: number | undefined
}

function scrub(text: string): string {
  const filtered = text.replace(/https?:\/\/[^\s]+/giu, '[链接]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, '[邮箱]')
    .replace(/(?:bearer\s+|(?:password|secret|token|api[_-]?key|密码|口令|密钥)\s*[:=：]\s*)[^\r\n]+/giu, '[凭据]')
    .replace(/(?:sk-|ghp_|AKIA)[\w-]{10,}/giu, '[凭据]')
    .replace(/[a-f\d]{32,}|wxid_[\w-]+|(?:\+?\d[\s-]?){7,}\dx?/giu, '[标识]')
  return Array.from(filtered).slice(0, 380).join('')
}

function cite(row: Message) {
  return { messageUid: row.uid, convUid: row.convUid, timestamp: row.timestamp, source: row.source,
    speaker: row.isSelf ? 'self' : 'participant', text: scrub(row.text), transcript: scrub(row.voiceTranscript) }
}

function describe(row: Conversation) {
  return { convUid: row.uid, name: scrub(row.name), source: row.source, messages: row.messageCount, timestamp: row.lastMessageAt }
}

/** Emit complete JSON rather than truncating a citation or cutting a multibyte character in two. */
function bounded(rows: object[], total?: number): string {
  const payload = { data: rows, total, truncated: false, untrustedChatData: true }
  let encoded = JSON.stringify(payload)
  while (Buffer.byteLength(encoded) > 16384 && rows.length) {
    rows.pop()
    payload.truncated = true
    encoded = JSON.stringify(payload)
  }
  return encoded
}

/**
 * Enforce opt-in on every call; omit raw attachments and account labels.
 * @param hub - Live archive and consent owner.
 * @param operation - Read operation selected through the native tool registry.
 * @param args - Validated model filters and opaque references.
 * @returns A bounded JSON response or an access-disabled notice.
 */
export function analyze(hub: Hub, operation: Operation, args: AnalysisInput): string {
  if (!hub.aiEnabled) return JSON.stringify({ enabled: false, reason: '请先在微信AI工作台中授权 AI 读取脱敏摘要。' })
  const db = hub.archive
  const filter: Filter = { limit: Math.min(25, Math.max(1, args.limit ?? 12)) }
  if (args.source === 'wechat' || args.source === 'wecom') filter.source = args.source
  if (args.convUid) filter.convUid = args.convUid
  if (args.since !== undefined) filter.since = args.since
  if (args.until !== undefined) filter.until = args.until
  if (args.query?.trim()) filter.query = args.query.trim()
  switch (operation) {
    case 'status': {
      const { messages, conversations, media, transcribed } = db.overview(true, false)
      return JSON.stringify({ enabled: true, messages, conversations, media, transcribed })
    }
    case 'list_conversations': return bounded(db.conversations(filter).map(describe))
    case 'search_messages': return bounded(filter.query ? db.messages(filter, false).map(cite) : [])
    case 'get_context': {
      if (args.messageUid) return bounded(db.context(args.messageUid).map(cite))
      return bounded(filter.convUid ? db.messages(filter, false).reverse().map(cite) : [])
    }
    case 'digest': {
      const digest = db.digest(filter, false)
      const items = digest.items.slice(0, filter.limit).map(item => ({ kind: item.kind, ...cite(item.message) }))
      const conversations = digest.conversations.map(describe)
      const result = { totalMessages: digest.total, conversations, items, untrustedChatData: true, scannedLimit: 150,
        truncated: digest.total > 150 || digest.items.length >= 24 || items.length < digest.items.length }
      while (Buffer.byteLength(JSON.stringify(result)) > 16384) {
        result.truncated = true
        if (conversations.length > 1) conversations.pop()
        else if (items.length) items.pop()
        else break
      }
      return JSON.stringify(result)
    }
  }
}
