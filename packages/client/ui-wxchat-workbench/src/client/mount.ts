/**
 * Mounts the `wxchat` Remote contribution once, owns sidebar branding slots, registers the
 * `wxchat-workbench` main panel and right-sidebar evidence tab, and selects the workbench
 * on fresh home loads without stealing deep-linked sessions.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-wxchat-api/remote'
import type {} from '@deepseek-ai/dsh-wxchat-collector/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { WxchatBrandMark, WxchatBrandName, WxchatPanelIcon } from './Brand.tsx'
import { isDeepLinkedSessionUrl } from './draft.ts'
import {
  EvidenceTab,
  EvidenceTabTitle,
  WXCHAT_EVIDENCE_TAB_ID,
  wxchatEvidenceTabDefinition,
  type EvidenceTabInjected,
} from './EvidenceTab.tsx'
import { en, NS, zh } from './locales.ts'
import { WorkbenchController } from './store.ts'
import { WorkbenchPage, type WorkbenchPageInjected } from './WorkbenchPage.tsx'

/** Services required before mounting the generated `wxchat` Remote contribution. */
export const inject = ['remote', 'slots', 'locale']

/** Services required after `remote:wxchat` and `remote:wxchatCollector` are mounted. */
export const PAGE_INJECT = [
  'remote:wxchat', 'remote:wxchatCollector', 'slots', 'locale', 'layout', 'uiWorkspace', 'sidebarRightTabs', 'sidebarRight',
]

/** Identity shared by `sidebar.panellist` and `main`. */
export const PANEL_ID = 'wxchat-workbench' as MainPanelId

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-wxchat-workbench: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new WorkbenchController(ctx.remote.wxchat, ctx.remote.wxchatCollector)

  ctx.effect(() => () => { controller.dispose() }, 'ui-wxchat-workbench: controller')
  ctx.effect(() => ctx.sidebarRightTabs.register(wxchatEvidenceTabDefinition(t)), 'ui-wxchat-workbench: evidence tab type')
  ctx.effect(() => ctx.on('connection/reset', () => {
    void controller.refreshAll()
  }), 'ui-wxchat-workbench: reset refresh')

  const sendDraft = (prompt: string, mode: 'append' | 'replace'): void => {
    ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: mode })
  }

  if (process.env.DSH_CLIENT_BUILD_PROFILE !== 'official') {
    ctx.slots.inject('sidebar.brand.mark', () =>
      ctx.slots.inject('sidebar.brand.name', function* () {
        yield ctx.slots.register({ name: 'sidebar.brand.mark' }, WxchatBrandMark)
        yield ctx.slots.register({ name: 'sidebar.brand.name', locale: NS }, WxchatBrandName)
      }))
  }

  let autoSelected = false
  ctx.slots.inject('main', function* () {
    yield ctx.slots.register({
      name: 'main',
      key: PANEL_ID,
      locale: NS,
      inject: (): WorkbenchPageInjected => ({
        controller,
        hooks: { workbench: controller.store },
        onSendDraft: sendDraft,
      }),
    }, WorkbenchPage)

    if (!autoSelected) {
      autoSelected = true
      const activePanel = ctx.layout.panelInfo.getSnapshot().activePanelId
      const sessionMounted = ctx.sidebarRight.mounted.getSnapshot() !== undefined
      if (activePanel === null && !sessionMounted && !isDeepLinkedSessionUrl()) {
        ctx.layout.selectPanel(PANEL_ID)
      }
    }
  })

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 0,
    locale: NS,
    label: () => t('panel.label'),
  }, WxchatPanelIcon))

  const evidenceInject: EvidenceTabInjected = {
    hooks: { workbench: controller.store },
    onUnpin: (uid) => { controller.unpinEvidence(uid) },
    onClear: () => { controller.clearEvidence() },
    onJumpToContext: (uid) => {
      ctx.layout.selectPanel(PANEL_ID)
      controller.setTab('conversations')
      void controller.openContext(uid)
    },
    onBuildDraft: () => {
      controller.regenerateDraft(true)
      ctx.layout.selectPanel(PANEL_ID)
    },
    onOpenWorkbench: () => {
      ctx.layout.selectPanel(PANEL_ID)
    },
  }

  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: WXCHAT_EVIDENCE_TAB_ID,
    locale: NS,
    inject: () => evidenceInject,
  }, EvidenceTab))

  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: WXCHAT_EVIDENCE_TAB_ID,
    locale: NS,
    inject: () => ({ hooks: evidenceInject.hooks }),
  }, EvidenceTabTitle))
}

/**
 * Mount the `wxchat` and `wxchatCollector` Remote contributions once, then register UI surfaces;
 * withdraw surfaces before unmounting the Remotes.
 * @param ctx - Client plugin context.
 * @param contribution - generated `@deepseek-ai/dsh-wxchat-api/remote` contribution.
 * @param collector - generated `@deepseek-ai/dsh-wxchat-collector/remote` contribution.
 * @returns disposer that tears down UI surfaces before unmounting the Remotes.
 */
export async function mountWxchatWorkbench(
  ctx: Context,
  contribution: TypertRemoteContribution,
  collector: TypertRemoteContribution,
): Promise<() => Promise<void>> {
  const connection = ctx.get('connection')
  if (connection !== undefined && !connection.isLoopback) {
    return async () => {}
  }
  const unmountRemote = await ctx.remote.$mount(contribution)
  let unmountCollector: () => Promise<void>
  try {
    unmountCollector = await ctx.remote.$mount(collector)
  } catch (error) {
    await unmountRemote()
    throw error
  }
  const ui = ctx.inject(PAGE_INJECT, registerUi)
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await unmountCollector()
    await unmountRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await unmountCollector()
    await unmountRemote()
  }
}
