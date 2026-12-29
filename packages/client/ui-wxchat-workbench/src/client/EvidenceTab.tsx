/**
 * Right-sidebar evidence tab displaying pinned citation cards and reference-only draft actions.
 */
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formatUnixSeconds } from './draft.ts'
import type { WorkbenchState } from './types.ts'
import css from './WorkbenchPage.module.css'

/** Unique tab provider id shared by body and title registrations. */
export const WXCHAT_EVIDENCE_TAB_ID = '@deepseek-ai/dsh-client-ui-wxchat-workbench/evidence'

/** Tab kind registered in `sidebarRightTabs`. */
export const WXCHAT_EVIDENCE_TAB_KIND = 'wxchatEvidence'

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap {
    /** Pinned citation evidence shared with the workbench panel. */
    wxchatEvidence: { readonly source?: 'workbench' }
  }
}

/** Shared injected face for the right-sidebar evidence tab and title. */
export interface EvidenceTabInjected {
  readonly hooks: { readonly workbench: HostObservable<WorkbenchState> }
  readonly onUnpin: (uid: string) => void
  readonly onClear: () => void
  readonly onJumpToContext: (uid: string) => void
  readonly onBuildDraft: () => void
  readonly onOpenWorkbench: () => void
}

/** Registry definition for the evidence tab type. */
export function wxchatEvidenceTabDefinition(t: TranslateNS<'wxchat.workbench'>): SidebarRightTabDefinition {
  return {
    id: WXCHAT_EVIDENCE_TAB_ID,
    kind: WXCHAT_EVIDENCE_TAB_KIND,
    priority: 'builtin',
    title: () => t('evidence.tabTitle'),
    guide: [{
      id: 'wxchat-evidence',
      order: 80,
      title: () => t('evidence.tabTitle'),
      description: () => t('evidence.guideDesc'),
    }],
  }
}

/** Tab chip title showing pinned citation count. */
export function EvidenceTabTitle({ useWorkbench, t }: PropsRuntime<'sidebar.right.pane.tab.title'>
  & PropsLocale<'wxchat.workbench'>
  & InjectFace<Pick<EvidenceTabInjected, 'hooks'>>): ReactNode {
  const count = useWorkbench(snapshot => snapshot.evidence.length)
  return (
    <>
      <span className={css.tabTitleIcon} aria-hidden="true">●</span>
      {count > 0 ? `${t('evidence.tabTitle')} (${count})` : t('evidence.tabTitle')}
    </>
  )
}

/** Props for the right-sidebar evidence tab body. */
export type EvidenceTabProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<'wxchat.workbench'>
  & InjectFace<EvidenceTabInjected>

/** Render pinned citation cards with context jump and reference-only draft actions. */
export function EvidenceTab({
  useWorkbench, onUnpin, onClear, onJumpToContext, onBuildDraft, onOpenWorkbench, t,
}: EvidenceTabProps): ReactNode {
  const evidence = useWorkbench(snapshot => snapshot.evidence)
  return (
    <section className={css.evidenceRoot} aria-label={t('evidence.heading')}>
      <div className={css.cardTitle}>
        <span>{t('evidence.heading')}</span>
        <span className={css.paneHint}>{t('evidence.count', { count: evidence.length })}</span>
      </div>
      <div className={css.rowActions}>
        <Button variant="primary" size="sm" onClick={onBuildDraft}>
          {t('evidence.buildDraft')}
        </Button>
        <Button variant="outline" size="sm" onClick={onOpenWorkbench}>
          {t('evidence.openWorkbench')}
        </Button>
        {evidence.length > 0 && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            {t('evidence.clear')}
          </Button>
        )}
      </div>

      {evidence.length === 0
        ? (
          <div className={css.stateBox}>
            <p className={css.mutedText}>{t('evidence.empty')}</p>
          </div>
        )
        : evidence.map(pin => (
          <article key={pin.uid} className={css.evidenceCard}>
            <div className={css.messageHead}>
              <span className={css.messageSender}>
                <span className={pin.source === 'wecom' ? `${css.sourceBadge} ${css.sourceBadgeWecom}` : css.sourceBadge}>
                  {pin.source === 'wecom' ? t('filter.sourceWecom') : t('filter.sourceWechat')}
                </span>
                <span>{pin.convName}</span>
              </span>
              <span className={css.messageTime}>{formatUnixSeconds(pin.timestamp)}</span>
            </div>
            <div className={css.refLine}>
              <span>{pin.accountId} · {pin.uid}</span>
            </div>
            <div className={css.rowActions}>
              <button type="button" className={css.microButton} onClick={() => { onJumpToContext(pin.uid) }}>
                {t('evidence.jump')}
              </button>
              <button type="button" className={css.microButton} onClick={() => { onUnpin(pin.uid) }}>
                {t('evidence.remove')}
              </button>
            </div>
          </article>
        ))}
    </section>
  )
}
