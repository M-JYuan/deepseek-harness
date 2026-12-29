/**
 * Right-hand inspector column inside the workbench: citation metadata, media attachment
 * upload/preview/transcription with revocable Blob URLs, and editable reference-only DSH draft.
 */
import { useCallback, useState, type ChangeEvent, type ReactNode } from 'react'
import { Button, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { formatUnixSeconds } from './draft.ts'
import { mediaKind } from './media.ts'
import type { Attachment, EvidencePin, MediaPreview, Message } from './types.ts'
import css from './WorkbenchPage.module.css'

/** Props for the message detail, media, and reference-only draft inspector. */
export interface InspectorPanelProps {
  readonly message: Message | undefined
  readonly speechReady: boolean
  readonly evidence: readonly EvidencePin[]
  readonly previews: Readonly<Record<number, MediaPreview>>
  readonly uploadBusy: boolean
  readonly mediaBusyId: number | null
  readonly transcribeBusyId: number | null
  readonly draftText: string
  readonly draftMode: 'append' | 'replace'
  readonly t: TranslateNS<'wxchat.workbench'>
  readonly onAttachMedia: (messageUid: string, file: File) => Promise<{ ok: true; attachment: Attachment } | { ok: false; reason: 'size' | 'type' | 'rpc'; message?: string }>
  readonly onPreviewMedia: (attachment: Attachment) => Promise<boolean>
  readonly onClosePreview: (attachmentId: number) => void
  readonly onTranscribeMedia: (messageUid: string, attachmentId: number) => Promise<boolean>
  readonly onDraftChange: (text: string) => void
  readonly onDraftModeChange: (mode: 'append' | 'replace') => void
  readonly onRegenerateDraft: () => void
  readonly onSendDraft: (text: string, mode: 'append' | 'replace') => void
  readonly onOpenContext: (messageUid: string) => void
  readonly onPinToggle: (message: Message) => void
  readonly onUnpinEvidence: (uid: string) => void
  readonly onNotify: (tone: 'info' | 'success' | 'warning' | 'error', message: string) => void
}

function previewToggleButton(input: {
  busy: boolean
  preview: MediaPreview | undefined
  attachment: Attachment
  t: TranslateNS<'wxchat.workbench'>
  onPreview: (attachment: Attachment) => Promise<boolean>
  onClose: (attachmentId: number) => void
}): ReactNode {
  const { busy, preview, attachment, t, onPreview, onClose } = input
  if (preview === undefined) {
    const label = busy ? t('inspector.previewLoading') : t('inspector.previewButton')
    return (
      <button
        type="button"
        className={css.microButton}
        disabled={busy}
        onClick={() => { void onPreview(attachment) }}
      >
        {label}
      </button>
    )
  }
  return (
    <button
      type="button"
      className={css.microButton}
      onClick={() => { onClose(attachment.id) }}
    >
      {t('inspector.previewClose')}
    </button>
  )
}

/** Render selected message citation details, media preview/transcription, and reference-only draft composer. */
export function InspectorPanel(props: InspectorPanelProps) {
  const {
    message, speechReady, evidence, previews, uploadBusy, mediaBusyId, transcribeBusyId,
    draftText, draftMode, t, onNotify, onSendDraft,
  } = props
  const [uploadError, setUploadError] = useState<string | null>(null)
  const isPinned = message !== undefined && evidence.some(pin => pin.uid === message.uid)

  const handleSendClick = useCallback((): void => {
    if (draftText.trim().length === 0) {
      onNotify('warning', t('draft.emptyWarn'))
      return
    }
    onSendDraft(draftText, draftMode)
  }, [draftMode, draftText, onNotify, onSendDraft, t])

  const handleCopyDraftClick = useCallback((): void => {
    void writeClipboard(draftText)
      .then((ok) => {
        onNotify(ok ? 'success' : 'warning', ok ? t('draft.copied') : t('import.helpCopyFailed'))
      })
      .catch(() => { onNotify('warning', t('import.helpCopyFailed')) })
  }, [draftText, onNotify, t])

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file === undefined || message === undefined) return
    setUploadError(null)
    const outcome = await props.onAttachMedia(message.uid, file)
    if (!outcome.ok) {
      if (outcome.reason === 'size') setUploadError(t('inspector.attachInvalidSize'))
      else if (outcome.reason === 'type') setUploadError(t('inspector.attachInvalidType'))
      else setUploadError(t('inspector.attachError', { error: outcome.message ?? t('error.unknown') }))
    }
  }

  const handleCopy = async (text: string): Promise<void> => {
    try {
      const ok = await writeClipboard(text)
      props.onNotify(ok ? 'success' : 'warning', ok ? t('notice.copiedRef') : t('import.helpCopyFailed'))
    } catch {
      props.onNotify('warning', t('import.helpCopyFailed'))
    }
  }

  return (
    <aside className={css.inspectorPane} aria-label={t('inspector.heading')}>
      <section className={css.card}>
        <h3 className={css.cardTitle}>
          <span>{t('inspector.heading')}</span>
        </h3>
        {message === undefined && <p className={css.mutedText}>{t('inspector.noSelection')}</p>}
        {message !== undefined && (
          <>
            <div className={css.messageHead}>
              <span className={css.messageSender}>{message.senderName}</span>
              <span className={css.messageTime}>{formatUnixSeconds(message.timestamp)}</span>
            </div>
            <div className={css.field}>
              <span className={css.fieldLabel}>{t('inspector.citationId')}</span>
              <div className={css.refLine}>
                <span>{message.uid}</span>
                <button type="button" className={css.microButton} onClick={() => { void handleCopy(message.uid) }}>
                  {t('inspector.copyRef')}
                </button>
              </div>
            </div>
            <div className={css.field}>
              <span className={css.fieldLabel}>{t('inspector.convUid')}</span>
              <div className={css.refLine}>
                <span>{message.convUid}</span>
              </div>
            </div>
            <div className={css.rowActions}>
              <button type="button" className={css.microButton} onClick={() => { props.onOpenContext(message.uid) }}>
                {t('messages.contextAction')}
              </button>
              <button
                type="button"
                className={isPinned ? `${css.microButton} ${css.microButtonPinned}` : css.microButton}
                onClick={() => { props.onPinToggle(message) }}
              >
                {isPinned ? t('messages.pinned') : t('messages.pinAction')}
              </button>
            </div>
          </>
        )}
      </section>

      {message !== undefined && (
        <section className={css.card}>
          <h3 className={css.cardTitle}>{t('inspector.mediaHeading')}</h3>
          <p className={css.mutedText}>{t('inspector.mediaHint')}</p>
          <div className={css.rowActions}>
            <label className={uploadBusy ? `${css.microButton} ${css.fileButtonLabelDisabled}` : css.microButton}>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,audio/wav,audio/mpeg,.png,.jpg,.jpeg,.webp,.wav,.mp3"
                disabled={uploadBusy}
                className={css.hiddenInput}
                onChange={(event) => { void handleFileChange(event) }}
              />
              {uploadBusy ? t('inspector.attachUploading') : t('inspector.attachButton')}
            </label>
          </div>
          {uploadError !== null && <p className={css.errorText} role="alert">{uploadError}</p>}

          {message.media.map((attachment) => {
            const preview = previews[attachment.id]
            const isAudio = mediaKind(attachment.mime) === 'audio'
            const isWav = attachment.mime === 'audio/wav'
            return (
              <div key={attachment.id} className={css.attachmentItem}>
                <div className={css.attachmentRow}>
                  <span className={css.attachmentName} title={attachment.name}>{attachment.name}</span>
                  <span className={css.paneHint}>{attachment.mime}</span>
                </div>
                <div className={css.rowActions}>
                  {previewToggleButton({
                    busy: mediaBusyId === attachment.id, preview, attachment, t,
                    onPreview: props.onPreviewMedia, onClose: props.onClosePreview,
                  })}
                  {isWav && (
                    <button
                      type="button"
                      className={css.microButton}
                      disabled={!speechReady || transcribeBusyId === attachment.id}
                      title={!speechReady ? t('inspector.transcribeDisabled') : undefined}
                      onClick={() => { void props.onTranscribeMedia(message.uid, attachment.id) }}
                    >
                      {transcribeBusyId === attachment.id ? t('inspector.transcribeBusy') : t('inspector.transcribeButton')}
                    </button>
                  )}
                  {isAudio && !isWav && (
                    <span className={css.paneHint}>{t('inspector.mp3PreviewOnly')}</span>
                  )}
                </div>
                {preview !== undefined && (
                  isAudio
                    ? <audio controls src={preview.url} className={css.mediaPreviewAudio} />
                    : <img src={preview.url} alt={preview.name} className={css.mediaPreviewImg} />
                )}
              </div>
            )
          })}
        </section>
      )}

      <section className={css.card}>
        <h3 className={css.cardTitle}>
          <span>{t('draft.heading')}</span>
          <span className={css.paneHint}>{t('evidence.count', { count: evidence.length })}</span>
        </h3>
        <div className={css.disclaimerBanner}>{t('draft.warning')}</div>

        {evidence.length > 0 && (
          <div className={css.rowActions}>
            {evidence.map(pin => (
              <span key={pin.uid} className={css.statPill}>
                <span>{pin.convName} · {pin.uid.slice(0, 8)}</span>
                <button
                  type="button"
                  className={css.microButton}
                  aria-label={t('evidence.remove')}
                  onClick={() => { props.onUnpinEvidence(pin.uid) }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className={css.rowActions}>
          <span className={css.fieldLabel}>{t('draft.targetLabel')}</span>
          <select
            className={css.selectControl}
            value={draftMode}
            aria-label={t('draft.targetLabel')}
            onChange={(event) => { props.onDraftModeChange(event.target.value === 'replace' ? 'replace' : 'append') }}
          >
            <option value="append">{t('draft.targetAppend')}</option>
            <option value="replace">{t('draft.targetReplace')}</option>
          </select>
          <Button variant="ghost" size="sm" onClick={props.onRegenerateDraft}>
            {t('draft.regenerate')}
          </Button>
        </div>

        <textarea
          className={css.draftTextarea}
          value={draftText}
          placeholder={t('draft.placeholder')}
          aria-label={t('draft.heading')}
          onChange={(event) => { props.onDraftChange(event.target.value) }}
        />

        <div className={css.rowActions}>
          <Button variant="primary" size="sm" onClick={handleSendClick}>
            {t('draft.send')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleCopyDraftClick}>
            {t('draft.copy')}
          </Button>
        </div>
      </section>
    </aside>
  )
}
