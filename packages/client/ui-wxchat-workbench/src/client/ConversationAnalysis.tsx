/**
 * Deterministic thread analysis: counts by sender, type, day and hour, plus the last week of
 * candidate follow-ups. Offers a reference-only prompt that lets a consented model read the
 * same thread through the scoped `wxchat_*` tools.
 */
import { useCallback, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { formatUnixSeconds } from './draft.ts'
import { kindLabelKey } from './labels.ts'
import type { ConversationAnalysis } from './types.ts'
import css from './WorkbenchPage.module.css'

/** Props for the thread analysis panel. */
export interface ConversationAnalysisProps {
  readonly analysis: ConversationAnalysis | null
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error?: string | undefined
  readonly aiEnabled: boolean
  readonly t: TranslateNS<'wxchat.workbench'>
  readonly onClose: () => void
  readonly onAskAi: (prompt: string) => void
}

function bars(values: readonly number[]): ReactNode {
  const max = Math.max(1, ...values)
  return (
    <div className={css.barChart} aria-hidden="true">
      {values.map((value, index) => (
        <span key={index} className={css.barSegment} style={{ height: `${Math.max(4, Math.round(value / max * 100))}%` }} />
      ))}
    </div>
  )
}

/** Render the analysis of the selected thread or its loading and error states. */
export function ConversationAnalysis({ analysis, status, error, aiEnabled, t, onClose, onAskAi }: ConversationAnalysisProps): ReactNode {
  const lastDays = analysis ? analysis.days.slice(-30) : []
  const promptFor = useCallback((): string => t('analysis.prompt', { convUid: analysis?.conversation.uid ?? '', name: analysis?.conversation.name ?? '' }), [analysis, t])
  const handleAskAi = useCallback((): void => { onAskAi(promptFor()) }, [onAskAi, promptFor])
  return (
    <section className={clsx(css.card, css.analysisCard)} aria-label={t('analysis.title')} aria-live="polite">
      <div className={css.cardTitle}>
        <span>{t('analysis.title')} · {analysis?.conversation.name ?? ''}</span>
        <div className={css.rowActions}>
          {analysis !== null && aiEnabled && (
            <Button variant="primary" size="sm" onClick={handleAskAi}>
              {t('analysis.askAi')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>{t('analysis.close')}</Button>
        </div>
      </div>
      <div className={css.contextScroll}>
        {status === 'loading' && <p className={css.mutedText}>{t('analysis.loading')}</p>}
        {status === 'error' && <p className={css.errorText} role="alert">{t('analysis.error', { error: error ?? t('error.unknown') })}</p>}
        {analysis !== null && status === 'ready' && (
          <>
            <div className={css.kpiGrid}>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('analysis.messages')}</span>
                <span className={css.kpiValue}>{analysis.messages}</span>
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('analysis.span')}</span>
                <span className={css.kpiValue}>{formatUnixSeconds(analysis.firstAt)} – {formatUnixSeconds(analysis.lastAt)}</span>
              </div>
            </div>
            <div className={css.kpiGrid}>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('analysis.participants', { count: analysis.participants.length })}</span>
                <div className={css.tagList}>
                  {analysis.participants.map(participant => (
                    <span key={participant.senderName} className={css.tagItem}>
                      {participant.isSelf ? t('analysis.self') : participant.senderName}
                      <strong className={css.kpiValue}>{participant.messages}</strong>
                    </span>
                  ))}
                </div>
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('analysis.types')}</span>
                <div className={css.tagList}>
                  {analysis.types.slice(0, 12).map(type => (
                    <span key={type.type} className={css.tagItem}>{type.type}<strong className={css.kpiValue}>{type.count}</strong></span>
                  ))}
                </div>
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('analysis.days', { count: lastDays.length })}</span>
                {bars(lastDays.map(day => day.count))}
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('analysis.hours')}</span>
                {bars(analysis.hours)}
              </div>
            </div>
            <div className={css.kpiBox}>
              <span className={css.kpiLabel}>{t('analysis.items')}</span>
              {analysis.items.length === 0
                ? <span className={css.mutedText}>{t('analysis.noItems')}</span>
                : (
                  <div className={css.collectList}>
                    {analysis.items.map(item => (
                      <div key={item.message.uid} className={css.refLine}>
                        <span className={clsx(css.kindTag, item.kind === 'todo' && css.kindTodo, item.kind === 'question' && css.kindQuestion, item.kind === 'unreplied' && css.kindUnreplied)}>
                          {t(kindLabelKey(item.kind))}
                        </span>
                        <span className={css.messageSender}>{item.message.isSelf ? t('analysis.self') : item.message.senderName}</span>
                        <span className={css.messageTime}>{formatUnixSeconds(item.message.timestamp)}</span>
                        <span className={css.messageBody}>{item.message.text || item.message.voiceTranscript || item.message.type}</span>
                      </div>
                    ))}
                  </div>
                )}
            </div>
            {!aiEnabled && <p className={css.mutedText}>{t('analysis.askAiHint')}</p>}
          </>
        )}
      </div>
    </section>
  )
}
