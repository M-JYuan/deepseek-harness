/** Browser entry of the branded 微信AI工作台 plugin. */
import type { Context } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-wxchat-api/remote'
import collectorRemote from '@deepseek-ai/dsh-wxchat-collector/remote'
import { mountWxchatWorkbench } from './mount.ts'

export { inject, PANEL_ID } from './mount.ts'
export type { WxchatWorkbenchKey } from './locales.ts'
export type { EvidenceTabInjected, EvidenceTabProps } from './EvidenceTab.tsx'
export type { WorkbenchPageInjected, WorkbenchPageProps } from './WorkbenchPage.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Branded WeChat AI Workbench product copy. */
    'wxchat.workbench': import('./locales.ts').WxchatWorkbenchKey
  }
}

/**
 * Mount the `wxchat` and `wxchatCollector` Remote namespaces and all workbench UI slots.
 * @param ctx - Browser plugin context.
 * @returns disposer joining UI withdrawal and Remote unmount.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountWxchatWorkbench(ctx, remote, collectorRemote)
}
