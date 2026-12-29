import { describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import {
  importJsonlFiles,
  MAX_BATCH_BYTES,
  MAX_BATCH_ROWS,
  SAMPLE_JSONL,
  validateAccountId,
} from '../src/client/importer.ts'
import type { ImportBatch, ImportProgress } from '../src/client/types.ts'

function chunkedFile(name: string, bytes: Uint8Array<ArrayBuffer>, chunkSize: number): File {
  const file = new File([bytes], name, { type: 'application/x-ndjson' })
  Object.defineProperty(file, 'stream', {
    value: () => new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
          controller.enqueue(bytes.slice(offset, Math.min(offset + chunkSize, bytes.byteLength)))
        }
        controller.close()
      },
    }),
  })
  return file
}

describe('streaming JSONL importer', () => {
  it('validates account labels strictly', () => {
    expect(validateAccountId('  work-demo  ')).toBe('work-demo')
    expect(validateAccountId('')).toBeUndefined()
    expect(validateAccountId('a'.repeat(101))).toBeUndefined()
    expect(validateAccountId('bad\nlabel')).toBeUndefined()
  })

  it('preserves partial lines and multibyte UTF-8 characters across chunk boundaries with BOM and CRLF', async () => {
    const encoder = new TextEncoder()
    const payload = '\uFEFF' + SAMPLE_JSONL.replace(/\n/gu, '\r\n').trimEnd()
    const file = chunkedFile('sample.jsonl', encoder.encode(payload), 7)
    const batches: ImportBatch[] = []
    const progress: ImportProgress[] = []

    const final = await importJsonlFiles({
      source: 'wechat',
      accountId: 'demo-acct',
      files: [file],
      sendBatch: async (batch) => {
        batches.push(batch)
        const lines = batch.jsonl.split('\n').filter(Boolean)
        return { ok: true, value: { added: lines.length, updated: 0, unchanged: 0, rejected: 0 } }
      },
      onProgress: p => progress.push(p),
    })

    expect(batches).toHaveLength(1)
    expect(batches[0]?.source).toBe('wechat')
    expect(batches[0]?.accountId).toBe('demo-acct')
    const rows = batches[0]!.jsonl.split('\n')
    expect(rows).toHaveLength(3)
    const firstRow = JSON.parse(rows[0]!) as { text: string }
    const thirdRow = JSON.parse(rows[2]!) as { voiceTranscript: string }
    expect(firstRow.text).toContain('本周三前请确认测试环境发布清单')
    expect(thirdRow.voiceTranscript).toContain('接口验收标准')
    expect(final).toMatchObject({ status: 'done', batchesSent: 1, added: 3, rejected: 0 })
    expect(progress.at(-1)?.status).toBe('done')
  })

  it('splits batches at the 500-row boundary', async () => {
    const lines = Array.from({ length: MAX_BATCH_ROWS + 5 }, (_, idx) => JSON.stringify({
      convId: 'c1', msgId: `m-${idx}`, timestamp: 1735689600 + idx, senderName: 'A', text: 'ok',
    }))
    const file = chunkedFile('rows.jsonl', new TextEncoder().encode(lines.join('\n')), 1024)
    const rowCounts: number[] = []

    const final = await importJsonlFiles({
      source: 'wecom',
      accountId: 'corp-1',
      files: [file],
      sendBatch: async (batch) => {
        const count = batch.jsonl.split('\n').length
        rowCounts.push(count)
        return { ok: true, value: { added: count, updated: 0, unchanged: 0, rejected: 0 } }
      },
      onProgress: () => {},
    })

    expect(rowCounts).toEqual([MAX_BATCH_ROWS, 5])
    expect(final).toMatchObject({ status: 'done', batchesSent: 2, added: MAX_BATCH_ROWS + 5 })
  })

  it('splits batches at the 512 KiB UTF-8 byte boundary and counts oversized lines as rejected', async () => {
    const encoder = new TextEncoder()
    const mediumText = '中'.repeat(60000) // ~180 KiB UTF-8
    const oversizedText = 'x'.repeat(MAX_BATCH_BYTES + 100)
    const content = [
      JSON.stringify({ convId: 'c', msgId: '1', timestamp: 1735689600, senderName: 'A', text: mediumText }),
      JSON.stringify({ convId: 'c', msgId: '2', timestamp: 1735689601, senderName: 'A', text: mediumText }),
      JSON.stringify({ convId: 'c', msgId: 'big', timestamp: 1735689602, senderName: 'A', text: oversizedText }),
      JSON.stringify({ convId: 'c', msgId: '3', timestamp: 1735689603, senderName: 'A', text: mediumText }),
    ].join('\n')
    const file = chunkedFile('bytes.jsonl', encoder.encode(content), 65536)
    const byteSizes: number[] = []

    const final = await importJsonlFiles({
      source: 'wechat',
      accountId: 'acct',
      files: [file],
      sendBatch: async (batch) => {
        const size = encoder.encode(batch.jsonl).byteLength
        expect(size).toBeLessThanOrEqual(MAX_BATCH_BYTES)
        byteSizes.push(size)
        return { ok: true, value: { added: batch.jsonl.split('\n').length, updated: 0, unchanged: 0, rejected: 0 } }
      },
      onProgress: () => {},
    })

    expect(byteSizes).toHaveLength(2)
    expect(final).toMatchObject({ status: 'done', added: 3, rejected: 1, batchesSent: 2 })
  })

  it('caps remainder memory on corrupt newline-less oversized lines and recovers on the next line', async () => {
    const encoder = new TextEncoder()
    const corrupt = 'x'.repeat(MAX_BATCH_BYTES + 2048)
    const valid = JSON.stringify({
      convId: 'c1', msgId: 'after-corrupt', timestamp: 1735689600, senderName: 'A', text: 'recovered',
    })
    const file = chunkedFile('corrupt.jsonl', encoder.encode(`${corrupt}\n${valid}\n`), 65536)
    const received: string[] = []
    const final = await importJsonlFiles({
      source: 'wechat',
      accountId: 'acct',
      files: [file],
      sendBatch: async (batch) => {
        received.push(batch.jsonl)
        return { ok: true, value: { added: 1, updated: 0, unchanged: 0, rejected: 0 } }
      },
      onProgress: () => {},
    })
    expect(received).toEqual([valid])
    expect(final).toMatchObject({ status: 'done', added: 1, rejected: 1 })
  })

  it('accepts an exact 512 KiB line followed by CRLF without falsely rejecting it', async () => {
    const encoder = new TextEncoder()
    const prefix = '{"convId":"c","msgId":"m","timestamp":1735689600,"senderName":"A","text":"'
    const suffix = '"}'
    const padLength = MAX_BATCH_BYTES - encoder.encode(prefix + suffix).byteLength
    const exactLine = `${prefix}${'a'.repeat(padLength)}${suffix}`
    expect(encoder.encode(exactLine).byteLength).toBe(MAX_BATCH_BYTES)
    const file = chunkedFile('exact-crlf.jsonl', encoder.encode(`${exactLine}\r\n`), MAX_BATCH_BYTES + 1)
    const final = await importJsonlFiles({
      source: 'wechat',
      accountId: 'acct',
      files: [file],
      sendBatch: async batch => ({
        ok: true,
        value: { added: batch.jsonl.split('\n').length, updated: 0, unchanged: 0, rejected: 0 },
      }),
      onProgress: () => {},
    })
    expect(final).toMatchObject({ status: 'done', added: 1, rejected: 0 })
  })

  it('stops on RPC error and supports cancellation', async () => {
    const file1 = new File([SAMPLE_JSONL], 'a.jsonl', { type: 'application/x-ndjson' })
    const file2 = new File([SAMPLE_JSONL], 'b.jsonl', { type: 'application/x-ndjson' })
    const sendBatch = vi.fn().mockResolvedValueOnce({
      ok: false as const,
      error: new RemoteError('gateway/internal', 'Batch failed', {}),
    })
    const errResult = await importJsonlFiles({
      source: 'wechat', accountId: 'acct', files: [file1, file2], sendBatch, onProgress: () => {},
    })
    expect(errResult).toMatchObject({ status: 'error', error: 'Batch failed' })
    expect(sendBatch).toHaveBeenCalledOnce()

    const abort = new AbortController()
    abort.abort()
    const cancelResult = await importJsonlFiles({
      source: 'wechat', accountId: 'acct', files: [file1], sendBatch: vi.fn(), onProgress: () => {}, signal: abort.signal,
    })
    expect(cancelResult.status).toBe('cancelled')
  })
})
