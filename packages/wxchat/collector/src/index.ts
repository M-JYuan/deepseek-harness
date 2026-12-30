/**
 * Local WeChat collector: owner-only Remote methods that run the bundled Python runtime
 * through the subprocess seam and feed exported threads straight into the archive.
 * The runtime owns keys, memory dumps and the decrypted mirror under `workDir`; this
 * service never reads WeChat data itself.
 */
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, realpath, rm, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-wxchat-core'
import type {
  CollectorEvent, CollectorSource, CollectorStatus, CollectRequest, DeleteResult, ExportRequest, ExportRoot, ImportBatch, ImportResult,
} from '@deepseek-ai/dsh-wxchat-core/types'
import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Config } from './config.ts'
import { splitBatches } from './batches.ts'
import { PythonRuntime } from './python.ts'
import { detectMedia } from '@deepseek-ai/dsh-wxchat-core/media'
import type {} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Owner endpoints of the local collector. */
    wxchatCollector: WxchatCollector
  }
}

/** Create a directory (and parents) readable only by the owner and return its path. */
async function mkdirPrivate(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  await chmod(path, 0o700).catch(() => undefined)
  return path
}

/** Ingest counts of one shard. */
interface ShardCounts {
  added: number
  updated: number
  unchanged: number
  rejected: number
  attached: number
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
    const inside = (file: string): boolean => { const rel = relative(outDir, file); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) }
    const producer = this.runtime.collect(request.accountId, source, request.conversations, outDir, signal, async (event) => {
      if (event.type === 'conversation' && 'file' in event) {
        const { file, sourceRows: _sourceRows, media, ...frame } = event
        if (!inside(file) || (media !== undefined && !inside(media))) {
          throw /* plain-error: runtime emitted a path outside outDir */ new Error('runtime shard path escapes outDir')
        }
        const counts = await ingestShard(archive.ingest.bind(archive), source, request.accountId, file)
        if (request.withMedia && media) counts.attached = await attachMedia(archive, file, media)
        await unlink(file).catch(() => undefined)
        if (media) {
          await rm(`${dirname(file)}/${basename(file, '.jsonl')}_assets`, { recursive: true, force: true }).catch(() => undefined)
          await unlink(media).catch(() => undefined)
        }
        totals.conversations++
        totals.messages += frame.rows
        channel.push({ ...frame, ...counts, attached: counts.attached })
      } else if (event.type === 'skipped') {
        totals.skipped++
        channel.push(event)
      } else if (event.type === 'done') {
        channel.push({ type: 'done', conversations: totals.conversations, skipped: totals.skipped, messages: totals.messages })
      } else {
        channel.push(event)
      }
      return Promise.resolve()
    }, request.withMedia === true)
    const settled = producer.then(() => { channel.close() }, (error: unknown) => { channel.close(error) })
    try {
      for (let frame = await channel.next(); !frame.done; frame = await channel.next()) {
        signal.throwIfAborted()
        yield frame.value
      }
    } finally {
      // Let the runtime stop and the last ingest finish before removing its shards.
      await settled.catch(() => undefined)
      await rm(outDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /**
   * Export selected threads as HTML with media.
   * @param request - Source, local account, thread usernames and the output directory (inside the export root).
   * @param signal - Stream cancellation.
   * @returns Per-thread frames, then `exported` naming the output directory.
   */
  @Remote({ mode: 'stream' })
  async *exportLocal(request: ExportRequest, signal: AbortSignal): AsyncIterable<CollectorEvent> {
    this.archive()
    if (!request.accountId || request.accountId.length > 100) throw new RemoteError('gateway/bad-request', 'Invalid account.', {})
    const source: CollectorSource = request.source === 'wecom' ? 'wecom' : 'wechat'
    const outDir = await this.resolveExportDir(request.outDir)
    const channel = new Channel<CollectorEvent>()
    void this.runtime.export(request.accountId, source, request.conversations, outDir, signal, async (event) => {
      if (event.type === 'conversation') {
        const { file: _file, sourceRows: _sourceRows, media: _media, ...frame } = event
        channel.push({ ...frame, added: 0, updated: 0, unchanged: 0, rejected: 0 })
      } else {
        channel.push(event)
      }
      return Promise.resolve()
    }).then(() => {
      channel.push({ type: 'exported', outDir })
      channel.close()
    }, (error: unknown) => { channel.close(error) })
    for (let frame = await channel.next(); !frame.done; frame = await channel.next()) {
      signal.throwIfAborted()
      yield frame.value
    }
  }

  /**
   * The directory exports are written into.
   * @returns Absolute export root.
   */
  @Remote
  exportRoot(): Promise<ExportRoot> {
    this.archive()
    return Promise.resolve().then(() => ({ root: this.exportRootPath() }))
  }

  private exportRootPath(): string {
    const raw = this.runtime.config.exportRoot
    if (raw === '~') return homedir()
    if (raw.startsWith('~/')) return join(homedir(), raw.slice(2))
    if (!isAbsolute(raw)) throw new RemoteError('wxchat-collector/failed', 'exportRoot must be an absolute path or start with ~/', {})
    return resolve(raw)
  }

  /** Resolve and create an export directory, refusing paths that escape the configured root. */
  private async resolveExportDir(requested: string): Promise<string> {
    const root = await mkdirPrivate(this.exportRootPath())
    const target = requested === '' ? root : resolve(root, requested)
    await mkdirPrivate(target)
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)])
    const rel = relative(realRoot, realTarget)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new RemoteError('gateway/bad-request', 'Choose a directory inside the export root.', {})
    }
    return target
  }

  /**
   * Remove archived threads.
   * @param accountId - Local account directory name.
   * @param source - Personal WeChat (default) or WeCom.
   * @param conversations - Thread usernames to remove.
   * @returns How many threads were removed.
   */
  @Remote
  deleteThreads(accountId: string, source: CollectorSource | undefined, conversations: readonly string[]): Promise<DeleteResult> {
    const archive = this.archive()
    return Promise.resolve().then(() => {
      if (!accountId || accountId.length > 100) throw new RemoteError('gateway/bad-request', 'Invalid account.', {})
      if (conversations.length > 500) throw new RemoteError('gateway/bad-request', 'Remove at most 500 threads per call.', {})
      const picked: CollectorSource = source === 'wecom' ? 'wecom' : 'wechat'
      const convUids = conversations.map(convId => createHash('sha256').update(JSON.stringify([picked, accountId, convId])).digest('base64url'))
      return archive.deleteThreads({ source: picked, accountId, convUids })
    })
  }
}

/**
 * Attach exported media to the messages of one shard.
 * @param archive - Archive owning the messages.
 * @param shard - Shard whose rows carry the message ids.
 * @param manifest - Runtime media manifest: `{ msgId: [{ file, kind }] }`.
 * @returns How many files were attached.
 */
async function attachMedia(archive: Context['wxchatHub']['archive'], shard: string, manifest: string): Promise<number> {
  const map = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, { file: string; kind: string }[]>
  const scope = new Map<string, { source: CollectorSource; accountId: string; convId: string; msgId: string }>()
  for (const line of (await readFile(shard, 'utf8')).split('\n')) {
    if (!line.trim()) continue
    const row = JSON.parse(line) as { source: CollectorSource; accountId: string; convId: string; msgId: string }
    scope.set(row.msgId, row)
  }
  let attached = 0
  for (const [msgId, files] of Object.entries(map)) {
    const row = scope.get(msgId)
    if (!row) continue
    for (const entry of files.slice(0, 4)) {
      let bytes: Uint8Array
      const rel = relative(dirname(shard), entry.file)
      if (rel.startsWith('..') || isAbsolute(rel)) continue
      try { bytes = await readFile(entry.file) } catch { continue }
      const mime = detectMedia(bytes)
      if (!mime) continue
      if (archive.attachByMessage(row, basename(entry.file), bytes, mime)) attached++
    }
  }
  return attached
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
  const total: ShardCounts = { added: 0, updated: 0, unchanged: 0, rejected: 0, attached: 0 }
  for (const batch of splitBatches(lines)) {
    // Yield between transactions so a large shard does not stall every other Host request.
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    const result = ingest({ source, accountId, jsonl: batch.join('\n') })
    total.added += result.added
    total.updated += result.updated
    total.unchanged += result.unchanged
    total.rejected += result.rejected
  }
  return total
}
