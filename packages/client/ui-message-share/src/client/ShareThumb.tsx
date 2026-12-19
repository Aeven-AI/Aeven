/**
 * The share dialog's thumbnail: the card the link unfurls with in chat apps. A
 * link that exists shows the card the Aeven API stored for it; otherwise the API
 * draws the card before the link exists. A card drawn earlier in the page shows at
 * once and gives way to the one drawn now only when they differ. A grey sheet with
 * the loading mark holds its place and fades out once the card has loaded.
 * @module @aeven/client-ui-message-share/client/ShareThumb
 */

import { useLayoutEffect, useRef, useState } from 'react'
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
  /** The card last drawn in this page; undefined when none was. */
  readonly lastDrawn: () => MessageSharePreview | undefined
  /** Accessible name of the card. */
  readonly label: string
  /** Accessible name of the loading state. */
  readonly loadingLabel: string
}

/**
 * A drawn card as an image source.
 * @param card - the PNG.
 * @returns its data URL.
 */
function dataUrl(card: MessageSharePreview): string {
  return `data:${card.mediaType};base64,${card.data}`
}

/**
 * The card thumbnail with its loading sheet.
 * @param props - whether the dialog is open, the stored card, the card loader, the last drawn card, and the accessible
 * names.
 * @returns the thumbnail, or null when the card cannot be shown.
 */
export function ShareThumb({ open, card, load, lastDrawn, label, loadingLabel }: ShareThumbProps) {
  const [source, setSource] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  // A stored card that fails to load is drawn instead.
  const [drawn, setDrawn] = useState(false)
  // The loader is read when the card is drawn, so a new function identity on a re-render draws nothing again.
  const loadRef = useRef(load)
  loadRef.current = load
  const lastDrawnRef = useRef(lastDrawn)
  lastDrawnRef.current = lastDrawn

  // Both run before the first paint, so a card already at hand never shows the loading sheet.
  useLayoutEffect(() => {
    if (!open) return
    const last = lastDrawnRef.current()
    setSource(last === undefined ? null : dataUrl(last))
    setFailed(false)
    setReady(false)
    setDrawn(false)
  }, [open])

  useLayoutEffect(() => {
    if (!open || card === undefined) return
    if (card !== null && !drawn) {
      setSource(card)
      return
    }
    let current = true
    // A card drawn earlier stays up while this one is drawn; an equal data URL leaves the image as it is.
    const last = lastDrawnRef.current()
    setSource(last === undefined ? null : dataUrl(last))
    void loadRef.current().then((result) => {
      if (!current) return
      if (result.ok) setSource(dataUrl(result.value))
      else if (last === undefined) setFailed(true)
    })
    return () => { current = false }
  }, [open, card, drawn])

  // An image the browser already holds is complete as soon as it has its source, before any load event.
  const image = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    if (image.current !== null && image.current.complete && image.current.naturalWidth > 0) setReady(true)
  }, [open, source])

  if (failed) return null
  return (
    <div className={css.thumb} data-ready={ready || undefined}>
      {source !== null && (
        <img
          ref={image}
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
