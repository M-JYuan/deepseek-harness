// @vitest-environment jsdom
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { WxchatCollectorRemote } from '../src/client/types.ts'
import { apply as hostApply } from '../src/index.ts'
import { WXCHAT_EVIDENCE_TAB_ID, WXCHAT_EVIDENCE_TAB_KIND } from '../src/client/EvidenceTab.tsx'
import { inject, mountWxchatWorkbench, PANEL_ID } from '../src/client/mount.ts'

const contribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-wxchat-api', descriptors: [] }
const collectorContribution: TypertRemoteContribution = { package: '@deepseek-ai/dsh-wxchat-collector', descriptors: [] }

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function createBench(options: { activePanelId?: string | null; mountedSession?: string | undefined; isLoopback?: boolean } = {}) {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  const mountSpy = vi.fn()
  const selectPanel = vi.fn()
  const startSession = vi.fn()
  const openTab = vi.fn()
  const registerTab = vi.fn(() => () => {})

  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(value: TypertRemoteContribution) {
      mountSpy(value)
      if (value === collectorContribution) {
        const collectorFace: WxchatCollectorRemote = {
          status: async () => ({ ok: true, value: { python: '3.12.0', platform: 'linux', wechat: { installed: true, running: 0 }, accounts: [], keys: { databases: 0, keyed: 0, messageDatabases: 0, messageKeyed: 0, missing: [] }, wxkit: null, home: '', mirror: '', wecom: { installed: false, running: 0, mirror: '', accounts: [] } } }),
          listLocal: async function* () { yield { type: 'conversations' as const, conversations: [] } },
          acquireKeys: async function* () {},
          collectLocal: async function* () {},
          exportLocal: async function* () { yield { type: 'exported' as const, outDir: '/tmp' } },
          exportRoot: async () => ({ ok: true, value: { root: '/tmp' } }),
          deleteThreads: async () => ({ ok: true, value: { removed: 0 } }),
        }
        const withdrawCollector: () => void = ctx.provide('remote:wxchatCollector', collectorFace as never)
        return async () => { withdrawCollector(); await unmount() }
      }
      expect(value).toBe(contribution)
      const withdraw = ctx.provide('remote:wxchat', {
        overview: async () => ({
          ok: true,
          value: { accounts: [], messages: 0, conversations: 0, media: 0, transcribed: 0, aiEnabled: false, speechReady: false },
        }),
        importBatch: async () => ({ ok: true, value: { added: 0, updated: 0, unchanged: 0, rejected: 0 } }),
        listConversations: async () => ({ ok: true, value: [] }),
        getMessages: async () => ({ ok: true, value: [] }),
        searchMessages: async () => ({ ok: true, value: [] }),
        getContext: async () => ({ ok: true, value: [] }),
        digest: async () => ({ ok: true, value: { total: 0, conversations: [], items: [] } }),
        setAiEnabled: async (enabled: boolean) => ({ ok: true, value: enabled }),
        attach: async () => ({ ok: true, value: { id: 1, name: 'a.png', mime: 'image/png' } }),
        media: async () => ({ ok: true, value: { bytes: new Uint8Array() } }),
        transcribe: async () => ({ ok: true, value: '' }),
        scheduleDigest: async () => ({ ok: true, value: 'sched-1' }),
      } as never)
      return async () => { withdraw(); await unmount() }
    }
  }
  new TestRemote()
  if (options.isLoopback !== undefined) {
    ctx.provide('connection', { isLoopback: options.isLoopback } as never)
  }
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('layout', {
    panelInfo: { getSnapshot: () => ({ activePanelId: options.activePanelId ?? null }), subscribe: () => () => {} },
    selectPanel,
  } as never)
  ctx.provide('uiWorkspace', { startSession } as never)
  ctx.provide('sidebarRightTabs', { register: registerTab } as never)
  ctx.provide('sidebarRight', {
    mounted: { getSnapshot: () => options.mountedSession, subscribe: () => () => {} },
    openTab,
  } as never)

  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: {
      'sidebar.brand.mark': { kind: 'single', scope: 'root' },
      'sidebar.brand.name': { kind: 'single', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.right.pane.tab': { kind: 'keyed', scope: 'root' },
      'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'root' },
    },
  } as never, () => null)

  return { ctx, mountSpy, unmount, selectPanel, startSession, registerTab, openTab }
}

const SLOTS = [
  'sidebar.brand.mark',
  'sidebar.brand.name',
  'sidebar.panellist',
  'main',
  'sidebar.right.pane.tab',
  'sidebar.right.pane.tab.title',
] as const

describe('wxchat workbench plugin mount', () => {
  it('keeps the host entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('mounts both Remotes once, registers branding, panel, main, evidence tab, selects on fresh home, and withdraws cleanly', async () => {
    const b = await createBench({ activePanelId: null, mountedSession: undefined })
    try {
      const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountWxchatWorkbench(ctx, contribution, collectorContribution) })
      await fiber
      for (const slot of SLOTS) expect(b.ctx.slots.entries(slot)).toHaveLength(1)
      expect(b.ctx.slots.entries('main')[0]?.options.key).toBe(PANEL_ID)
      expect(b.ctx.slots.entries('sidebar.panellist')[0]?.options.id).toBe(PANEL_ID)
      expect(b.ctx.slots.entries('sidebar.right.pane.tab')[0]?.options.key).toBe(WXCHAT_EVIDENCE_TAB_ID)
      const guide: unknown = expect.arrayContaining([expect.objectContaining({ id: 'wxchat-evidence' })])
      expect(b.registerTab).toHaveBeenCalledWith(expect.objectContaining({
        kind: WXCHAT_EVIDENCE_TAB_KIND,
        guide,
      }))
      expect(b.selectPanel).toHaveBeenCalledOnce()
      expect(b.selectPanel).toHaveBeenCalledWith(PANEL_ID)

      await fiber.dispose()
      for (const slot of SLOTS) expect(b.ctx.slots.entries(slot)).toHaveLength(0)
      expect(b.unmount).toHaveBeenCalledTimes(2)
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('does not steal deep-linked sessions or active mounted sessions', async () => {
    window.history.replaceState(null, '', '/?session=deep-123')
    const deep = await createBench({ activePanelId: null, mountedSession: undefined })
    try {
      const dispose = await mountWxchatWorkbench(deep.ctx, contribution, collectorContribution)
      expect(deep.selectPanel).not.toHaveBeenCalled()
      await dispose()
    } finally {
      await deep.ctx.fiber.dispose()
    }

    window.history.replaceState(null, '', '/')
    const active = await createBench({ activePanelId: null, mountedSession: 'sess-1' })
    try {
      const dispose = await mountWxchatWorkbench(active.ctx, contribution, collectorContribution)
      expect(active.selectPanel).not.toHaveBeenCalled()
      await dispose()
    } finally {
      await active.ctx.fiber.dispose()
    }
  })

  it('skips sidebar brand slots in official builds to avoid duplicating ui-brand-official', async () => {
    vi.stubEnv('DSH_CLIENT_BUILD_PROFILE', 'official')
    const official = await createBench({ isLoopback: true })
    try {
      const dispose = await mountWxchatWorkbench(official.ctx, contribution, collectorContribution)
      expect(official.ctx.slots.entries('sidebar.brand.mark')).toHaveLength(0)
      expect(official.ctx.slots.entries('sidebar.brand.name')).toHaveLength(0)
      expect(official.ctx.slots.entries('main')).toHaveLength(1)
      expect(official.ctx.slots.entries('sidebar.panellist')).toHaveLength(1)
      await dispose()
    } finally {
      await official.ctx.fiber.dispose()
    }
  })

  it('gates activation when connection.isLoopback is false', async () => {
    const remotePeer = await createBench({ isLoopback: false })
    try {
      const dispose = await mountWxchatWorkbench(remotePeer.ctx, contribution, collectorContribution)
      expect(remotePeer.mountSpy).not.toHaveBeenCalled()
      for (const slot of SLOTS) expect(remotePeer.ctx.slots.entries(slot)).toHaveLength(0)
      await dispose()
      expect(remotePeer.unmount).not.toHaveBeenCalled()
    } finally {
      await remotePeer.ctx.fiber.dispose()
    }
  })

  it('rolls back Remote if slot registration throws', async () => {
    const b = await createBench()
    vi.spyOn(b.ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('boom') })
    try {
      await expect(mountWxchatWorkbench(b.ctx, contribution, collectorContribution)).rejects.toThrow('boom')
      expect(b.unmount).toHaveBeenCalledTimes(2)
    } finally {
      await b.ctx.fiber.dispose()
    }
  })
})
