// @vitest-environment jsdom
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type {} from '../src/client/index.ts'
import { zh } from '../src/client/locales.ts'
import { WxchatBrandMark, WxchatBrandName } from '../src/client/Brand.tsx'
import { WorkbenchController } from '../src/client/store.ts'
import type { Conversation, Digest, Message, Overview, WxchatCollectorRemote, WorkbenchState, WxchatRemote } from '../src/client/types.ts'
import { WorkbenchPage } from '../src/client/WorkbenchPage.tsx'

const t: TranslateNS<'wxchat.workbench'> = (key, vars) => {
  const dict: Record<string, string> = zh
  let text = dict[key] ?? key
  if (vars !== undefined) {
    for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v))
  }
  return text
}

const RIFF_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])

function makeHarness(overrides?: { overview?: Partial<Overview>; conversations?: Conversation[]; messages?: Message[]; digest?: Digest }) {
  const overview: Overview = {
    accounts: [{ source: 'wechat', accountId: 'demo-acct', messages: 2, conversations: 1, lastSyncAt: 1735690000000 }],
    messages: 2,
    conversations: 1,
    media: 0,
    transcribed: 0,
    aiEnabled: false,
    speechReady: true,
    ...overrides?.overview,
  }
  const msgOlder: Message = {
    source: 'wechat',
    accountId: 'demo-acct',
    uid: 'uid-old',
    convUid: 'conv-1',
    convName: '示例项目群',
    senderName: '成员甲',
    isSelf: false,
    timestamp: 1735689600,
    text: '发布清单请确认',
    type: 'text',
    voiceTranscript: '',
    media: [],
  }
  const msgNewer: Message = {
    source: 'wechat',
    accountId: 'demo-acct',
    uid: 'uid-new',
    convUid: 'conv-1',
    convName: '示例项目群',
    senderName: '成员乙',
    isSelf: true,
    timestamp: 1735689900,
    text: 'TODO：下午完成发布回归',
    type: 'text',
    voiceTranscript: '',
    media: [],
  }
  const conversations = overrides?.conversations ?? [{
    source: 'wechat',
    accountId: 'demo-acct',
    uid: 'conv-1',
    name: '示例项目群',
    messageCount: 2,
    lastMessageAt: 1735689900,
    lastPreview: msgNewer.text,
  }]
  const messages = overrides?.messages ?? [msgNewer, msgOlder]
  const digest: Digest = overrides?.digest ?? {
    total: 2,
    conversations,
    items: [{ kind: 'todo', message: msgNewer }],
  }
  const remote: WxchatRemote = {
    overview: vi.fn(async () => ({ ok: true as const, value: overview })),
    importBatch: vi.fn(async () => ({ ok: true as const, value: { added: 2, updated: 0, unchanged: 0, rejected: 0 } })),
    listConversations: vi.fn(async () => ({ ok: true as const, value: conversations })),
    getMessages: vi.fn(async () => ({ ok: true as const, value: messages })),
    searchMessages: vi.fn(async () => ({ ok: true as const, value: [msgOlder] })),
    getContext: vi.fn(async () => ({ ok: true as const, value: [msgOlder, msgNewer] })),
    digest: vi.fn(async () => ({ ok: true as const, value: digest })),
    setAiEnabled: vi.fn(async (enabled: boolean) => ({ ok: true as const, value: enabled })),
    attach: vi.fn(async () => ({ ok: true as const, value: { id: 1, name: 'clip.wav', mime: 'audio/wav' } })),
    media: vi.fn(async () => ({ ok: true as const, value: { bytes: RIFF_BYTES } })),
    transcribe: vi.fn(async () => ({ ok: true as const, value: '语音转写文本' })),
    scheduleDigest: vi.fn(async () => ({ ok: true as const, value: 'sched-99' })),
    analyze: vi.fn(async () => ({ ok: false as const, error: new RemoteError('gateway/internal', 'no analysis', {}) })),
  }
  const collectorRemote: WxchatCollectorRemote = {
    status: async () => ({ ok: true, value: { python: '3.12.0', platform: 'linux', wechat: { installed: true, running: 0 }, accounts: [], keys: { databases: 0, keyed: 0, messageDatabases: 0, messageKeyed: 0, missing: [] }, wxkit: null, home: '', mirror: '', wecom: { installed: false, running: 0, mirror: '', accounts: [] } } }),
    listLocal: async function* () { yield { type: 'conversations' as const, conversations: [] } },
    acquireKeys: async function* () {},
    collectLocal: async function* () {},
    exportLocal: async function* () { yield { type: 'exported' as const, outDir: '/tmp' } },
    exportRoot: async () => ({ ok: true, value: { root: '/tmp' } }),
    deleteThreads: async () => ({ ok: true, value: { removed: 0 } }),
  }
  const controller = new WorkbenchController(remote, collectorRemote)
  const onSendDraft = vi.fn()
  const useWorkbench = <S,>(selector: (snap: WorkbenchState) => S): S =>
    useSyncExternalStore(
      listener => controller.store.subscribe(listener),
      () => selector(controller.store.getSnapshot()),
    )
  return { controller, remote, onSendDraft, useWorkbench }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('WorkbenchPage', () => {
  it('renders original brand glyph and product wordmark', () => {
    const view = render(
      <div>
        <WxchatBrandMark size={24} />
        <WxchatBrandName t={t} />
      </div>,
    )
    expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('24')
    expect(screen.getByText('微信AI工作台')).toBeTruthy()
  })

  it('supports empty state CTA to import, AI consent toggle, context view, search highlighting, digest schedule confirmation, and reference-only draft sending', async () => {
    const h = makeHarness()
    render(
      <WorkbenchPage
        controller={h.controller}
        useWorkbench={h.useWorkbench}
        onSendDraft={h.onSendDraft}
        t={t}
      />,
    )

    await waitFor(() => { expect(screen.getByText('发布清单请确认')).toBeTruthy() })
    expect(screen.getByText(zh['ai.scopeWarning'])).toBeTruthy()

    // Toggle AI consent explicitly
    fireEvent.click(screen.getByRole('switch', { name: zh['ai.toggleLabel'] }))
    await waitFor(() => { expect(h.remote.setAiEnabled).toHaveBeenCalledWith(true) })
    await waitFor(() => { expect(screen.getByText(zh['ai.enabled'])).toBeTruthy() })

    // Jump to chronological context
    fireEvent.click(screen.getAllByRole('button', { name: zh['messages.contextAction'] })[0]!)
    await waitFor(() => { expect(h.remote.getContext).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(screen.getByText(zh['context.heading'])).toBeTruthy() })

    // Search with safe highlight mark
    fireEvent.click(screen.getByRole('button', { name: zh['tab.search'] }))
    fireEvent.change(screen.getByPlaceholderText(zh['search.placeholder']), { target: { value: '发布' } })
    fireEvent.click(screen.getByRole('button', { name: zh['search.submit'] }))
    await waitFor(() => { expect(h.remote.searchMessages).toHaveBeenCalledOnce() })
    await waitFor(() => {
      const marks = document.querySelectorAll('mark')
      expect(marks.length).toBeGreaterThan(0)
      expect(marks[0]?.textContent).toBe('发布')
    })

    // Daily digest evidence & schedule confirmation modal
    fireEvent.click(screen.getByRole('button', { name: zh['tab.digest'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['digest.generate'] }))
    await waitFor(() => { expect(screen.getByText(zh['digest.kindTodo'])).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: zh['digest.scheduleCta'] }))
    await waitFor(() => { expect(screen.getByRole('dialog')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: zh['digest.scheduleConfirm'] }))
    await waitFor(() => { expect(h.remote.scheduleDigest).toHaveBeenCalledOnce() })
    await waitFor(() => { expect(screen.getByText(t('digest.scheduleSuccess', { id: 'sched-99' }))).toBeTruthy() })

    // Draft contains tool names and never leaks raw chat body
    const textarea = screen.getByRole('textbox', { name: zh['draft.heading'] }) as HTMLTextAreaElement
    expect(textarea.value).toContain('wxchat_get_context')
    expect(textarea.value).not.toContain('发布清单请确认')
    fireEvent.click(screen.getByRole('button', { name: zh['draft.send'] }))
    expect(h.onSendDraft).toHaveBeenCalledWith(textarea.value, 'append')

    // Account filter distinguishes WeChat vs WeCom with identical accountId
    const accountSelect = screen.getByRole('combobox', { name: zh['filter.accountAll'] }) as HTMLSelectElement
    expect(Array.from(accountSelect.options).map(opt => opt.value)).toContain(JSON.stringify(['wechat', 'demo-acct']))
    h.controller.dispose()
  })

  it('shows empty state with CTA linking straight to import when no conversations exist', async () => {
    const h = makeHarness({ conversations: [], messages: [], overview: { conversations: 0, messages: 0, accounts: [] } })
    render(
      <WorkbenchPage
        controller={h.controller}
        useWorkbench={h.useWorkbench}
        onSendDraft={h.onSendDraft}
        t={t}
      />,
    )
    await waitFor(() => { expect(screen.getByText(zh['conversations.empty'])).toBeTruthy() })
    expect(screen.getByText(zh['onboarding.title'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['conversations.emptyCta'] }))
    await waitFor(() => { expect(screen.getByText(zh['import.heading'])).toBeTruthy() })
    h.controller.dispose()
  })
})
