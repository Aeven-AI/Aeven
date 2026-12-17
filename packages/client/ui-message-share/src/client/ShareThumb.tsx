/**
 * The share dialog's thumbnail: the card the link unfurls with in chat apps. A
 * link that exists shows the card the Aeven API stored for it; otherwise the API
 * draws the card before the link exists. A grey sheet with the loading mark holds
 * its place and fades out once the card has loaded.
 * @module @aeven/client-ui-message-share/client/ShareThumb
 */

import { useEffect, useRef, useState } from 'react'
import { Spinner } from '@aeven/client-ui-primitives'
import type { MessageSharePreview } from '@aeven/host-message-share/types'
import type { ShareOutcome } from './slots.ts'
import css from './ShareAction.module.css'

/** Props of {@link ShareThumb}. */
export interface ShareThumbProps {
  /** Whether the dialog is open; each opening shows the card again. */
  readonly open: boolean
  /**
   * The stored card of the link the dialog opened on: its URL; null when there is none to show, so the card is drawn;
   * undefined while the dialog is still finding the link, when the sheet waits.
   */
  readonly card: string | null | undefined
  /** Draws the card. */
  readonly load: () => Promise<ShareOutcome<MessageSharePreview>>
  /** Accessible name of the card. */
  readonly label: string
  /** Accessible name of the loading state. */
  readonly loadingLabel: string
}

/**
 * The card thumbnail with its loading sheet.
 * @param props - whether the dialog is open, the stored card, the card loader, and the accessible names.
 * @returns the thumbnail, or null when the card cannot be shown.
 */
export function ShareThumb({ open, card, load, label, loadingLabel }: ShareThumbProps) {
  const [source, setSource] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  // A stored card that fails to load is drawn instead.
  const [drawn, setDrawn] = useState(false)
  // The loader is read when the card is drawn, so a new function identity on a re-render draws nothing again.
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    if (!open) return
    setSource(null)
    setFailed(false)
    setReady(false)
    setDrawn(false)
  }, [open])

  useEffect(() => {
    if (!open || card === undefined) return
    if (card !== null && !drawn) {
      setSource(card)
      return
    }
    let current = true
    setSource(null)
    void loadRef.current().then((result) => {
      if (!current) return
      if (result.ok) setSource(`data:${result.value.mediaType};base64,${result.value.data}`)
      else setFailed(true)
    })
    return () => { current = false }
  }, [open, card, drawn])

  if (failed) return null
  return (
    <div className={css.thumb} data-ready={ready || undefined}>
      {source !== null && (
        <img
          className={css.thumbImage}
          src={source}
          alt={label}
          onLoad={() => { setReady(true) }}
          onError={() => { if (card !== null && card !== undefined && !drawn) setDrawn(true); else setFailed(true) }}
        />
      )}
      <div className={css.thumbLoading} role="status" aria-label={loadingLabel} aria-hidden={ready || undefined}>
        <Spinner />
      </div>
    </div>
  )
}
