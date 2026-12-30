/** Owner gating, runtime line protocol, exit-code mapping, shard ingest and single-flight behavior. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Hub from '@deepseek-ai/dsh-wxchat-core'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { afterEach, expect, it } from 'vitest'
import { splitBatches } from '../src/batches.ts'
import Collector from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })
const fixtureScript = join(import.meta.dirname, 'fixtures', 'runtime.mjs')

async function fixture(env: NodeJS.ProcessEnv = {}, options: { missingWorkDir?: boolean; pythonBin?: string } = {}) {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsh-wxchat-collector-'))
  const workDir = options.missingWorkDir ? join(baseDir, 'nested', 'collector') : baseDir
  const previous = { ...process.env }
  Object.assign(process.env, env)
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(LocalSubprocessRuntime)
  ctx.provide('webServer', { host: '127.0.0.1' } as never)
  ctx.provide('connection', { allowsRemoteAuthorities: false } as never)
  const hub = new Hub(ctx, { dataRoot: join(workDir, 'archive') })
  const collector = new Collector(ctx, { pythonBin: options.pythonBin ?? process.execPath, runtimeScript: fixtureScript, workDir,
    keyFiles: [], statusTimeoutMs: 30_000, collectTimeoutMs: 60_000, graceMs: 1_000, maxLogBytes: 65_536, exportRoot: baseDir })
  const owner = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } }, signal: new AbortController().signal } })
  const guest = ctx.extend({ invocation: { peer: { principal: { kind: 'guest' } } } })
  const dispose = async () => {
    hub.archive.close()
    for (const key of Object.keys(process.env)) if (!(key in previous)) Reflect.deleteProperty(process.env, key)
    Object.assign(process.env, previous)
    await rm(baseDir, { recursive: true, force: true })
  }
  return { owner: owner.wxchatCollector, guest: guest.wxchatCollector, hub, collector, dispose }
}

const signal = (): AbortSignal => new AbortController().signal

async function collect(remote: typeof Collector.prototype, request: { accountId: string; conversations: readonly string[]; source?: 'wechat' | 'wecom'; withMedia?: boolean }) {
  const frames: unknown[] = []
  for await (const frame of remote.collectLocal(request, signal())) frames.push(frame)
  return frames
}

async function listThreads(remote: typeof Collector.prototype, accountId: string, source?: 'wechat' | 'wecom') {
  const frames: unknown[] = []
  for await (const frame of remote.listLocal(accountId, source, signal())) frames.push(frame)
  const last = frames.at(-1) as { type: string; conversations?: unknown[] }
  return { frames, conversations: last.type === 'conversations' ? last.conversations ?? [] : [] }
}

it('refuses non-owner callers on every method', async () => {
  const { guest, dispose } = await fixture()
  try {
    await expect(guest.status(signal())).rejects.toMatchObject({ code: 'wxchat-collector/owner-required' })
    await expect(guest.listLocal('wxid_fixture', undefined, signal())[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'wxchat-collector/owner-required' })
    await expect(collect(guest, { accountId: 'wxid_fixture', conversations: [] })).rejects.toMatchObject({ code: 'wxchat-collector/owner-required' })
  } finally { await dispose() }
})

it('reports environment facts and local threads through the runtime', async () => {
  const { owner, dispose } = await fixture({ FIXTURE_RUNNING: '2' })
  try {
    expect(await owner.status(signal())).toMatchObject({ python: '3.12.0', wechat: { running: 2 }, keys: { messageKeyed: 1 }, wxkit: { version: 'wxkit 0.10.1' },
      wecom: { installed: true, accounts: [{ account: '1688000000000001', masterOk: true }] } })
    const { frames, conversations } = await listThreads(owner, 'wxid_fixture')
    expect(frames.at(-1)).toMatchObject({ type: 'conversations' })
    expect(conversations).toMatchObject([{ user: 'group@chatroom', rows: 600 }, { user: 'peer', hidden: true }])
    await expect(owner.listLocal('', 'wechat', signal())[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'gateway/bad-request' })
  } finally { await dispose() }
})

it('passes the source to the runtime and ingests WeCom shards under the wecom source', async () => {
  const { owner, hub, dispose } = await fixture()
  try {
    expect((await listThreads(owner, '1688000000000001', 'wecom')).conversations).toMatchObject([{ user: 'group@chatroom', rows: 600 }, { user: 'peer' }])
    const frames = await collect(owner, { accountId: '1688000000000001', conversations: ['peer'], source: 'wecom' })
    expect(frames).toMatchObject([{ type: 'phase', phase: 'export' }, { type: 'conversation', user: 'peer', added: 3 }, { type: 'done', messages: 3 }])
    expect(hub.archive.conversations({ source: 'wecom', accountId: '1688000000000001' })).toHaveLength(1)
    expect(hub.archive.conversations({ source: 'wechat' })).toHaveLength(0)
    expect((await listThreads(owner, '1688000000000001', 'wecom')).conversations).toHaveLength(2)
  } finally { await dispose() }
})

it('maps runtime exit codes to classified failures', async () => {
  const { owner, dispose } = await fixture({ FIXTURE_FAIL_EXIT: '3' })
  try {
    const frames: unknown[] = []
    await expect((async () => { for await (const frame of owner.acquireKeys(signal())) frames.push(frame) })())
      .rejects.toMatchObject({ code: 'wxchat-collector/wechat-running' })
    expect(frames).toEqual([])
  } finally { await dispose() }
})

it('surfaces the runtime\'s own error message for classified failures', async () => {
  const { owner, dispose } = await fixture({ FIXTURE_FAIL_EXIT: '5' })
  try {
    const frames: unknown[] = []
    await expect((async () => { for await (const frame of owner.acquireKeys(signal())) frames.push(frame) })())
      .rejects.toMatchObject({ code: 'wxchat-collector/unavailable', message: '微信正在运行，请先完全退出' })
  } finally { await dispose() }
})

it('refuses a second list while a collection holds the runtime', async () => {
  const { owner, dispose } = await fixture({ FIXTURE_COLLECT_DELAY_MS: '400' })
  try {
    const stream = owner.collectLocal({ accountId: 'wxid_fixture', conversations: [] }, signal())[Symbol.asyncIterator]()
    expect(await stream.next()).toMatchObject({ value: { type: 'phase', phase: 'export' } })
    await expect(owner.listLocal('wxid_fixture', 'wechat', signal())[Symbol.asyncIterator]().next())
      .rejects.toMatchObject({ code: 'wxchat-collector/busy' })
    while (!(await stream.next()).done) { /* drain */ }
  } finally { await dispose() }
})

it('limits deleteThreads to 500 threads per call', async () => {
  const { owner, dispose } = await fixture()
  try {
    await expect(owner.deleteThreads('wxid_fixture', 'wechat', Array.from({ length: 501 }, (_, i) => `c${String(i)}`)))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
  } finally { await dispose() }
})

it('streams key acquisition phases', async () => {
  const { owner, dispose } = await fixture()
  try {
    const frames: unknown[] = []
    for await (const frame of owner.acquireKeys(signal())) frames.push(frame)
    expect(frames).toMatchObject([{ type: 'phase', phase: 'launch' }, { type: 'phase', phase: 'scan' }, { type: 'progress', percent: 50 }, { type: 'done', conversations: 0 }])
  } finally { await dispose() }
})

it('refuses a second runtime run while a collection is active', async () => {
  const { owner, dispose } = await fixture({ FIXTURE_COLLECT_DELAY_MS: '400' })
  try {
    const stream = owner.collectLocal({ accountId: 'wxid_fixture', conversations: [] }, signal())[Symbol.asyncIterator]()
    expect(await stream.next()).toMatchObject({ value: { type: 'phase', phase: 'export' } })
    await expect(owner.acquireKeys(signal())[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'wxchat-collector/busy' })
    while (!(await stream.next()).done) { /* drain to completion */ }
  } finally { await dispose() }
})

it('ingests every exported shard into the archive and reports per-thread counts', async () => {
  const { owner, hub, dispose } = await fixture()
  try {
    const frames = await collect(owner, { accountId: 'wxid_fixture', conversations: [] })
    expect(frames).toMatchObject([
      { type: 'phase', phase: 'export', total: 3 },
      { type: 'conversation', user: 'group@chatroom', name: '项目组', rows: 600, added: 600, rejected: 0 },
      { type: 'conversation', user: 'peer', rows: 3, added: 3 },
      { type: 'skipped', user: 'placeholder', reason: '没有消息表（系统占位会话）' },
      { type: 'done', conversations: 2, skipped: 1, messages: 603 },
    ])
    expect(hub.archive.overview(false, false)).toMatchObject({ messages: 603, conversations: 2 })
    expect(hub.archive.conversations({ accountId: 'wxid_fixture' }).map(thread => thread.messageCount)).toEqual([600, 3])
    const again = await collect(owner, { accountId: 'wxid_fixture', conversations: ['peer'] })
    expect(again).toMatchObject([{ type: 'phase' }, { type: 'conversation', user: 'peer', rows: 3, added: 0, unchanged: 3 }, { type: 'done', messages: 3 }])
  } finally { await dispose() }
})

it('creates a missing workDir before launching the runtime', async () => {
  const { owner, dispose } = await fixture({}, { missingWorkDir: true })
  try {
    expect(await owner.status(signal())).toMatchObject({ python: '3.12.0' })
    expect(await collect(owner, { accountId: 'wxid_fixture', conversations: ['peer'] })).toMatchObject([
      { type: 'phase' }, { type: 'conversation', user: 'peer', added: 3 }, { type: 'done', conversations: 1 },
    ])
  } finally { await dispose() }
})

it('maps a missing Python interpreter to wxchat-collector/unavailable', async () => {
  const { owner, dispose } = await fixture({}, { pythonBin: '/nonexistent/python-does-not-exist' })
  try {
    await expect(owner.status(signal())).rejects.toMatchObject({ code: 'wxchat-collector/unavailable' })
  } finally { await dispose() }
})

it('attaches exported media to archived messages when withMedia is set', async () => {
  const { owner, hub, dispose } = await fixture()
  try {
    const frames = await collect(owner, { accountId: 'wxid_fixture', conversations: ['peer'], withMedia: true })
    expect(frames).toMatchObject([{ type: 'phase', phase: 'export' }, { type: 'conversation', user: 'peer', added: 3, attached: 1 }, { type: 'done', messages: 3 }])
    const media = hub.archive.messages({ accountId: 'wxid_fixture', convUid: hub.archive.conversations({ accountId: 'wxid_fixture' })[0]!.uid }).filter(message => message.media.length > 0)
    expect(media).toHaveLength(1)
    const message = media[0]!
    expect(message.media[0]).toMatchObject({ name: 'pixel.png', mime: 'image/png' })
    expect(hub.archive.media(message.media[0]!.id).bytes.byteLength).toBeGreaterThan(0)
  } finally { await dispose() }
})

it('exports threads under the export root and refuses paths that escape it', async () => {
  const { owner, dispose } = await fixture()
  try {
    const { root } = await owner.exportRoot()
    const frames: unknown[] = []
    for await (const frame of owner.exportLocal({ accountId: 'wxid_fixture', conversations: ['peer'], outDir: join(root, 'html') }, signal())) frames.push(frame)
    expect(frames).toMatchObject([{ type: 'phase', phase: 'export', total: 1 }, { type: 'conversation', user: 'peer' }, { type: 'done' },
      { type: 'exported', outDir: join(root, 'html') }])
    await expect(owner.exportLocal({ accountId: 'wxid_fixture', conversations: [], outDir: '/etc' }, signal())[Symbol.asyncIterator]().next())
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
  } finally { await dispose() }
})

it('deletes archived threads by source and account', async () => {
  const { owner, hub, dispose } = await fixture()
  try {
    await collect(owner, { accountId: 'wxid_fixture', conversations: [] })
    expect(hub.archive.conversations({ accountId: 'wxid_fixture' })).toHaveLength(2)
    expect(await owner.deleteThreads('wxid_fixture', 'wechat', ['peer'])).toEqual({ removed: 1 })
    expect(hub.archive.conversations({ accountId: 'wxid_fixture' }).map(thread => thread.name).sort()).toEqual(['项目组'])
    expect(await owner.deleteThreads('wxid_fixture', 'wecom', ['peer'])).toEqual({ removed: 0 })
    await expect(owner.deleteThreads('', 'wechat', ['peer'])).rejects.toMatchObject({ code: 'gateway/bad-request' })
  } finally { await dispose() }
})

it('splits shard lines into archive-sized transactions', () => {
  const rows = Array.from({ length: 1_201 }, (_, i) => `{"msgId":"${i}"}`)
  const batches = splitBatches(rows)
  expect(batches.map(batch => batch.length)).toEqual([500, 500, 201])
  const heavy = Array.from({ length: 40 }, () => JSON.stringify({ text: 'x'.repeat(30_000) }))
  expect(splitBatches(heavy).map(batch => batch.length)).toEqual([17, 17, 6])
  expect(splitBatches([])).toEqual([])
})
