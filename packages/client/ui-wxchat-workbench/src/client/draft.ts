/**
 * Pure helpers for reference-only DSH analysis drafts, safe search highlighting,
 * date formatting, and fresh-home deep-link detection.
 */
import type { DigestPreset, EvidencePin, Filter } from './types.ts'

/** Scoped model tool names exposed by the Host wxchat bundle. */
export const WXCHAT_TOOL_NAMES = [
  'wxchat_status',
  'wxchat_list_conversations',
  'wxchat_search_messages',
  'wxchat_get_context',
  'wxchat_digest',
] as const

/** One text segment for safe JSX search-term highlighting (no HTML injection). */
export interface HighlightSegment {
  readonly text: string
  readonly match: boolean
}

/**
 * Split text into alternating plain and case-insensitively matched segments.
 * @param text - Source text to highlight.
 * @param query - User search keyword.
 * @returns Alternating plain and matched text segments.
 */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const needle = query.trim()
  if (needle.length === 0 || text.length === 0) return [{ text, match: false }]
  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const segments: HighlightSegment[] = []
  let cursor = 0
  while (cursor < text.length) {
    const index = lowerText.indexOf(lowerNeedle, cursor)
    if (index === -1) {
      segments.push({ text: text.slice(cursor), match: false })
      break
    }
    if (index > cursor) {
      segments.push({ text: text.slice(cursor, index), match: false })
    }
    segments.push({ text: text.slice(index, index + needle.length), match: true })
    cursor = index + needle.length
  }
  return segments
}

/**
 * Build a reference-only draft prompt containing opaque UIDs, validated numeric dates, enum source, and tool names only.
 * @param params - Filter bounds, optional target UIDs, and pinned opaque evidence anchors.
 * @returns Editable Chinese prompt containing no account IDs, names, query strings, or chat bodies.
 */
export function buildReferenceDraft(params: {
  readonly filter: Filter
  readonly selectedConvUid?: string | null
  readonly selectedMessageUid?: string | null
  readonly evidence: readonly EvidencePin[]
}): string {
  const lines: string[] = [
    '请使用以下受控工具对已授权的聊天索引进行分析（仅含不透明引用标识、数字时间戳与来源枚举；不含账号标识、会话/发送人名称、检索词或聊天正文）：',
    `- 可用工具：${WXCHAT_TOOL_NAMES.join('、')}`,
  ]
  if (params.filter.source === 'wechat' || params.filter.source === 'wecom') {
    lines.push(`- 来源枚举：${params.filter.source}`)
  }
  const since = typeof params.filter.since === 'number' && Number.isInteger(params.filter.since) && params.filter.since > 0
    ? params.filter.since
    : undefined
  const until = typeof params.filter.until === 'number' && Number.isInteger(params.filter.until) && params.filter.until > 0
    ? params.filter.until
    : undefined
  if (since !== undefined && until !== undefined) {
    lines.push(`- 时间范围（Unix 秒）：${since} ~ ${until}`)
  } else if (since !== undefined) {
    lines.push(`- 起始时间（Unix 秒）：>= ${since}`)
  } else if (until !== undefined) {
    lines.push(`- 截止时间（Unix 秒）：<= ${until}`)
  }
  const convUid = params.selectedConvUid ?? params.filter.convUid
  if (convUid != null && convUid !== '') {
    lines.push(`- 目标会话 convUid：${convUid}`)
  }
  if (params.selectedMessageUid != null && params.selectedMessageUid !== '') {
    lines.push(`- 目标消息 messageUid：${params.selectedMessageUid}`)
  }
  if (params.evidence.length > 0) {
    lines.push('- 固定引用锚点：')
    for (const pin of params.evidence) {
      const ts = Number.isInteger(pin.timestamp) && pin.timestamp > 0 ? pin.timestamp : 0
      const kindTag = pin.kind === undefined ? '' : ` [${pin.kind}]`
      lines.push(`  - messageUid=${pin.uid} (convUid=${pin.convUid}, source=${pin.source}, ts=${ts})${kindTag}`)
    }
  }
  lines.push('请先调用 wxchat_status 确认授权状态，再通过 wxchat_get_context / wxchat_digest / wxchat_search_messages 读取已授权且脱敏后的结果并汇总要点与引用编号。请不要臆测未返回的内容。')
  return lines.join('\n')
}

/**
 * Format Unix seconds as a concise local date/time label.
 * @param seconds - Unix timestamp in seconds.
 * @returns Formatted date/time string or em-dash when invalid.
 */
export function formatUnixSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  const date = new Date(seconds * 1000)
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

/**
 * Format Unix milliseconds (e.g. `lastSyncAt`) for account stats.
 * @param ms - Unix timestamp in milliseconds.
 * @returns Formatted date/time string or em-dash when invalid.
 */
export function formatMillis(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

/**
 * Convert a date-input value (`YYYY-MM-DD`) into local start/end Unix seconds.
 * @param value - Date string in `YYYY-MM-DD` format.
 * @param endOfDay - When true, returns 23:59:59 local time; otherwise 00:00:00.
 * @returns Unix timestamp in seconds, or undefined when the input is invalid.
 */
export function dateInputToUnix(value: string, endOfDay: boolean): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return undefined
  const [y, m, d] = value.split('-').map(Number)
  if (y === undefined || m === undefined || d === undefined) return undefined
  const date = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59)
    : new Date(y, m - 1, d, 0, 0, 0)
  const seconds = Math.floor(date.getTime() / 1000)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

/**
 * Resolve Unix-second bounds for the digest preset buttons.
 * @param preset - Digest time-window preset.
 * @param nowSeconds - Reference Unix time in seconds (defaults to current clock).
 * @returns Object containing optional `since` and `until` bounds in Unix seconds.
 */
export function digestWindow(preset: DigestPreset, nowSeconds = Math.floor(Date.now() / 1000)): { since?: number; until?: number } {
  if (preset === '24h') return { since: Math.max(1, nowSeconds - 86400), until: nowSeconds }
  if (preset === '7d') return { since: Math.max(1, nowSeconds - 7 * 86400), until: nowSeconds }
  if (preset === 'today') {
    const now = new Date(nowSeconds * 1000)
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0)
    return { since: Math.floor(start.getTime() / 1000), until: nowSeconds }
  }
  return {}
}

/**
 * Detect whether the current browser URL appears to deep-link into a Session.
 * @param href - Optional URL override; defaults to `window.location.href`.
 * @returns True when the URL targets a specific Session.
 */
export function isDeepLinkedSessionUrl(href?: string): boolean {
  const target = href ?? (typeof window === 'undefined' ? '' : window.location.href)
  if (target === '') return false
  try {
    const url = new URL(target)
    const keys = ['session', 'sessionId', 'session_id', 'sid']
    if (keys.some(key => (url.searchParams.get(key) ?? '').trim().length > 0)) return true
    if (/session/iu.test(url.hash)) return true
    if (/\/sessions?\//iu.test(url.pathname)) return true
    return false
  } catch {
    return false
  }
}

/** Default fallback IANA time zone when the browser reports none. */
export const DEFAULT_FALLBACK_TIME_ZONE = 'Asia/Shanghai'

/**
 * Validate schedule digest input (hour 0-23, non-empty IANA time zone).
 * @param hour - Hour of day integer (0–23).
 * @param timeZone - IANA time zone identifier.
 * @returns Validated tuple or `{ ok: false }`.
 */
export function validateScheduleInput(hour: number, timeZone: string): { ok: true; hour: number; timeZone: string } | { ok: false } {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { ok: false }
  const zone = timeZone.trim()
  if (zone.length === 0) return { ok: false }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    return { ok: false }
  }
  return { ok: true, hour, timeZone: zone }
}
