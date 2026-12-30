import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite'
import { readBatch, parseMessage } from './import.ts'
import { openArchive } from './schema.ts'
import type {
  AccountStats, ActionItem, Attachment, Conversation, ConversationAnalysis, DayStat, Digest, Filter, ImportBatch,
  ImportResult, Message, Overview, ParticipantStat, Source, TypeStat, Upload,
} from './types.ts'

type Row = Record<string, SQLOutputValue>
const projection = `m.uid, m.convUid, m.timestamp, m.isSelf, m.senderName, m.type, m.text,
  trim(m.voiceTranscript || char(10) || m.localTranscript, char(10)) AS voiceTranscript,
  c.source,c.accountId,c.name AS convName`
const joined = 'FROM messages m JOIN conversations c ON c.uid=m.convUid'

function page(filter: Filter): [number, number] {
  const { limit = 50, offset = 0 } = filter
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset) || limit < 1 || offset < 0) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Invalid page')
  return [Math.min(limit, 150), offset]
}

function where(filter: Filter, threads = false, includeSender = true): [string, SQLInputValue[]] {
  const parts: string[] = []
  const params: SQLInputValue[] = []
  for (const [key, expression] of [['source', 'c.source='], ['accountId', 'c.accountId='], ['convUid', 'm.convUid='],
    ['since', 'm.timestamp>='], ['until', 'm.timestamp<=']] as const) {
    const value = filter[key]
    if (value === undefined) continue
    parts.push(`${expression}?`)
    params.push(value)
  }
  const sender = filter.sender?.trim()
  if (sender) {
    parts.push('instr(lower(m.senderName),lower(?))>0')
    params.push(sender)
  }
  const term = filter.query?.trim()
  if (term) {
    if (term.length > 256 || term.includes('\0')) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Invalid search')
    if (threads) {
      parts.push('instr(lower(c.name),lower(?))>0')
      params.push(term)
    } else if (Array.from(term).length >= 3) {
      parts.push('m.id IN (SELECT rowid FROM search WHERE search MATCH ?)')
      const columns = includeSender ? '' : '{text voiceTranscript localTranscript} : '
      params.push(`${columns}"${term.replaceAll('"', '""')}"`)
    } else {
      const columns = ['text', 'voiceTranscript', 'localTranscript']
      if (includeSender) columns.push('senderName')
      parts.push('(' + columns.map((column) => {
        params.push(term)
        return `instr(lower(m.${column}),lower(?))>0`
      }).join(' OR ') + ')')
    }
  }
  return [parts.length ? `WHERE ${parts.join(' AND ')}` : '', params]
}

function attachment(row: Row): Attachment {
  return { id: Number(row.id), name: String(row.name), mime: String(row.mime) }
}

/** SQLite index exclusively for records supplied through an import action. */
export class Archive {
  private readonly db: DatabaseSync

  constructor(root: string) {
    this.db = openArchive(root)
  }

  /** Release the connection at plugin disposal. */
  close(): void { this.db.close() }

  /**
   * Skip invalid lines individually, but never partially commit a failed database transaction.
   * @param input - Account and complete lines selected by the user.
   * @returns Committed inserts, revisions, repeats and rejected lines.
   */
  ingest(input: ImportBatch): ImportResult {
    const { account, rows } = readBatch(input)
    const result = { added: 0, updated: 0, unchanged: 0, rejected: 0 }
    const parsed = rows.map(line => parseMessage(line, account)).filter(row => row !== undefined)
    result.rejected = rows.length - parsed.length
    if (!parsed.length) return result
    const thread = this.db.prepare(`INSERT INTO conversations VALUES(?,?,?,?)
      ON CONFLICT(uid) DO UPDATE SET name=excluded.name WHERE ? AND name<>excluded.name`)
    const add = this.db.prepare(`INSERT INTO messages(uid,convUid,timestamp,senderName,isSelf,type,text,voiceTranscript)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(uid) DO NOTHING`)
    const update = this.db.prepare(`UPDATE messages SET timestamp=?,senderName=?,isSelf=?,type=?,text=?,voiceTranscript=?
      WHERE uid=? AND (timestamp,senderName,isSelf,type,text,voiceTranscript) IS NOT (?,?,?,?,?,?)`)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('INSERT INTO accounts VALUES(?,?,?) ON CONFLICT(source,accountId) DO UPDATE SET lastSyncAt=excluded.lastSyncAt')
        .run(account.source, account.accountId, Date.now())
      for (const row of parsed) {
        thread.run(row.convUid, row.source, row.accountId, row.convName, Number(row.named))
        const data = [row.timestamp, row.senderName, Number(row.isSelf), row.type, row.text, row.voiceTranscript]
        if (add.run(row.uid, row.convUid, ...data).changes) result.added++
        else if (update.run(...data, row.uid, ...data).changes) result.updated++
        else result.unchanged++
      }
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Summarize indexed content for the owner panel.
   * @param aiEnabled - Current model access decision.
   * @param speechReady - Whether the local transcriber is prepared.
   * @returns Totals and per-account counts, without native identifiers or paths.
   */
  overview(aiEnabled: boolean, speechReady: boolean): Overview {
    const accounts: AccountStats[] = this.db.prepare(`SELECT a.*, COUNT(DISTINCT c.uid) AS conversations, COUNT(m.id) AS messages
      FROM accounts a JOIN conversations c USING (source,accountId) JOIN messages m ON m.convUid=c.uid
      GROUP BY a.source,a.accountId ORDER BY a.lastSyncAt DESC`).all().map(row => ({
      source: row.source as Source, accountId: String(row.accountId), lastSyncAt: Number(row.lastSyncAt),
      messages: Number(row.messages), conversations: Number(row.conversations),
    }))
    return {
      accounts, messages: accounts.reduce((sum, row) => sum + row.messages, 0),
      conversations: accounts.reduce((sum, row) => sum + row.conversations, 0),
      media: Number(this.db.prepare('SELECT COUNT(*) AS n FROM assets').get()?.n),
      transcribed: Number(this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE voiceTranscript<>\'\' OR localTranscript<>\'\'').get()?.n),
      aiEnabled, speechReady,
    }
  }

  /**
   * Preview and counts reflect the same account and time bounds.
   * @param filter - Thread metadata and paging constraints.
   * @returns Threads in descending order of latest activity.
   */
  conversations(filter: Filter): Conversation[] {
    return this.grouped(filter, where(filter, true))
  }

  private grouped(filter: Filter, [clause, args]: [string, SQLInputValue[]]): Conversation[] {
    const rows = this.db.prepare(`WITH grouped AS (
      SELECT c.uid,c.name,c.source,c.accountId,count(*) AS messageCount,
        max(printf('%016d:%016d',m.timestamp,m.id)) AS lastKey
      ${joined} ${clause} GROUP BY c.uid ORDER BY lastKey DESC,c.uid LIMIT ? OFFSET ?)
      SELECT g.*,p.timestamp AS lastMessageAt,
        substr(coalesce(nullif(p.text,''),nullif(p.localTranscript,''),nullif(p.voiceTranscript,''),p.type),1,100) AS lastPreview
      FROM grouped g JOIN messages p ON p.id=CAST(substr(g.lastKey,18) AS INTEGER)
      ORDER BY g.lastKey DESC,g.uid`).all(...args, ...page(filter))
    return rows.map(row => ({ uid: String(row.uid), name: String(row.name), accountId: String(row.accountId),
      source: row.source as Source, messageCount: Number(row.messageCount),
      lastMessageAt: Number(row.lastMessageAt), lastPreview: String(row.lastPreview) }))
  }

  private mapMessages(rows: Row[]): Message[] {
    const media = this.db.prepare('SELECT id,name,mime FROM media JOIN assets USING(digest) WHERE messageUid=? ORDER BY id')
    return rows.map(row => ({
      uid: String(row.uid), convUid: String(row.convUid), convName: String(row.convName), timestamp: Number(row.timestamp),
      source: row.source as Source, accountId: String(row.accountId), senderName: String(row.senderName), isSelf: row.isSelf === 1,
      text: String(row.text), type: String(row.type), voiceTranscript: String(row.voiceTranscript),
      media: media.all(String(row.uid)).map(attachment),
    }))
  }

  /**
   * Browse or search newest-first; use both timestamp and row id for stable paging.
   * @param filter - Message constraints and literal search input.
   * @param includeSender - Permit the owner's local search to match sender names; false for model queries.
   * @returns Messages with attachment metadata, not binary assets.
   */
  messages(filter: Filter, includeSender: boolean = true): Message[] {
    const [clause, args] = where(filter, false, includeSender)
    return this.mapMessages(this.db.prepare(`SELECT ${projection} ${joined} ${clause}
      ORDER BY m.timestamp DESC,m.id DESC LIMIT ? OFFSET ?`).all(...args, ...page(filter)))
  }

  /**
   * Fetch a bounded chronological citation window from exactly one conversation.
   * @param uid - Opaque message reference.
   * @returns The target and up to twelve messages on either side.
   */
  context(uid: string): Message[] {
    const anchor = this.db.prepare('SELECT id,convUid,timestamp FROM messages WHERE uid=?').get(uid)
    if (!anchor) return []
    const args = [String(anchor.convUid), Number(anchor.timestamp), Number(anchor.id)]
    const select = `SELECT ${projection} ${joined} WHERE m.convUid=? AND (m.timestamp,m.id)`
    const before = this.db.prepare(`${select} <= (?,?) ORDER BY m.timestamp DESC,m.id DESC LIMIT 13`).all(...args)
    const after = this.db.prepare(`${select} > (?,?) ORDER BY m.timestamp,m.id LIMIT 12`).all(...args)
    return this.mapMessages([...before.reverse(), ...after])
  }

  /**
   * Treat recent questions and requests as evidence, not commitments.
   * @param filter - Scope; default interval is the preceding 24 hours.
   * @param includeSender - Include author names in owner searches only.
   * @returns Matching activity and up to 24 recent candidates.
   */
  digest(filter: Filter, includeSender: boolean = true): Digest {
    const until = filter.until ?? Math.floor(Date.now() / 1000)
    const scope = { ...filter, since: filter.since ?? until - 86400, until, offset: 0 }
    const [clause, args] = where(scope, false, includeSender)
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS n ${joined} ${clause}`).get(...args)?.n)
    const items: ActionItem[] = []
    const responded = new Set<string>()
    for (const message of this.messages({ ...scope, limit: 150 }, includeSender)) {
      if (message.isSelf) responded.add(message.convUid)
      const text = `${message.text} ${message.voiceTranscript}`
      let kind: ActionItem['kind'] | undefined
      if (/待办|需要|麻烦|请.{0,20}(确认|处理|审核|安排)|截止|todo\b/iu.test(text)) kind = 'todo'
      else if (!message.isSelf && /[?？]/u.test(text)) kind = responded.has(message.convUid) ? 'question' : 'unreplied'
      else if (!message.isSelf && /[@＠]\S+/u.test(text)) kind = 'mention'
      if (kind) items.push({ kind, message })
      if (items.length >= 24) break
    }
    return { total, conversations: this.grouped({ ...scope, limit: 12 }, [clause, args]), items }
  }

  /**
   * Aggregate one thread without calling a model; the caller names the thread by `convUid`.
   * @param filter - Thread reference plus optional time bounds; other filters are ignored.
   * @returns Counts by sender, type, day and hour, the last 24 hours of candidate items, or nothing for an unknown thread.
   */
  analysis(filter: Filter): ConversationAnalysis | undefined {
    if (!filter.convUid) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Invalid thread')
    const scope = { convUid: filter.convUid, offset: 0 }
    const conversation = this.conversations({ ...scope, limit: 1 })[0]
    if (!conversation) return undefined
    const rows = this.db.prepare(`SELECT m.timestamp, m.isSelf, m.senderName, m.type ${joined} WHERE m.convUid=?
      ORDER BY m.timestamp, m.id`).all(filter.convUid)
    const senders = new Map<string, ParticipantStat>()
    const types = new Map<string, number>()
    const days = new Map<string, number>()
    const hours = new Array<number>(24).fill(0)
    let first = 0
    let last = 0
    const dayFormat = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' })
    for (const row of rows) {
      const timestamp = Number(row.timestamp)
      first ||= timestamp
      last = timestamp
      const senderName = String(row.senderName)
      const sender = senders.get(senderName)
      if (sender) sender.messages++
      else senders.set(senderName, { senderName, isSelf: row.isSelf === 1, messages: 1 })
      const type = String(row.type)
      types.set(type, (types.get(type) ?? 0) + 1)
      const date = new Date(timestamp * 1000)
      const day = dayFormat.format(date)
      days.set(day, (days.get(day) ?? 0) + 1)
      const hour = date.getHours()
      hours[hour] = (hours[hour] ?? 0) + 1
    }
    const byCount = (a: { count: number }, b: { count: number }) => b.count - a.count
    const typeStats: TypeStat[] = [...types].map(([type, count]) => ({ type, count })).sort(byCount)
    const dayStats: DayStat[] = [...days].map(([day, count]) => ({ day, count })).sort((a, b) => a.day.localeCompare(b.day))
    return {
      conversation, messages: rows.length, firstAt: first, lastAt: last,
      participants: [...senders.values()].sort((a, b) => b.messages - a.messages).slice(0, 50),
      types: typeStats, days: dayStats, hours,
      items: this.digest({ ...scope, since: last - 7 * 86400, until: last }).items,
    }
  }

  /**
   * Attach a file to the archived message named by its account scope, thread id and message id.
   * @param scope - Source, account, thread and message identifiers as imported.
   * @param name - Display name of the attachment.
   * @param bytes - Attachment bytes.
   * @param mime - Detected media type.
   * @returns The attachment, or `undefined` when no archived message matches.
   */
  attachByMessage(
    scope: { source: Source; accountId: string; convId: string; msgId: string }, name: string, bytes: Uint8Array, mime: string,
  ): Attachment | undefined {
    const convUid = createHash('sha256').update(JSON.stringify([scope.source, scope.accountId, scope.convId])).digest('base64url')
    const messageUid = createHash('sha256').update(JSON.stringify([convUid, scope.msgId])).digest('base64url')
    if (!this.db.prepare('SELECT 1 FROM messages WHERE uid=?').get(messageUid)) return undefined
    return this.attach({ messageUid, name, bytes }, mime)
  }

  /**
   * Remove archived threads and their messages; attachments other threads still reference stay.
   * @param filter - Account scope; `convUid` values name the threads to remove.
   * @returns How many threads were removed.
   */
  deleteThreads(filter: Filter & { convUids: readonly string[] }): { removed: number } {
    if (!filter.source || !filter.accountId) {
      throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Invalid scope')
    }
    let removed = 0
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const convUid of filter.convUids) {
        const owned = this.db.prepare('SELECT 1 FROM conversations WHERE uid=? AND source=? AND accountId=?').get(convUid, filter.source, filter.accountId)
        if (!owned) continue
        this.db.prepare('DELETE FROM media WHERE messageUid IN (SELECT uid FROM messages WHERE convUid=?)').run(convUid)
        this.db.prepare('DELETE FROM messages WHERE convUid=?').run(convUid)
        this.db.prepare('DELETE FROM conversations WHERE uid=?').run(convUid)
        removed++
      }
      this.db.exec('DELETE FROM assets WHERE digest NOT IN (SELECT digest FROM media)')
      this.db.exec('COMMIT')
      return { removed }
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Deduplicate selected files by content.
   * @param input - Message reference, display name and contents, never a path to read.
   * @param mime - Validated media type.
   * @returns Link metadata, reusing any existing association.
   */
  attach(input: Omit<Upload, 'base64'> & { bytes: Uint8Array }, mime: string): Attachment {
    const digest = createHash('sha256').update(input.bytes).digest('hex')
    const name = input.name.split(/[\\/]/u).at(-1)?.slice(0, 180) || 'attachment'
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (!this.db.prepare('SELECT 1 FROM messages WHERE uid=?').get(input.messageUid)) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Unknown message')
      this.db.prepare('INSERT OR IGNORE INTO assets VALUES(?,?,?)').run(digest, mime, input.bytes)
      this.db.prepare('INSERT OR IGNORE INTO media(messageUid,digest,name) VALUES(?,?,?)').run(input.messageUid, digest, name)
      const row = this.db.prepare('SELECT id,name,mime FROM media JOIN assets USING(digest) WHERE messageUid=? AND digest=?').get(input.messageUid, digest)
      if (!row) throw /* plain-error: storage failure surfaces as gateway/internal */ new Error('Failed to attach file')
      this.db.exec('COMMIT')
      return attachment(row)
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Read one attachment from this private database only.
   * @param id - Stored link identifier.
   * @returns Parent message reference, bytes and media type.
   */
  media(id: number): { messageUid: string; bytes: Uint8Array; mime: string } {
    const row = this.db.prepare('SELECT messageUid,bytes,mime FROM media JOIN assets USING(digest) WHERE id=?').get(id)
    if (!(row?.bytes instanceof Uint8Array)) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Unknown attachment')
    return { messageUid: String(row.messageUid), bytes: row.bytes, mime: String(row.mime) }
  }

  /**
   * Update the search index and transcript together via the database trigger.
   * @param id - Recording link to update without losing other recordings.
   * @param text - Recognized voice content.
   */
  setTranscript(id: number, text: string): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare('UPDATE media SET transcript=? WHERE id=? RETURNING messageUid').get(text, id)
      if (!row) throw /* plain-error: bad-request signal, mapped to gateway/bad-request by the controller */ new RangeError('Unknown recording')
      this.db.prepare(`UPDATE messages SET localTranscript=(SELECT group_concat(transcript,char(10) ORDER BY id)
        FROM media WHERE messageUid=messages.uid AND transcript<>'') WHERE uid=?`).run(String(row.messageUid))
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }
}
