/**
 * Local WeChat collector: owner-only Remote methods that run the bundled Python runtime
 * through the subprocess seam and feed exported threads straight into the archive.
 * The runtime owns keys, memory dumps and the decrypted mirror under `workDir`; this
 * service never reads WeChat data itself.
 */
import { mkdir, readFile, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-wxchat-core'
import type { CollectorEvent, CollectorSource, CollectorStatus, CollectRequest, ImportBatch, ImportResult } from '@deepseek-ai/dsh-wxchat-core/types'
import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Config } from './config.ts'
import { splitBatches } from './batches.ts'
import { PythonRuntime } from './python.ts'
import type {} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Owner endpoints of the local collector. */
    wxchatCollector: WxchatCollector
  }
}

/** Ingest counts of one shard. */
interface ShardCounts {
  added: number
  updated: number
  unchanged: number
  rejected: number
}

/** Unbounded ordered channel between the runtime callback and a Remote stream. */
class Channel<T> {
  private readonly items: T[] = []
  private failure: { error: unknown } | null = null
  private closed = false
  private wake: (() => void) | null = null

  push(item: T): void {
    this.items.push(item)
    this.wake?.()
  }

  /** Next frame, waiting while the producer is still running; done (or failing) once closed and drained. */
  async next(): Promise<IteratorResult<T>> {
    while (true) {
      const item = this.items.shift()
      if (item !== undefined) return { value: item, done: false }
      if (this.closed) {
        if (this.failure) throw this.failure.error
        return { value: undefined as never, done: true }
      }
      await new Promise<void>((resolve) => { this.wake = resolve })
      this.wake = null
    }
  }

  close(error?: unknown): void {
    if (error !== undefined) this.failure = { error }
    this.closed = true
    this.wake?.()
  }
}

/** Owner-only local collector Remote; every method refuses non-loopback or non-owner callers. */
export default class WxchatCollector extends TypertRemoteService {
  /** The archive and the subprocess seam must exist before the collector activates. */
  static inject = ['wxchatHub', 'webServer', 'connection', 'subprocess']
  static Config = Config
  private readonly runtime: PythonRuntime

  constructor(ctx: Context, config: Config) {
    super(ctx, 'wxchatCollector', { namespace: 'wxchatCollector' })
    this.runtime = new PythonRuntime(ctx.subprocess, config, join(import.meta.dirname, '..', 'runtime', 'wx_export.py'))
    ctx.effect(() => () => { this.runtime.dispose() }, 'wxchat-collector: stop runtime')
  }

  private archive() {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner' || !isLoopbackHost(this.ctx.webServer.host)
      || this.ctx.connection.allowsRemoteAuthorities) {
      throw new RemoteError('wxchat-collector/owner-required', 'This collector is available only to the local owner.', {})
    }
    return this.ctx.wxchatHub.archive
  }

  /**
   * Report environment facts without touching WeChat data.
   * @param signal - RPC cancellation.
   * @returns Install, account, key, mirror and wxkit status.
   */
  @Remote
  async status(signal: AbortSignal): Promise<CollectorStatus> {
    this.archive()
    return this.runtime.status(signal)
  }

  /**
   * List exportable threads of one local account, streaming progress while the mirror is decrypted.
   * @param accountId - Local account directory name (`wxid`) or WeCom account id.
   * @param source - Personal WeChat (default) or WeCom.
   * @param signal - Stream cancellation.
   * @returns Progress frames, then one `conversations` frame.
   */
  @Remote({ mode: 'stream' })
  async *listLocal(accountId: string, source: CollectorSource | undefined, signal: AbortSignal): AsyncIterable<CollectorEvent> {
    this.archive()
    if (!accountId || accountId.length > 100) throw new RemoteError('gateway/bad-request', 'Invalid account.', {})
    const picked = source === 'wecom' ? 'wecom' : 'wechat'
    const channel = new Channel<CollectorEvent>()
    void this.runtime.list(accountId, picked, signal, async (event) => {
      if (event.type !== 'conversation' && event.type !== 'conversations') channel.push(event)
      return Promise.resolve()
    }).then((conversations) => {
      channel.push({ type: 'conversations', conversations })
      channel.close()
    }, (error: unknown) => { channel.close(error) })
    for (let frame = await channel.next(); !frame.done; frame = await channel.next()) {
      signal.throwIfAborted()
      yield frame.value
    }
  }

  /**
   * Launch WeChat, dump memory and derive database keys; WeChat must be closed.
   * @param signal - Stream cancellation; aborting terminates the runtime and its WeChat child.
   * @returns Progress frames ending in `done`, or a classified failure.
   */
  @Remote({ mode: 'stream' })
  async *acquireKeys(signal: AbortSignal): AsyncIterable<CollectorEvent> {
    this.archive()
    const channel = new Channel<CollectorEvent>()
    void this.runtime.acquireKeys(signal, (event) => {
      if (event.type !== 'conversation') channel.push(event)
      return Promise.resolve()
    })
      .then(() => { channel.close() }, (error: unknown) => { channel.close(error) })
    for (let frame = await channel.next(); !frame.done; frame = await channel.next()) yield frame.value
  }

  /**
   * Export selected threads and ingest each shard into the archive as it lands.
   * @param request - Source, local account and thread usernames; an empty list selects all.
   * @param signal - Stream cancellation.
   * @returns Per-thread ingest frames ending in `done`, or a classified failure.
   */
  @Remote({ mode: 'stream' })
  async *collectLocal(request: CollectRequest, signal: AbortSignal): AsyncIterable<CollectorEvent> {
    const archive = this.archive()
    if (!request.accountId || request.accountId.length > 100) throw new RemoteError('gateway/bad-request', 'Invalid account.', {})
    const source: CollectorSource = request.source === 'wecom' ? 'wecom' : 'wechat'
    const outDir = join(this.runtime.config.workDir, `collect-${Date.now()}`)
    await mkdir(outDir, { recursive: true, mode: 0o700 })
    const channel = new Channel<CollectorEvent>()
    const totals = { conversations: 0, skipped: 0, messages: 0 }
    void this.runtime.collect(request.accountId, source, request.conversations, outDir, signal, async (event) => {
      if (event.type === 'conversation' && 'file' in event) {
        const { file, sourceRows: _sourceRows, ...frame } = event
        const counts = await ingestShard(archive.ingest.bind(archive), source, request.accountId, file)
        await unlink(file).catch(() => undefined)
        totals.conversations++
        totals.messages += frame.rows
        channel.push({ ...frame, ...counts })
      } else if (event.type === 'skipped') {
        totals.skipped++
        channel.push(event)
      } else if (event.type === 'done') {
        channel.push({ type: 'done', conversations: totals.conversations, skipped: totals.skipped, messages: totals.messages })
      } else {
        channel.push(event)
      }
    }).then(() => { channel.close() }, (error: unknown) => { channel.close(error) })
    try {
      for (let frame = await channel.next(); !frame.done; frame = await channel.next()) {
        signal.throwIfAborted()
        yield frame.value
      }
    } finally {
      await rm(outDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/**
 * Ingest one runtime shard through archive-sized transactions.
 * @param ingest - Bound archive ingest.
 * @param accountId - Archive account label, equal to the local account directory name.
 * @param file - Shard path written by the runtime.
 * @returns Aggregated transaction counts.
 */
async function ingestShard(
  ingest: (input: ImportBatch) => ImportResult, source: CollectorSource, accountId: string, file: string,
): Promise<ShardCounts> {
  const lines = (await readFile(file, 'utf8')).split('\n').filter(line => line.trim())
  const total: ShardCounts = { added: 0, updated: 0, unchanged: 0, rejected: 0 }
  for (const batch of splitBatches(lines)) {
    const result = ingest({ source, accountId, jsonl: batch.join('\n') })
    total.added += result.added
    total.updated += result.updated
    total.unchanged += result.unchanged
    total.rejected += result.rejected
  }
  return total
}
