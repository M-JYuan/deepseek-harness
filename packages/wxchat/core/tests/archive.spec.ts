import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { Archive } from '../src/archive.ts'
import type { ImportBatch } from '../src/types.ts'

const record = { convId: 'team', convName: '项目组', msgId: '1', timestamp: 1750000000, senderName: '甲', text: '请确认合同编号 100%_' }
const batch: ImportBatch = { source: 'wechat', accountId: '甲', jsonl: JSON.stringify(record) }
function usingArchive(run: (archive: Archive) => void): void {
  const archive = new Archive(':memory:')
  try { run(archive) } finally { archive.close() }
}

describe('selected plain archives', () => {
  it('analyzes one thread into sender, type, day and hour counts without a model', () => { usingArchive((db) => {
    const base = new Date(2025, 0, 10, 10).getTime() / 1000
    db.ingest({ ...batch, jsonl: JSON.stringify({ ...record, timestamp: base }) })
    db.ingest({ ...batch, jsonl: [1, 2, 3].map(n => JSON.stringify({ convId: 'team', msgId: `m${n}`, timestamp: base + n * 3600,
      senderName: n === 3 ? '我' : '甲', isSelf: n === 3, type: n === 2 ? 'image' : 'text', text: n === 2 ? '[图片]' : '今天能交付吗？' })).join('\n') })
    const result = db.analysis({ convUid: db.conversations({})[0]!.uid })!
    expect(result).toMatchObject({ messages: 4, participants: [{ senderName: '甲', messages: 3 }, { senderName: '我', isSelf: true, messages: 1 }],
      types: [{ type: 'text', count: 3 }, { type: 'image', count: 1 }] })
    expect(result.days.reduce((sum, day) => sum + day.count, 0)).toBe(4)
    expect(result.days.map(day => day.day)).toEqual([...result.days.map(day => day.day)].sort())
    expect(result.hours.reduce((a, b) => a + b, 0)).toBe(4)
    expect(result.items.map(item => item.kind)).toContain('question')
    expect(db.analysis({ convUid: 'missing' })).toBeUndefined()
    expect(() => db.analysis({})).toThrow(RangeError)
  }) })

  it('imports idempotently, isolates accounts and updates the full-text index', () => { usingArchive((db) => {
    expect(db.ingest(batch)).toEqual({ added: 1, updated: 0, unchanged: 0, rejected: 0 })
    expect(db.ingest(batch).unchanged).toBe(1)
    db.ingest({ ...batch, source: 'wecom' })
    db.ingest({ ...batch, accountId: '乙' })
    for (const query of ['合同编号', '合同', '合', '%_', '100%_']) expect(db.messages({ query })).toHaveLength(3)
    for (const query of ['x" OR "y', '"""', "' OR 1=1"]) expect(db.messages({ query })).toHaveLength(0)
    expect(db.ingest({ ...batch, jsonl: JSON.stringify({ ...record, text: '下周再议' }) }).updated).toBe(1)
    expect(db.messages({ query: '合同编号' })).toHaveLength(2)
    expect(db.messages({ query: '下周再议' })).toHaveLength(1)
    expect(db.conversations({ query: '项目组', source: 'wechat' })).toHaveLength(2)
    expect(db.context(db.messages({ query: '下周' })[0]!.uid)).toHaveLength(1)
    expect(db.overview(false, false)).toMatchObject({ messages: 3, conversations: 3, aiEnabled: false })
  }) })

  it('handles alternate export fields, validates account labels and rejects bad rows without logging bodies', () => { usingArchive((db) => {
    const jsonl = ['{', '[]', JSON.stringify({ ...record, account_id: 'wrong' }), JSON.stringify({ ...record, msgId: 1e23 }),
      JSON.stringify({ roomid: 'room', msgid: 'abc', from: '甲', msgtime: 1750000000000, content: '确认' })].join('\n')
    expect(db.ingest({ ...batch, source: 'wecom', jsonl })).toMatchObject({ added: 1, rejected: 4 })
    expect(db.messages({})[0]).toMatchObject({ timestamp: record.timestamp, senderName: '甲' })
    expect(() => db.ingest({ ...batch, jsonl: '中'.repeat(175000) })).toThrow()
    expect(() => db.ingest({ ...batch, jsonl: 'bad\n'.repeat(501) })).toThrow()
    expect(() => db.ingest({ ...batch, accountId: ' ' })).toThrow()
    expect(() => db.messages({ offset: -1 })).toThrow()
    expect(db.messages({})).toHaveLength(1)
  }) })

  it('preserves chronological context with equal timestamps, transcript search and bounded candidate evidence', () => { usingArchive((db) => {
    const jsonl = Array.from({ length: 35 }, (_, i) => JSON.stringify({ ...record, msgId: i, text: `${i}？`, isSelf: i === 33 })).join('\n')
    db.ingest({ ...batch, jsonl })
    const messages = db.messages({ limit: 2, offset: 16 })
    expect(messages.map(m => m.text)).toEqual(['18？', '17？'])
    const uid = messages[1]!.uid
    expect(db.context(uid).map(row => row.text)).toEqual(Array.from({ length: 25 }, (_, i) => `${i + 5}？`))
    const period = { since: record.timestamp, until: record.timestamp }
    expect(db.digest(period)).toMatchObject({ total: 35 })
    expect(db.digest(period).items[0]?.kind).toBe('unreplied')
    expect(db.digest(period).items[1]?.kind).toBe('question')
    expect(db.digest({ since: record.timestamp + 1 }).total).toBe(0)
    const file = { name: 'a.wav', messageUid: uid, bytes: Uint8Array.of(1, 2, 3) }
    const media = db.attach(file, 'audio/wav')
    expect(db.attach(file, 'audio/wav').id).toBe(media.id)
    expect(db.media(media.id).bytes).toEqual(file.bytes)
    db.setTranscript(media.id, '音频摘要')
    db.ingest({ ...batch, jsonl })
    expect(db.messages({ query: '音频摘要' })[0]?.media).toEqual([media])
    expect(db.overview(false, false)).toMatchObject({ media: 1, transcribed: 1 })
    const second = db.attach({ ...file, bytes: Uint8Array.of(3, 1) }, 'audio/wav')
    db.setTranscript(second.id, '额外音频')
    expect(db.messages({ query: '额外音频' })[0]?.voiceTranscript).toBe('音频摘要\n额外音频')
    expect(() => db.attach({ ...file, messageUid: 'missing' }, 'audio/wav')).toThrow()
  }) })

  it('keeps explicit thread names and applies digest terms consistently', () => { usingArchive((db) => {
    db.ingest(batch)
    db.ingest({ ...batch, jsonl: JSON.stringify({ ...record, convName: undefined, msgId: 'extra', text: '无关' }) })
    expect(db.conversations({})[0]?.name).toBe('项目组')
    const digest = db.digest({ since: 0, query: '合同编号' })
    expect(digest.total).toBe(1)
    expect(digest.conversations[0]).toMatchObject({ name: '项目组', messageCount: 1, lastPreview: record.text })
  }) })

  it('drops deleted threads from the full-text index', () => { usingArchive((db) => {
    db.ingest({ ...batch, jsonl: JSON.stringify({ ...record, convId: 'gone', convName: '已删除群', text: '独特关键词甲' }) })
    db.ingest(batch)
    expect(db.messages({ query: '独特关键词甲' })).toHaveLength(1)
    const victim = db.conversations({ query: '已删除群' })[0]!
    db.deleteThreads({ source: 'wechat', accountId: '甲', convUids: [victim.uid] })
    expect(db.messages({ query: '独特关键词甲' })).toHaveLength(0)
    expect(db.messages({ query: '合同编号' })).toHaveLength(1)
  }) })

  it('creates the delete trigger and stamps schema version 3', () => { usingArchive((db) => {
    const raw = (db as unknown as { db: { prepare(sql: string): { get(): object; all(): { name: string }[] } } }).db
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: 3 })
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map(row => row.name)).toContain('index_deleted')
  }) })

  it('persists privately and never opens a future schema', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wxchat-spec-'))
    const file = join(dir, 'hub.sqlite')
    try {
      chmodSync(dir, 0o755)
      const first = new Archive(dir)
      first.ingest(batch)
      first.close()
      const second = new Archive(dir)
      expect(second.messages({})).toHaveLength(1)
      second.close()
      if (process.platform !== 'win32') {
        expect(statSync(dir).mode & 0o777).toBe(0o700)
        expect(statSync(file).mode & 0o777).toBe(0o600)
      }
      const future = new DatabaseSync(file)
      future.exec('PRAGMA user_version=99')
      future.close()
      expect(() => new Archive(dir)).toThrow('Unsupported archive schema')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
