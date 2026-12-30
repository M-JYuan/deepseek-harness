/**
 * Runs the bundled `runtime/wx_export.py` through the subprocess seam and translates its
 * line protocol and exit codes into typed values and Remote failures. One child at a time.
 */
import { mkdir } from 'node:fs/promises'
import { delimiter } from 'node:path'
import { createInterface } from 'node:readline'
import { SubprocessExecutableNotFoundError, type SubprocessHandle, type SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { CollectorSource, CollectorStatus, LocalConversation } from '@deepseek-ai/dsh-wxchat-core/types'
import type { Config } from './config.ts'
export type { RuntimeEvent } from './frames.ts'
import { parseConversations, parseEvent, parseStatus, type RuntimeEvent } from './frames.ts'

/** Exit codes declared by `runtime/wx_export.py`. */
const EXIT_FAILED = 2
const EXIT_RUNNING = 3
const EXIT_NO_KEYS = 4
const EXIT_WXKIT = 5

/** One parsed stdout line of the runtime. */
type Frame = Record<string, unknown>

/**
 * Decode runtime frames before they reach a caller.
 * @param onEvent - Caller callback receiving typed frames only.
 * @returns Callback suitable for `run`.
 */
function decoded(onEvent: (event: RuntimeEvent) => Promise<void>): (frame: Frame) => Promise<void> {
  return (frame) => {
    const event = parseEvent(frame)
    return event === undefined ? Promise.resolve() : onEvent(event)
  }
}

/** Outcome of one runtime run: the final frame, every progress frame, and the stderr tail. */
interface RunResult {
  readonly final: Frame
  readonly events: readonly Frame[]
  readonly stderr: string
}

/**
 * Fail the way the runtime classified its own exit.
 * @param code - Runtime exit code, or `null` when a signal ended it.
 * @param message - Message from the runtime's error frame, when present.
 * @param stderr - Diagnostic tail for unclassified exits.
 */
function remoteFailure(code: number | null, message: string | undefined, stderr: string): RemoteError {
  const detail = message?.trim() || stderr.trim().slice(-400) || `runtime exited with ${String(code)}`
  switch (code) {
    case EXIT_RUNNING:
      return new RemoteError('wxchat-collector/wechat-running', 'Quit WeChat completely before collecting keys.', {})
    case EXIT_NO_KEYS:
      return new RemoteError('wxchat-collector/keys-missing', 'No database key is available for the message stores.', {})
    case EXIT_WXKIT:
      return new RemoteError('wxchat-collector/unavailable', detail, {})
    case EXIT_FAILED:
      return new RemoteError('wxchat-collector/failed', detail, {})
    default:
      return new RemoteError('wxchat-collector/failed', detail, {})
  }
}

function text(frame: Frame, key: string): string {
  const value = frame[key]
  return typeof value === 'string' ? value : ''
}

/** Owns the runtime path, environment and single-flight execution of the Python collector. */
export class PythonRuntime {
  private current: AbortController | null = null

  /** Resolved deployment configuration of this runtime. */
  readonly config: Config
  private readonly defaultScript: string

  constructor(private readonly subprocess: SubprocessRuntime, config: Config, defaultScript: string) {
    this.config = config
    this.defaultScript = defaultScript
  }

  /**
   * Script path in force.
   * @returns The configured replacement or the packaged runtime.
   */
  get script(): string {
    return this.config.runtimeScript ?? this.defaultScript
  }

  /**
   * Whether a key acquisition or collection run is active.
   * @returns True while a runtime child is active.
   */
  get busy(): boolean {
    return this.current !== null
  }

  /**
   * Export threads to HTML with media under `outDir`.
   * @param accountId - Local account directory name.
   * @param source - Personal WeChat or WeCom.
   * @param conversations - Thread usernames; empty selects all.
   * @param outDir - Absolute export directory.
   * @param signal - Caller cancellation.
   * @param onEvent - Receives each frame in arrival order.
   * @returns Nothing; a classified failure rejects the promise.
   */
  export(accountId: string, source: CollectorSource, conversations: readonly string[], outDir: string, signal: AbortSignal,
    onEvent: (event: RuntimeEvent) => Promise<void>): Promise<void> {
    return this.exclusive(signal, async (owned) => {
      const args = ['export', '--account', accountId, '--source', source, '--out', outDir, '--progress']
      if (conversations.length) args.push('--conversations', conversations.join(','))
      await this.run(args, owned, this.config.collectTimeoutMs, decoded(onEvent))
    })
  }

  /**
   * Abort the active run; the subprocess seam escalates termination.
   * @returns Nothing.
   */
  dispose(): void {
    this.current?.abort()
  }

  private async argv(args: readonly string[]): Promise<readonly string[]> {
    const python = await this.subprocess.resolveExecutable(this.config.pythonBin)
    return [python, this.script, ...args]
  }

  private environment(): NodeJS.ProcessEnv {
    return {
      PYTHONUNBUFFERED: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      WX_EXPORT_HOME: this.config.workDir,
      ...(this.config.keyFiles.length === 0 ? {} : { WX_EXPORT_KEY_FILES: this.config.keyFiles.join(delimiter) }),
      ...(this.config.mirrorDir === undefined ? {} : { WX_EXPORT_MIRROR: this.config.mirrorDir }),
      ...(this.config.wxkitBin === undefined ? {} : { WXKIT_BIN: this.config.wxkitBin }),
    }
  }

  /**
   * Spawn one runtime run and collect its frames.
   * @param args - Runtime arguments after the script path.
   * @param signal - Caller cancellation; combined with the owned deadline.
   * @param timeoutMs - Deadline for this run.
   * @param onEvent - Receives each progress frame as it arrives.
   * @returns The final frame, every progress frame and the stderr tail.
   */
  async run(args: readonly string[], signal: AbortSignal, timeoutMs: number, onEvent: (frame: Frame) => Promise<void>): Promise<RunResult> {
    const deadline = AbortSignal.timeout(timeoutMs)
    const owned = new AbortController()
    const combined = AbortSignal.any([signal, deadline, owned.signal])
    const callbackFailure = /* plain-error: an abort reason, never surfaced as a coded failure */ new Error('runtime callback failed')
    const abortRuntime = (): void => { owned.abort(callbackFailure) }
    signal.throwIfAborted()
    await mkdir(this.config.workDir, { recursive: true, mode: 0o700 })
    let handle: SubprocessHandle
    try {
      const argv = await this.argv(args)
      handle = this.subprocess.spawn({
        argv, cwd: this.config.workDir, graceMs: this.config.graceMs, signal: combined, env: this.environment(),
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: this.config.maxLogBytes } },
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      if (error instanceof SubprocessExecutableNotFoundError || /ENOENT/u.test(reason)) {
        throw new RemoteError('wxchat-collector/unavailable', reason, {})
      }
      throw new RemoteError('wxchat-collector/failed', reason, {})
    }
    const events: Frame[] = []
    const failures: Error[] = []
    let final: Frame = {}
    const stderr: string[] = []
    handle.stderr?.on('data', (chunk: Buffer) => { stderr.push(chunk.toString('utf8')) })
    const stdout = handle.stdout
    if (!stdout) throw new RemoteError('wxchat-collector/failed', 'The runtime exposed no standard output.', {})
    const lines = createInterface({ input: stdout, crlfDelay: Infinity })
    let queue: Promise<void> = Promise.resolve()
    lines.on('line', (line) => {
      // 串行传递帧：调用方可以在回调里完成入库后再接收下一帧
      queue = queue.then(async () => {
        if (!line.trim()) return
        try {
          const frame = JSON.parse(line) as Frame
          if (frame.type === 'done' || frame.type === 'status' || frame.type === 'conversations' || frame.type === 'error') final = frame
          else if (frame.type !== 'progress') events.push(frame)
          if (frame.type !== 'error' && frame.type !== 'conversations') await onEvent(frame)   // error 以 RemoteError 抛出；conversations 作为返回值
        } catch (error) {
          stderr.push(`${line}\n`)
          const normalized = error instanceof Error ? error : /* plain-error: wrapped in a RemoteError below */ new Error(String(error))
          failures.push(normalized)
          abortRuntime()
        }
      })
    })
    let outcome
    try {
      outcome = await handle.done
    } catch (error) {
      throw new RemoteError('wxchat-collector/unavailable', error instanceof Error ? error.message : String(error), {})
    }
    await queue
    if (deadline.aborted && !signal.aborted) {
      throw new RemoteError('wxchat-collector/failed', `The runtime exceeded ${String(timeoutMs)} ms and was stopped.`, {})
    }
    const failure = failures.at(0)
    if (failure) throw new RemoteError('wxchat-collector/failed', failure.message, {}, { cause: failure })
    if (combined.aborted) combined.throwIfAborted()
    if (final.type === 'error') throw remoteFailure(Number(final.code), text(final, 'message'), stderr.join(''))
    if (outcome.exitCode !== 0) throw remoteFailure(outcome.exitCode, undefined, stderr.join(''))
    return { final, events, stderr: stderr.join('') }
  }

  private async exclusive<T>(signal: AbortSignal, run: (owned: AbortSignal) => Promise<T>): Promise<T> {
    if (this.current) throw new RemoteError('wxchat-collector/busy', 'A collection or key acquisition is already running.', {})
    const owned = new AbortController()
    this.current = owned
    try {
      return await run(AbortSignal.any([signal, owned.signal]))
    } finally {
      this.current = null
    }
  }

  /**
   * Environment facts; short deadline because nothing is decrypted or dumped.
   * @param signal - Caller cancellation.
   * @returns The runtime's status frame.
   */
  async status(signal: AbortSignal): Promise<CollectorStatus> {
    const { final } = await this.run(['status'], signal, this.config.statusTimeoutMs, async () => {})
    if (final.type !== 'status') throw new RemoteError('wxchat-collector/failed', 'Unexpected runtime answer.', {})
    return parseStatus(final)
  }

  /**
   * Local conversations of one account; decrypts the mirror on first use and reports progress meanwhile.
   * @param accountId - Local account directory name.
   * @param source - Personal WeChat or WeCom.
   * @param signal - Caller cancellation.
   * @param onEvent - Receives each progress frame in arrival order.
   * @returns Threads ordered by latest activity.
   */
  async list(
    accountId: string, source: CollectorSource, signal: AbortSignal, onEvent: (event: RuntimeEvent) => Promise<void>,
  ): Promise<LocalConversation[]> {
    return this.exclusive(signal, async (ownedSignal) => {
      const { final } = await this.run(['list', '--account', accountId, '--source', source, '--progress'], ownedSignal,
        this.config.collectTimeoutMs, decoded(onEvent))
      if (final.type !== 'conversations') throw new RemoteError('wxchat-collector/failed', 'Unexpected runtime answer.', {})
      return parseConversations(final)
    })
  }

  /**
   * Launch WeChat, dump memory and derive keys; one child at a time.
   * @param signal - Caller cancellation.
   * @param onEvent - Receives each progress frame in arrival order.
   * @returns Nothing; a classified failure rejects the promise.
   */
  acquireKeys(signal: AbortSignal, onEvent: (event: RuntimeEvent) => Promise<void>): Promise<void> {
    return this.exclusive(signal, async (owned) => {
      await this.run(['keys', '--progress'], owned, this.config.collectTimeoutMs, decoded(onEvent))
    })
  }

  /**
   * Export the selected threads into shards under `outDir`; one child at a time.
   * @param accountId - Local account directory name.
   * @param source - Personal WeChat or WeCom.
   * @param conversations - Thread usernames; empty selects all.
   * @param outDir - Directory receiving one shard per exported thread.
   * @param signal - Caller cancellation.
   * @param onEvent - Receives each frame in arrival order, awaited before the next.
   * @param withMedia - Export local images and voice beside the shards.
   * @returns Nothing; a classified failure rejects the promise.
   */
  collect(accountId: string, source: CollectorSource, conversations: readonly string[], outDir: string, signal: AbortSignal,
    onEvent: (event: RuntimeEvent) => Promise<void>, withMedia = false): Promise<void> {
    return this.exclusive(signal, async (owned) => {
      const args = ['collect', '--account', accountId, '--source', source, '--out', outDir, '--progress']
      if (conversations.length) args.push('--conversations', conversations.join(','))
      if (withMedia) args.push('--with-media')
      await this.run(args, owned, this.config.collectTimeoutMs, decoded(onEvent))
    })
  }
}
