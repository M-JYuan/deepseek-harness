// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type {} from '@deepseek-ai/dsh-wxchat-collector/types'
import { buildReferenceDraft, isDeepLinkedSessionUrl, splitHighlightSegments, WXCHAT_TOOL_NAMES } from '../src/client/draft.ts'
import { WorkbenchController } from '../src/client/store.ts'
import type { Conversation, Digest, ExportRequest, Message, Overview, Source, WxchatCollectorRemote, WxchatRemote } from '../src/client/types.ts'

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const WAV_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
])

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    source: 'wechat',
    accountId: 'demo-acct',
    uid: 'msg-uid-1',
    convUid: 'conv-uid-1',
    convName: '示例项目群',
    senderName: '示例成员A',
    isSelf: false,
    timestamp: 1735689600,
    text: '敏感正文绝对不能自动发给模型',
    type: 'text',
    voiceTranscript: '',
    media: [],
    ...overrides,
  }
}

function makeConv(overrides: Partial<Conversation> = {}): Conversation {
  return {
    source: 'wechat',
    accountId: 'demo-acct',
    uid: 'conv-uid-1',
    name: '示例项目群',
    messageCount: 2,
    lastMessageAt: 1735689900,
    lastPreview: '预览内容',
    ...overrides,
  }
}

function fakeRemote(): { [K in keyof WxchatRemote]: ReturnType<typeof vi.fn<WxchatRemote[K]>> } {
  const overview: Overview = {
    accounts: [{ source: 'wechat', accountId: 'demo-acct', messages: 2, conversations: 1, lastSyncAt: 1735690000000 }],
    messages: 2,
    conversations: 1,
    media: 0,
    transcribed: 0,
    aiEnabled: false,
    speechReady: true,
  }
  const msg1 = makeMsg({ uid: 'msg-uid-1', timestamp: 1735689600, text: '第一条消息' })
  const msg2 = makeMsg({ uid: 'msg-uid-2', timestamp: 1735689900, text: '第二条消息', media: [] })
  const digest: Digest = {
    total: 2,
    conversations: [makeConv()],
    items: [{ kind: 'todo', message: msg2 }],
  }
  return {
    overview: vi.fn(async () => ({ ok: true as const, value: overview })),
    importBatch: vi.fn(async () => ({ ok: true as const, value: { added: 1, updated: 0, unchanged: 0, rejected: 0 } })),
    listConversations: vi.fn(async () => ({ ok: true as const, value: [makeConv()] })),
    getMessages: vi.fn(async () => ({ ok: true as const, value: [msg2, msg1] })),
    searchMessages: vi.fn(async () => ({ ok: true as const, value: [msg2] })),
    getContext: vi.fn(async () => ({ ok: true as const, value: [msg1, msg2] })),
    digest: vi.fn(async () => ({ ok: true as const, value: digest })),
    setAiEnabled: vi.fn(async (enabled: boolean) => ({ ok: true as const, value: enabled })),
    attach: vi.fn(async () => ({ ok: true as const, value: { id: 10, name: 'clip.wav', mime: 'audio/wav' } })),
    media: vi.fn(async () => ({ ok: true as const, value: { bytes: WAV_BYTES } })),
    transcribe: vi.fn(async () => ({ ok: true as const, value: '合成语音转写结果' })),
    scheduleDigest: vi.fn(async () => ({ ok: true as const, value: 'sched-001' })),
    analyze: vi.fn(async () => ({ ok: true as const, value: analysis })),
  }
}

const analysis = {
  conversation: makeConv({ uid: 'conv-analysis', name: '分析群', messageCount: 2 }),
  messages: 2, firstAt: 1735689600, lastAt: 1735689900,
  participants: [{ senderName: '甲', isSelf: false, messages: 1 }, { senderName: '我', isSelf: true, messages: 1 }],
  types: [{ type: 'text', count: 2 }], days: [{ day: '2025-01-01', count: 2 }], hours: new Array<number>(24).fill(0),
  items: [{ kind: 'todo' as const, message: makeMsg({ uid: 'msg-uid-2' }) }],
}

function fakeCollector(overrides: Partial<WxchatCollectorRemote> = {}): WxchatCollectorRemote {
  return {
    status: vi.fn(async () => ({ ok: true as const, value: { python: '3.12.0', platform: 'linux', wechat: { installed: true, running: 1 }, accounts: [{ wxid: 'wxid_local', dataDir: '/x' }],
      keys: { databases: 3, keyed: 2, messageDatabases: 1, messageKeyed: 1, missing: ['migrate/x.db'] }, wxkit: { path: '/usr/bin/wxkit', version: 'wxkit 0.10.1' }, home: '/h', mirror: '/m',
      wecom: { installed: true, running: 0, mirror: '/wm', accounts: [{ account: '1688000000000001', dataDir: '/w', hasKey: true, masterOk: true, error: '' }] } } })),
    listLocal: vi.fn((_accountId: string, _source: Source | undefined) => (async function* () {
      yield { type: 'listProgress' as const, stage: 'decrypt' as const, percent: 50, elapsed: 0, detail: 'message_0.db', done: 1, total: 12 }
      yield { type: 'conversations' as const, conversations: [
        { user: 'group@chatroom', name: '项目组', rows: 600, lastTime: 1750000000, kind: 'group' as const, hidden: false },
        { user: 'peer', name: '', rows: 3, lastTime: 1750000100, kind: 'chat' as const, hidden: true },
      ] }
    })()),
    acquireKeys: vi.fn(async function* () {
      yield { type: 'phase' as const, phase: 'launch' as const }
      yield { type: 'phase' as const, phase: 'scan' as const }
      yield { type: 'progress' as const, percent: 42, found: 5, dbs: 27, elapsed: 3 }
      yield { type: 'done' as const, conversations: 0, skipped: 0, messages: 0 }
    }),
    collectLocal: vi.fn(async function* () {
      yield { type: 'phase' as const, phase: 'export' as const, total: 2 }
      yield { type: 'conversation' as const, user: 'group@chatroom', name: '项目组', rows: 600, added: 590, updated: 0, unchanged: 10, rejected: 0 }
      yield { type: 'skipped' as const, user: 'peer', name: 'peer', reason: '没有消息表（系统占位会话）' }
      yield { type: 'done' as const, conversations: 1, skipped: 1, messages: 600 }
    }),
    exportRoot: vi.fn(async () => ({ ok: true as const, value: { root: '/export-root' } })),
    exportLocal: vi.fn((_request: ExportRequest) => (async function* () {
      yield { type: 'phase' as const, phase: 'export' as const, total: 1 }
      yield { type: 'conversation' as const, user: 'peer', name: 'peer', rows: 3, added: 0, updated: 0, unchanged: 0, rejected: 0 }
      yield { type: 'exported' as const, outDir: '/export-root/html' }
    })()),
    deleteThreads: vi.fn(async () => ({ ok: true as const, value: { removed: 1 } })),
    ...overrides,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('workbench helpers and controller', () => {
  it('builds reference-only drafts containing opaque UIDs, enum source, numeric dates, and tool names only', () => {
    const msg = makeMsg({ text: 'TOP_SECRET_CHAT_BODY_NEVER_LEAK', senderName: 'PRIVATE_SENDER', convName: 'PRIVATE_CONV', accountId: 'PRIVATE_ACCT' })
    const draft = buildReferenceDraft({
      filter: { source: 'wechat', accountId: 'PRIVATE_ACCT', sender: 'PRIVATE_SENDER', query: 'PRIVATE_QUERY', since: 1735689600, until: 1735699600 },
      selectedConvUid: msg.convUid,
      selectedMessageUid: msg.uid,
      evidence: [{
        uid: msg.uid,
        convUid: msg.convUid,
        convName: msg.convName,
        source: msg.source,
        accountId: msg.accountId,
        timestamp: msg.timestamp,
        kind: 'todo',
      }],
    })
    for (const toolName of WXCHAT_TOOL_NAMES) {
      expect(draft).toContain(toolName)
    }
    expect(draft).toContain(msg.uid)
    expect(draft).toContain(msg.convUid)
    expect(draft).toContain('wechat')
    expect(draft).toContain('1735689600')
    expect(draft).not.toContain('TOP_SECRET_CHAT_BODY_NEVER_LEAK')
    expect(draft).not.toContain('PRIVATE_ACCT')
    expect(draft).not.toContain('PRIVATE_SENDER')
    expect(draft).not.toContain('PRIVATE_CONV')
    expect(draft).not.toContain('PRIVATE_QUERY')

    const sinceOnly = buildReferenceDraft({ filter: { since: 1735689600 }, evidence: [] })
    expect(sinceOnly).toContain('>= 1735689600')
    expect(sinceOnly).not.toContain('~ 0')
    const untilOnly = buildReferenceDraft({ filter: { until: 1735699600 }, evidence: [] })
    expect(untilOnly).toContain('<= 1735699600')
    expect(untilOnly).not.toContain('0 ~')
  })

  it('splits search highlight segments safely and detects deep-linked session URLs', () => {
    expect(splitHighlightSegments('Alpha beta ALPHA', 'alpha')).toEqual([
      { text: 'Alpha', match: true },
      { text: ' beta ', match: false },
      { text: 'ALPHA', match: true },
    ])
    expect(isDeepLinkedSessionUrl('http://localhost:3000/?session=abc')).toBe(true)
    expect(isDeepLinkedSessionUrl('http://localhost:3000/sessions/abc')).toBe(true)
    expect(isDeepLinkedSessionUrl('http://localhost:3000/#session=abc')).toBe(true)
    expect(isDeepLinkedSessionUrl('http://localhost:3000/')).toBe(false)
  })

  it('loads overview, conversations, newest-first messages, chronological context, search, digest, and AI consent', async () => {
    const remote = fakeRemote()
    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      await ctrl.refreshAll()
      expect(ctrl.store.getSnapshot().overview?.messages).toBe(2)
      expect(ctrl.store.getSnapshot().messages.map(m => m.uid)).toEqual(['msg-uid-2', 'msg-uid-1'])

      await ctrl.openContext('msg-uid-1')
      expect(ctrl.store.getSnapshot().contextMessages.map(m => m.uid)).toEqual(['msg-uid-1', 'msg-uid-2'])

      await ctrl.search('第二条')
      expect(ctrl.store.getSnapshot().searchResults).toHaveLength(1)

      await ctrl.generateDigest('24h')
      expect(ctrl.store.getSnapshot().digest?.items[0]?.kind).toBe('todo')

      expect(await ctrl.setAiEnabled(true)).toBe(true)
      expect(ctrl.store.getSnapshot().overview?.aiEnabled).toBe(true)
      expect(remote.setAiEnabled).toHaveBeenCalledWith(true)

      const scheduled = await ctrl.scheduleDigest(9, 'Asia/Shanghai')
      expect(scheduled).toEqual({ ok: true, id: 'sched-001' })
      expect(remote.scheduleDigest).toHaveBeenCalledWith(9, 'Asia/Shanghai')

      const badSchedule = await ctrl.scheduleDigest(25, 'Asia/Shanghai')
      expect(badSchedule.ok).toBe(false)
    } finally {
      ctrl.dispose()
    }
  })

  it('validates media size/magic bytes, creates and revokes Blob URLs, and transcribes when enabled', async () => {
    const createUrl = vi.fn(() => 'blob:mock-1')
    const revokeUrl = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }))

    const remote = fakeRemote()
    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      await ctrl.refreshAll()
      const oversized = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' })
      expect(await ctrl.attachMedia('msg-uid-2', oversized)).toEqual({ ok: false, reason: 'size' })
      expect(remote.attach).not.toHaveBeenCalled()

      const badType = new File([new TextEncoder().encode('not-an-image')], 'bad.png', { type: 'image/png' })
      expect(await ctrl.attachMedia('msg-uid-2', badType)).toEqual({ ok: false, reason: 'type' })

      const validWav = new File([WAV_BYTES], 'clip.wav', { type: 'audio/wav' })
      await ctrl.generateDigest('today')
      const attached = await ctrl.attachMedia('msg-uid-2', validWav)
      expect(attached.ok).toBe(true)
      expect(ctrl.store.getSnapshot().digest?.items[0]?.message.media).toEqual([{ id: 10, name: 'clip.wav', mime: 'audio/wav' }])
      expect(remote.attach).toHaveBeenCalledWith({
        messageUid: 'msg-uid-2',
        name: 'clip.wav',
        base64: Buffer.from(WAV_BYTES).toString('base64'),
      })

      const previewOk = await ctrl.previewMedia({ id: 10, name: 'clip.wav', mime: 'audio/wav' })
      expect(previewOk).toBe(true)
      expect(createUrl).toHaveBeenCalledOnce()
      expect(ctrl.store.getSnapshot().previews[10]?.url).toBe('blob:mock-1')

      ctrl.closePreview(10)
      expect(revokeUrl).toHaveBeenCalledWith('blob:mock-1')
      expect(ctrl.store.getSnapshot().previews[10]).toBeUndefined()

      expect(await ctrl.transcribeMedia('msg-uid-2', 10)).toBe(true)
      expect(ctrl.findMessage('msg-uid-2')?.voiceTranscript).toBe('合成语音转写结果')
      expect(ctrl.store.getSnapshot().digest?.items[0]?.message.voiceTranscript).toBe('合成语音转写结果')

      // MP3 preview allowed, transcription refused
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0, 0, 0])
      remote.attach.mockResolvedValueOnce({ ok: true, value: { id: 11, name: 'clip.mp3', mime: 'audio/mpeg' } })
      expect((await ctrl.attachMedia('msg-uid-2', new File([mp3Bytes], 'clip.mp3', { type: 'audio/mpeg' }))).ok).toBe(true)
      expect(await ctrl.transcribeMedia('msg-uid-2', 11)).toBe(false)

      // Short (< 12 bytes) rejected
      const tooShort = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'tiny.png', { type: 'image/png' })
      expect(await ctrl.attachMedia('msg-uid-2', tooShort)).toEqual({ ok: false, reason: 'type' })

      const validPng = new File([PNG_BYTES], 'shot.png', { type: 'image/png' })
      await ctrl.attachMedia('msg-uid-2', validPng)
      expect(await ctrl.previewMedia({ id: 10, name: 'shot.png', mime: 'image/png' })).toBe(true)
    } finally {
      ctrl.dispose()
      expect(revokeUrl).toHaveBeenCalledTimes(2)
    }
  })

  it('paginates conversations, refreshes kept selection timeline, and invalidates stale data on filter change', async () => {
    const remote = fakeRemote()
    const firstPage = Array.from({ length: 50 }, (_, idx) => makeConv({ uid: `c-${idx}`, name: `会话 ${idx}` }))
    const secondPage = [makeConv({ uid: 'c-50', name: '会话 50' })]
    remote.listConversations
      .mockResolvedValueOnce({ ok: true, value: firstPage })
      .mockResolvedValueOnce({ ok: true, value: secondPage })
      .mockResolvedValueOnce({ ok: true, value: firstPage })
      .mockResolvedValueOnce({ ok: true, value: [makeConv({ uid: 'c-0', name: '会话 0' })] })
    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      await ctrl.loadConversations()
      expect(remote.listConversations).toHaveBeenLastCalledWith({ offset: 0, limit: 50 })
      expect(ctrl.store.getSnapshot().conversations).toHaveLength(50)
      expect(ctrl.store.getSnapshot().conversationsHasMore).toBe(true)
      expect(remote.getMessages).toHaveBeenCalledTimes(1)

      await ctrl.loadConversations(undefined, true)
      expect(remote.listConversations).toHaveBeenLastCalledWith({ offset: 50, limit: 50 })
      expect(ctrl.store.getSnapshot().conversations).toHaveLength(51)
      expect(ctrl.store.getSnapshot().conversationsHasMore).toBe(false)

      // Refresh keeping selected conversation reloads timeline
      await ctrl.loadConversations()
      expect(remote.getMessages).toHaveBeenCalledTimes(2)

      // Populate search/context/digest, then change filter and verify invalidation
      await ctrl.openContext('msg-uid-1')
      await ctrl.search('第二条')
      await ctrl.generateDigest('today')
      const staleSearch = Promise.withResolvers<{ ok: true; value: Message[] }>()
      remote.searchMessages.mockReturnValueOnce(staleSearch.promise)
      const pendingSearch = ctrl.search('过期查询')

      await ctrl.updateFilter({ source: 'wecom' })
      staleSearch.resolve({ ok: true, value: [makeMsg({ uid: 'stale-msg' })] })
      await pendingSearch

      const snap = ctrl.store.getSnapshot()
      expect(snap.contextTargetUid).toBeNull()
      expect(snap.contextMessages).toEqual([])
      expect(snap.searchStatus).toBe('idle')
      expect(snap.searchResults).toEqual([])
      expect(snap.digestStatus).toBe('idle')
      expect(snap.digest).toBeNull()
      expect(remote.getMessages).toHaveBeenLastCalledWith({
        source: 'wecom',
        convUid: 'c-0',
        offset: 0,
        limit: 30,
      })
    } finally {
      ctrl.dispose()
    }
  })

  it('deduplicates paged messages and clears stale context on loading and errors', async () => {
    const remote = fakeRemote()
    const first = makeMsg({ uid: 'm-1', text: 'first' })
    const second = makeMsg({ uid: 'm-2', text: 'second' })
    remote.getMessages
      .mockResolvedValueOnce({ ok: true, value: [first, second] })
      .mockResolvedValueOnce({ ok: true, value: [second, makeMsg({ uid: 'm-3', text: 'third' })] })
    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      await ctrl.loadMessages('conv-uid-1', false)
      await ctrl.loadMessages('conv-uid-1', true)
      expect(ctrl.store.getSnapshot().messages.map(m => m.uid)).toEqual(['m-1', 'm-2', 'm-3'])

      await ctrl.openContext('m-1')
      expect(ctrl.store.getSnapshot().contextMessages).toHaveLength(2)

      remote.getContext.mockResolvedValueOnce({
        ok: false,
        error: new RemoteError('gateway/internal', 'Context failed', {}),
      })
      await ctrl.openContext('m-2')
      expect(ctrl.store.getSnapshot().contextStatus).toBe('error')
      expect(ctrl.store.getSnapshot().contextMessages).toEqual([])
    } finally {
      ctrl.dispose()
    }
  })

  it('keeps timeline, selection, context, and draft consistent across threads and drops delayed replies', async () => {
    const familyConv = makeConv({ uid: 'conv-family', name: '家庭群' })
    const designConv = makeConv({ uid: 'conv-design', name: '产品设计组' })
    const familyMsg = makeMsg({ uid: 'fam-1', convUid: 'conv-family', convName: '家庭群', text: '周末聚餐' })
    const designMsg1 = makeMsg({ uid: 'des-1', convUid: 'conv-design', convName: '产品设计组', timestamp: 1735689600, text: '原型评审' })
    const designMsg2 = makeMsg({ uid: 'des-2', convUid: 'conv-design', convName: '产品设计组', timestamp: 1735689900, text: '确认交互稿' })
    const remote = fakeRemote()
    remote.listConversations.mockResolvedValue({ ok: true, value: [familyConv, designConv] })
    remote.getMessages.mockImplementation(async filter => ({
      ok: true,
      value: filter.convUid === 'conv-design' ? [designMsg2, designMsg1] : [familyMsg],
    }))
    remote.searchMessages.mockResolvedValue({ ok: true, value: [designMsg1] })
    remote.getContext.mockImplementation(async uid => ({
      ok: true,
      value: uid === 'des-1' ? [designMsg1, designMsg2] : [familyMsg],
    }))

    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      // 1) Open 家庭群, search 产品设计组, openContext, switch back to conversations
      await ctrl.loadConversations()
      expect(ctrl.store.getSnapshot().selectedConvUid).toBe('conv-family')
      expect(ctrl.store.getSnapshot().messages.map(m => m.uid)).toEqual(['fam-1'])

      await ctrl.search('原型')
      await ctrl.openContext('des-1')
      ctrl.setTab('conversations')

      const afterContext = ctrl.store.getSnapshot()
      expect(afterContext.selectedConvUid).toBe('conv-design')
      expect(afterContext.messages.map(m => m.uid)).toEqual(['des-2', 'des-1'])
      expect(afterContext.selectedMessageUid).toBe('des-1')
      expect(afterContext.contextMessages.map(m => m.uid)).toEqual(['des-1', 'des-2'])
      expect(afterContext.draftText).toContain('conv-design')
      expect(afterContext.draftText).toContain('des-1')

      // 2) Cross-thread selectMessage clears stale context and syncs timeline
      ctrl.selectMessage(familyMsg)
      await vi.waitFor(() => {
        expect(ctrl.store.getSnapshot().messages.map(m => m.uid)).toEqual(['fam-1'])
      })
      expect(ctrl.store.getSnapshot().selectedConvUid).toBe('conv-family')
      expect(ctrl.store.getSnapshot().selectedMessageUid).toBe('fam-1')
      expect(ctrl.store.getSnapshot().contextTargetUid).toBeNull()
      expect(ctrl.store.getSnapshot().contextMessages).toEqual([])
      expect(ctrl.store.getSnapshot().draftText).toContain('conv-family')

      // 3) Delayed openContext + getMessages replies from 产品设计组 are discarded after switching back to 家庭群
      const delayedCtx = Promise.withResolvers<{ ok: true; value: Message[] }>()
      const delayedMsgs = Promise.withResolvers<{ ok: true; value: Message[] }>()
      remote.getContext.mockReturnValueOnce(delayedCtx.promise)
      remote.getMessages.mockReturnValueOnce(delayedMsgs.promise)
      const pendingCtx = ctrl.openContext('des-1')

      await ctrl.selectConversation(familyConv)
      delayedCtx.resolve({ ok: true, value: [designMsg1, designMsg2] })
      delayedMsgs.resolve({ ok: true, value: [designMsg2, designMsg1] })
      await pendingCtx

      const afterSwitch = ctrl.store.getSnapshot()
      expect(afterSwitch.selectedConvUid).toBe('conv-family')
      expect(afterSwitch.messages.map(m => m.uid)).toEqual(['fam-1'])
      expect(afterSwitch.contextTargetUid).toBeNull()
      expect(afterSwitch.contextMessages).toEqual([])
      expect(afterSwitch.draftText).toContain('conv-family')

      // 4) Uncached pending getContext (e.g. from evidence pin) is invalidated by clicking the already-selected conversation
      const uncachedCtx1 = Promise.withResolvers<{ ok: true; value: Message[] }>()
      remote.getContext.mockReturnValueOnce(uncachedCtx1.promise)
      const pendingUncached1 = ctrl.openContext('uncached-pin-1')
      expect(ctrl.store.getSnapshot().contextStatus).toBe('loading')
      await ctrl.selectConversation(familyConv)
      uncachedCtx1.resolve({ ok: true, value: [makeMsg({ uid: 'uncached-pin-1', convUid: 'conv-design', convName: '产品设计组' })] })
      await pendingUncached1
      expect(ctrl.store.getSnapshot().selectedConvUid).toBe('conv-family')
      expect(ctrl.store.getSnapshot().contextTargetUid).toBeNull()
      expect(ctrl.store.getSnapshot().contextStatus).toBe('idle')
      expect(ctrl.store.getSnapshot().contextMessages).toEqual([])

      // 5) Uncached pending getContext is invalidated by clicking another message in the current thread
      const uncachedCtx2 = Promise.withResolvers<{ ok: true; value: Message[] }>()
      remote.getContext.mockReturnValueOnce(uncachedCtx2.promise)
      const pendingUncached2 = ctrl.openContext('uncached-pin-2')
      expect(ctrl.store.getSnapshot().contextStatus).toBe('loading')
      ctrl.selectMessage(familyMsg)
      uncachedCtx2.resolve({ ok: true, value: [makeMsg({ uid: 'uncached-pin-2', convUid: 'conv-design', convName: '产品设计组' })] })
      await pendingUncached2
      expect(ctrl.store.getSnapshot().selectedConvUid).toBe('conv-family')
      expect(ctrl.store.getSnapshot().selectedMessageUid).toBe('fam-1')
      expect(ctrl.store.getSnapshot().contextTargetUid).toBeNull()
      expect(ctrl.store.getSnapshot().contextStatus).toBe('idle')
      expect(ctrl.store.getSnapshot().contextMessages).toEqual([])
    } finally {
      ctrl.dispose()
    }
  })

  it('loads collector status, local threads and keeps the selection across reloads', async () => {
    const remote = fakeRemote()
    const collector = fakeCollector()
    const ctrl = new WorkbenchController(remote, collector)
    try {
      await ctrl.loadCollectorStatus()
      expect(ctrl.store.getSnapshot()).toMatchObject({ collectorStatus: 'ready', localAccount: 'wxid_local', collector: { wechat: { running: 1 } } })
      ctrl.setCollectSource('wecom')
      expect(ctrl.store.getSnapshot()).toMatchObject({ collectSource: 'wecom', localAccount: '1688000000000001', localConversations: [] })
      await ctrl.loadLocalConversations()
      expect(collector.listLocal).toHaveBeenLastCalledWith('1688000000000001', 'wecom', expect.any(AbortSignal))
      ctrl.setCollectSource('wechat')
      await ctrl.loadLocalConversations()
      expect(collector.listLocal).toHaveBeenCalledWith('wxid_local', 'wechat', expect.any(AbortSignal))
      expect(ctrl.store.getSnapshot().localStatus).toBe('ready')
      expect(ctrl.store.getSnapshot().collectProgress.log.map(line => line.key)).toEqual(['collect.phaseList', 'collect.decryptProgress'])
      expect(ctrl.store.getSnapshot().localConversations[0]).toMatchObject({ user: 'group@chatroom', rows: 600 })
      ctrl.toggleLocal('group@chatroom')
      ctrl.setLocalSelected(['group@chatroom', 'peer'])
      ctrl.setLocalQuery('项目')
      expect(ctrl.store.getSnapshot().localQuery).toBe('项目')
      await ctrl.loadLocalConversations()
      expect(ctrl.store.getSnapshot().localSelected).toEqual(['group@chatroom', 'peer'])
    } finally { ctrl.dispose() }
  })

  it('streams collection frames into progress and refreshes the archive afterwards', async () => {
    const remote = fakeRemote()
    const collector = fakeCollector()
    const ctrl = new WorkbenchController(remote, collector)
    try {
      const final = await ctrl.collectLocal('wxid_local', ['group@chatroom'])
      expect(collector.collectLocal).toHaveBeenCalledWith({ accountId: 'wxid_local', conversations: ['group@chatroom'], source: 'wechat', withMedia: true }, expect.any(AbortSignal))
      expect(final).toMatchObject({ status: 'done', done: 1, skipped: 1, messages: 600, added: 590, unchanged: 10 })
      expect(final.log.map(line => line.key)).toEqual(['collect.phaseExport', 'collect.logIngested', 'collect.logSkipped'])
      expect(remote.overview).toHaveBeenCalled()
      const keys = await ctrl.acquireKeys()
      expect(keys.status).toBe('done')
      expect(keys.log.map(line => line.key)).toEqual(['collect.phaseLaunch', 'collect.phaseScan', 'collect.scanProgress'])
    } finally { ctrl.dispose() }
  })

  it('reports classified collector failures and cancellation', async () => {
    const remote = fakeRemote()
    const failing = fakeCollector({
      acquireKeys: async function* () {
        yield { type: 'phase' as const, phase: 'launch' as const }
        throw new RemoteError('wxchat-collector/wechat-running', 'Quit WeChat', {})
      },
    })
    const ctrl = new WorkbenchController(remote, failing)
    try {
      const final = await ctrl.acquireKeys()
      expect(final).toMatchObject({ status: 'error', error: 'wxchat-collector/wechat-running' })
    } finally { ctrl.dispose() }
    const slow = fakeCollector({
      collectLocal: (_request, signal) => (async function* () {
        yield { type: 'phase' as const, phase: 'export' as const, total: 1 }
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
        })
        yield { type: 'done' as const, conversations: 1, skipped: 0, messages: 1 }
      })(),
    })
    const ctrl2 = new WorkbenchController(remote, slow)
    const pending = ctrl2.collectLocal('wxid_local', [])
    await new Promise(resolve => setTimeout(resolve, 0))
    ctrl2.cancelCollect()
    const final = await pending
    expect(final.status).toBe('cancelled')
    ctrl2.dispose()
  })

  it('opens, loads and closes a thread analysis', async () => {
    const remote = fakeRemote()
    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      await ctrl.analyze('conv-analysis')
      expect(remote.analyze).toHaveBeenCalledWith({ convUid: 'conv-analysis' })
      expect(ctrl.store.getSnapshot()).toMatchObject({ analysisConvUid: 'conv-analysis', analysisStatus: 'ready', analysis: { messages: 2 } })
      await ctrl.analyze(null)
      expect(ctrl.store.getSnapshot()).toMatchObject({ analysisConvUid: null, analysisStatus: 'idle', analysis: null })
    } finally { ctrl.dispose() }
  })

  it('surfaces RPC errors cleanly', async () => {
    const remote = fakeRemote()
    remote.overview.mockResolvedValueOnce({
      ok: false,
      error: new RemoteError('gateway/internal', 'Store offline', {}),
    })
    const ctrl = new WorkbenchController(remote, fakeCollector())
    try {
      await ctrl.loadOverview()
      expect(ctrl.store.getSnapshot().overviewStatus).toBe('error')
      expect(ctrl.store.getSnapshot().overviewError).toBe('Store offline')
    } finally {
      ctrl.dispose()
    }
  })
})
