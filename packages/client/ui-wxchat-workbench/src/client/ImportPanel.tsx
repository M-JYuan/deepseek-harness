/**
 * Streaming JSONL import panel with source/account selection, live chunk progress,
 * cancellation, and copyable/downloadable synthetic canonical sample help.
 */
import { useCallback, useState, type ChangeEvent } from 'react'
import clsx from 'clsx'
import { Button, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { SAMPLE_JSONL, validateAccountId } from './importer.ts'
import type { ImportProgress, Source } from './types.ts'
import css from './WorkbenchPage.module.css'

/** Props for the streaming JSONL import panel. */
export interface ImportPanelProps {
  readonly importState: ImportProgress
  readonly t: TranslateNS<'wxchat.workbench'>
  readonly onStartImport: (source: Source, accountId: string, files: readonly File[]) => Promise<void>
  readonly onCancelImport: () => void
  readonly onNotify: (tone: 'info' | 'success' | 'warning' | 'error', message: string) => void
}

function importPercent(state: ImportProgress): number {
  if (state.totalBytes > 0) return Math.min(100, Math.round((state.bytesRead / state.totalBytes) * 100))
  return state.status === 'done' ? 100 : 0
}

/** Render source/account selection, multi-file streaming import, progress counters, and sample help. */
export function ImportPanel({ importState, t, onStartImport, onCancelImport, onNotify }: ImportPanelProps) {
  const [source, setSource] = useState<Source>('wechat')
  const [accountId, setAccountId] = useState('demo-account')
  const [validationError, setValidationError] = useState<string | null>(null)
  const running = importState.status === 'running'
  const validAccount = validateAccountId(accountId)

  const handleFiles = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (selected.length === 0) return
    if (validAccount === undefined) {
      setValidationError(t('import.accountInvalid'))
      return
    }
    setValidationError(null)
    await onStartImport(source, validAccount, selected)
  }

  const handleDownloadSample = useCallback((): void => {
    const blob = new Blob([SAMPLE_JSONL], { type: 'application/x-ndjson;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'wxchat-synthetic-sample.jsonl'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => { URL.revokeObjectURL(url) }, 0)
  }, [])

  const handleCopySampleClick = useCallback((): void => {
    void writeClipboard(SAMPLE_JSONL)
      .then((ok) => {
        onNotify(ok ? 'success' : 'warning', ok ? t('import.helpCopied') : t('import.helpCopyFailed'))
      })
      .catch(() => { onNotify('warning', t('import.helpCopyFailed')) })
  }, [onNotify, t])

  const percent = importPercent(importState)

  return (
    <div className={css.panelScroll}>
      <section className={css.card}>
        <h2 className={css.cardTitle}>{t('import.heading')}</h2>
        <p className={css.mutedText}>{t('import.desc')}</p>

        <div className={css.formGrid}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('import.sourceLabel')}</span>
            <select
              className={css.selectControl}
              value={source}
              disabled={running}
              aria-label={t('import.sourceLabel')}
              onChange={(event) => { setSource(event.target.value === 'wecom' ? 'wecom' : 'wechat') }}
            >
              <option value="wechat">{t('import.sourceOptionWechat')}</option>
              <option value="wecom">{t('import.sourceOptionWecom')}</option>
            </select>
          </label>

          <label className={css.field}>
            <span className={css.fieldLabel}>{t('import.accountLabel')}</span>
            <input
              type="text"
              className={css.textInput}
              value={accountId}
              disabled={running}
              placeholder={t('import.accountPlaceholder')}
              aria-label={t('import.accountLabel')}
              onChange={(event) => {
                setAccountId(event.target.value)
                if (validationError !== null) setValidationError(null)
              }}
            />
            <span className={css.paneHint}>{t('import.accountHint')}</span>
          </label>
        </div>

        {validationError !== null && (
          <p className={css.errorText} role="alert">{validationError}</p>
        )}

        <div className={css.rowActions}>
          <label className={clsx(css.fileButtonLabel, (running || validAccount === undefined) && css.fileButtonLabelDisabled)}>
            <input
              type="file"
              accept=".jsonl,.ndjson,.txt,application/x-ndjson,text/plain"
              multiple
              disabled={running || validAccount === undefined}
              className={css.hiddenInput}
              onChange={(event) => { void handleFiles(event) }}
            />
            {t('import.selectFiles')}
          </label>
          {running && (
            <Button variant="outline" size="sm" onClick={onCancelImport}>
              {t('import.cancel')}
            </Button>
          )}
        </div>

        {importState.status !== 'idle' && (
          <div className={css.card} aria-live="polite">
            <div className={css.cardTitle}>
              <span>
                {importState.status === 'running' && t('import.statusRunning', {
                  fileIndex: importState.fileIndex,
                  totalFiles: importState.totalFiles,
                  fileName: importState.fileName,
                })}
                {importState.status === 'done' && t('import.statusDone', { batchesSent: importState.batchesSent })}
                {importState.status === 'cancelled' && t('import.statusCancelled')}
                {importState.status === 'error' && t('import.statusError', { error: importState.error ?? t('error.unknown') })}
              </span>
              <span className={css.paneHint}>{percent}%</span>
            </div>
            <div className={css.progressTrack}>
              <div className={css.progressFill} style={{ width: `${percent}%` }} />
            </div>
            <div className={css.kpiGrid}>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('import.metricAdded')}</span>
                <span className={css.kpiValue}>{importState.added}</span>
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('import.metricUpdated')}</span>
                <span className={css.kpiValue}>{importState.updated}</span>
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('import.metricUnchanged')}</span>
                <span className={css.kpiValue}>{importState.unchanged}</span>
              </div>
              <div className={css.kpiBox}>
                <span className={css.kpiLabel}>{t('import.metricRejected')}</span>
                <span className={css.kpiValue}>{importState.rejected}</span>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className={css.card}>
        <div className={css.cardTitle}>
          <span>{t('import.helpTitle')}</span>
          <div className={css.rowActions}>
            <Button variant="outline" size="sm" onClick={handleCopySampleClick}>
              {t('import.helpCopy')}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleDownloadSample}>
              {t('import.helpDownload')}
            </Button>
          </div>
        </div>
        <p className={css.mutedText}>{t('import.helpRequired')}</p>
        <p className={css.mutedText}>{t('import.helpOptional')}</p>
        <pre className={css.codeSample}>{SAMPLE_JSONL}</pre>
      </section>
    </div>
  )
}
