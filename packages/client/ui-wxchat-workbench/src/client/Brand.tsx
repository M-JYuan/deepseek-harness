/**
 * Original branded artwork for 微信AI工作台.
 * Uses subtle chat-bubble geometry with a spark accent in teal/emerald tokens
 * rather than DeepSeek's official whale mark.
 */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import css from './WorkbenchPage.module.css'

/** Square chat-and-spark brand glyph rendered in the sidebar header and collapsed rail. */
export function WxchatBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={css.brandMarkSvg}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="20" height="20" rx="6" className={css.brandMarkBg} />
      <path
        d="M7.2 8.4C7.2 7.295 8.095 6.4 9.2 6.4H14.8C15.905 6.4 16.8 7.295 16.8 8.4V12.6C16.8 13.705 15.905 14.6 14.8 14.6H11.4L8.2 17.2V14.6H9.2C8.095 14.6 7.2 13.705 7.2 12.6V8.4Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        className={css.brandMarkStroke}
      />
      <circle cx="10.2" cy="10.5" r="0.95" className={css.brandMarkDot} />
      <circle cx="13.8" cy="10.5" r="0.95" className={css.brandMarkDot} />
      <path
        d="M17.2 5.2L17.65 6.55L19 7L17.65 7.45L17.2 8.8L16.75 7.45L15.4 7L16.75 6.55L17.2 5.2Z"
        className={css.brandMarkSpark}
      />
    </svg>
  )
}

/** Brand wordmark rendered beside the expanded sidebar mark. */
export function WxchatBrandName({ t }: PropsLocale<'wxchat.workbench'>) {
  return (
    <span className={css.brandWordmark}>
      <span className={css.brandWordmarkTitle}>{t('brand.name')}</span>
      <span className={css.brandWordmarkDot} aria-hidden="true" />
    </span>
  )
}

/** Sidebar navigation row icon matching the panel list size contract. */
export function WxchatPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4 5.5C4 4.395 4.895 3.5 6 3.5H14C15.105 3.5 16 4.395 16 5.5V11.5C16 12.605 15.105 13.5 14 13.5H9.5L5.5 16.5V13.5H6C4.895 13.5 4 12.605 4 11.5V5.5Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8.5" r="0.9" fill="currentColor" />
      <circle cx="12" cy="8.5" r="0.9" fill="currentColor" />
    </svg>
  )
}
