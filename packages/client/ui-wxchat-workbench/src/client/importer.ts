/**
 * Streaming JSONL chunker for user-selected plain exports.
 * Enforces <= 500 non-empty rows and <= 512 KiB UTF-8 bytes per batch at line boundaries,
 * preserves partial trailing lines across stream chunks, and counts oversized lines as rejected.
 */
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { ImportBatch, ImportProgress, ImportResult, Source } from './types.ts'

/** Maximum non-empty JSONL rows sent in a single `importBatch` transaction. */
export const MAX_BATCH_ROWS = 500

/** Maximum UTF-8 byte length sent in a single `importBatch` transaction. */
export const MAX_BATCH_BYTES = 512 * 1024

/** Synthetic sample JSONL using canonical fields only (safe for help and demo download). */
export const SAMPLE_JSONL = [
  JSON.stringify({
    convId: 'demo-project-alpha',
    convName: '示例项目同步群',
    msgId: 'demo-001',
    timestamp: 1735689600,
    senderName: '示例成员A',
    type: 'text',
    isSelf: false,
    text: '本周三前请确认测试环境发布清单，完成后回复 @示例成员B。',
  }),
  JSON.stringify({
    convId: 'demo-project-alpha',
    convName: '示例项目同步群',
    msgId: 'demo-002',
    timestamp: 1735689900,
    senderName: '示例成员B',
    type: 'text',
    isSelf: true,
    text: '收到，TODO：今天下午补充回归测试用例并同步状态。',
  }),
  JSON.stringify({
    convId: 'demo-project-alpha',
    convName: '示例项目同步群',
    msgId: 'demo-003',
    timestamp: 1735690200,
    senderName: '示例成员C',
    type: 'voice',
    isSelf: false,
    text: '',
    voiceTranscript: '明天上午十点我们过一遍接口验收标准，有问题提前留言。',
  }),
].join('\n') + '\n'

const encoder = new TextEncoder()

/**
 * Validate a user-supplied account label against the backend rules.
 * @param raw - Raw user input string.
 * @returns Trimmed valid account ID, or undefined when invalid.
 */
export function validateAccountId(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 100) return undefined
  if (/[\x00-\x1f]/u.test(trimmed)) return undefined
  return trimmed
}

/** Input contract for streaming one or more user-selected JSONL files. */
export interface StreamImportOptions {
  readonly source: Source
  readonly accountId: string
  readonly files: readonly File[]
  readonly sendBatch: (input: ImportBatch) => Promise<RemoteResult<ImportResult>>
  readonly onProgress: (progress: ImportProgress) => void
  readonly signal?: AbortSignal
}

/** Read chunks from a File via ReadableStream when available, falling back to `.text()`. */
async function* readFileChunks(file: File): AsyncGenerator<Uint8Array> {
  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.byteLength > 0) yield value
      }
    } finally {
      reader.releaseLock()
    }
    return
  }
  const text = await file.text()
  if (text.length > 0) yield encoder.encode(text)
}

/**
 * Stream user-selected JSONL files into bounded batches at line boundaries.
 * @param options - Source, account label, files, RPC sender, progress callback, and optional abort signal.
 * @returns Final aggregated import progress snapshot.
 */
export async function importJsonlFiles(options: StreamImportOptions): Promise<ImportProgress> {
  const accountId = validateAccountId(options.accountId)
  if (accountId === undefined) {
    const invalid: ImportProgress = {
      status: 'error',
      fileIndex: 0,
      totalFiles: options.files.length,
      fileName: '',
      bytesRead: 0,
      totalBytes: 0,
      batchesSent: 0,
      added: 0,
      updated: 0,
      unchanged: 0,
      rejected: 0,
      error: 'Invalid accountId',
    }
    options.onProgress(invalid)
    return invalid
  }

  let batchesSent = 0
  let added = 0
  let updated = 0
  let unchanged = 0
  let rejected = 0

  const totalFiles = options.files.length
  const totalBytes = options.files.reduce((sum, file) => sum + file.size, 0)
  let completedBytes = 0

  const emit = (status: ImportProgress['status'], fileIndex: number, fileName: string, bytesRead: number, error?: string): ImportProgress => {
    const snapshot: ImportProgress = {
      status,
      fileIndex,
      totalFiles,
      fileName,
      bytesRead: Math.min(bytesRead, Math.max(totalBytes, bytesRead)),
      totalBytes,
      batchesSent,
      added,
      updated,
      unchanged,
      rejected,
      ...(error === undefined ? {} : { error }),
    }
    options.onProgress(snapshot)
    return snapshot
  }

  for (let i = 0; i < totalFiles; i++) {
    const file = options.files[i] as File
    const fileIndex = i + 1
    let fileBytesRead = 0
    if (options.signal?.aborted) {
      return emit('cancelled', fileIndex, file.name, completedBytes + fileBytesRead)
    }
    emit('running', fileIndex, file.name, completedBytes)

    const decoder = new TextDecoder('utf-8')
    let remainder = ''
    let droppingOversizedLine = false
    let firstLine = true
    let batchLines: string[] = []
    let batchBytes = 0

    const flushBatch = async (): Promise<ImportProgress | null> => {
      if (batchLines.length === 0) return null
      if (options.signal?.aborted) {
        return emit('cancelled', fileIndex, file.name, completedBytes + fileBytesRead)
      }
      const jsonl = batchLines.join('\n')
      batchLines = []
      batchBytes = 0
      let result: RemoteResult<ImportResult>
      try {
        result = await options.sendBatch({ source: options.source, accountId, jsonl })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return emit('error', fileIndex, file.name, completedBytes + fileBytesRead, message)
      }
      if (!result.ok) {
        return emit('error', fileIndex, file.name, completedBytes + fileBytesRead, result.error.message)
      }
      batchesSent += 1
      added += result.value.added
      updated += result.value.updated
      unchanged += result.value.unchanged
      rejected += result.value.rejected
      emit('running', fileIndex, file.name, completedBytes + fileBytesRead)
      return null
    }

    const pushLine = async (rawLine: string): Promise<ImportProgress | null> => {
      let line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (firstLine) {
        line = line.replace(/^\uFEFF/u, '')
        firstLine = false
      }
      if (line.trim().length === 0) return null
      const rowBytes = encoder.encode(line).byteLength
      if (rowBytes > MAX_BATCH_BYTES) {
        rejected += 1
        return null
      }
      const separatorBytes = batchLines.length === 0 ? 0 : 1
      if (batchLines.length >= MAX_BATCH_ROWS || batchBytes + separatorBytes + rowBytes > MAX_BATCH_BYTES) {
        const stop = await flushBatch()
        if (stop !== null) return stop
      }
      batchLines.push(line)
      batchBytes += (batchLines.length === 1 ? 0 : 1) + rowBytes
      return null
    }

    try {
      for await (const chunk of readFileChunks(file)) {
        if (options.signal?.aborted) {
          return emit('cancelled', fileIndex, file.name, completedBytes + fileBytesRead)
        }
        fileBytesRead += chunk.byteLength
        const decoded = decoder.decode(chunk, { stream: true })
        let slice = decoded
        if (droppingOversizedLine) {
          const newlineIndex = slice.indexOf('\n')
          if (newlineIndex === -1) continue
          droppingOversizedLine = false
          slice = slice.slice(newlineIndex + 1)
        }
        const parts = (remainder + slice).split('\n')
        const nextRemainder = parts.pop() ?? ''
        for (const part of parts) {
          const stop = await pushLine(part)
          if (stop !== null) return stop
        }
        const trimmedRemainder = nextRemainder.endsWith('\r') ? nextRemainder.slice(0, -1) : nextRemainder
        if (encoder.encode(trimmedRemainder).byteLength > MAX_BATCH_BYTES) {
          rejected += 1
          remainder = ''
          droppingOversizedLine = true
          emit('running', fileIndex, file.name, completedBytes + fileBytesRead)
        } else {
          remainder = nextRemainder
        }
      }
      const finalDecoded = decoder.decode()
      if (droppingOversizedLine) {
        const newlineIndex = finalDecoded.indexOf('\n')
        if (newlineIndex !== -1) {
          const after = finalDecoded.slice(newlineIndex + 1)
          for (const part of after.split('\n')) {
            const stop = await pushLine(part)
            if (stop !== null) return stop
          }
        }
      } else {
        const tail = remainder + finalDecoded
        if (tail.length > 0) {
          const stop = await pushLine(tail)
          if (stop !== null) return stop
        }
      }
      const stop = await flushBatch()
      if (stop !== null) return stop
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return emit('error', fileIndex, file.name, completedBytes + fileBytesRead, message)
    }
    completedBytes += Math.max(file.size, fileBytesRead)
  }

  return emit('done', totalFiles, options.files.at(-1)?.name ?? '', completedBytes)
}
