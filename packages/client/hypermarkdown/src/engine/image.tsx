import { memo, useCallback, useEffect, useState, useSyncExternalStore, type CSSProperties, type ImgHTMLAttributes } from 'react'

import type { RendererHost } from './components.tsx'
import { imageSize, keepImageSize, type ImageSize } from './image-sizes.ts'

interface ImageProps extends ImgHTMLAttributes<HTMLImageElement> {
  renderer?: RendererHost | undefined
  scrollDown?: unknown
  /** The authored source link safety refused; such an image arrives without `src`. */
  'data-blocked-src'?: string | undefined
}

/** The first wait before a syncing image loads again; each failed load doubles it. */
const SYNC_RETRY_MS = 1000
/** The longest wait between loads of a syncing image. */
const SYNC_RETRY_MAX_MS = 30_000

/** URLs loaded in this visit, whose bytes the browser still has: such an image comes back without its loader. */
const loadedUrls = new Set<string>()
const orientationOf = (size: ImageSize): 'portrait' | 'landscape' => size.height > size.width ? 'portrait' : 'landscape'

/** lucide `circle-question-mark`: the mark of an image that is not there. */
function MissingMark() {
  return (
    <svg className="markdown-image-missing-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  )
}

/** The shared loading mark, the one a diagram shows while it draws. */
function SyncingMark() {
  return (
    <span className="markdown-image-syncing-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M16 16L19 19M18 12H22M8 8L5 5M16 8L19 5M8 16L5 19M2 12H6M12 2V6M12 18V22" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

/**
 * Images rendered from markdown, wrapped so a host can style loading and error
 * states around them. The host's `resolveImage` maps the authored source to
 * the URL that loads. A source the host reports through `imageSyncing` as still
 * arriving shows the loading mark in the image's frame until its bytes load,
 * loading again after each failure at a doubling interval up to 30 s; the mark
 * fades off the image once it loads. Any other source link safety refused, the
 * host cannot resolve, or whose URL fails to load shows a question-mark frame
 * named by the host's `imageUnavailableLabel`, with the authored source as its
 * tooltip, or the alt text alone when the host supplies no label or suppressed
 * the source itself. Its `onImageOpen` makes the image a control that opens it
 * enlarged.
 *
 * A loaded image also reports its own orientation, which is what lets a host
 * lay a row of images out in the shape each one actually has. Until the bytes
 * arrive nothing is stamped, so the host's own default holds. The size it
 * reports is kept in browser storage: the frame of the same URL rendered again carries
 * `data-sized` and its size in `--markdown-image-width` and
 * `--markdown-image-ratio`, so a host can hold its room from the first frame.
 */
function MarkdownImage(props: ImageProps) {
  const { src, alt, title, renderer, 'data-blocked-src': blocked } = props
  // A host resolver that changes after this image rendered (cached blocks never re-render) re-resolves it.
  const subscribe = useCallback(
    (listener: () => void) => renderer?.subscribeImages(listener) ?? (() => undefined),
    [renderer],
  )
  useSyncExternalStore(subscribe, () => renderer?.imageRevision ?? 0, () => renderer?.imageRevision ?? 0)
  const options = renderer?.options
  const resolved = src === undefined || options?.resolveImage === undefined
    ? src
    : options.resolveImage(src)
  const size = resolved === undefined ? undefined : imageSize(resolved)
  const [orientation, setOrientation] = useState(() => size === undefined ? undefined : orientationOf(size))
  const [loaded, setLoaded] = useState(resolved !== undefined && loadedUrls.has(resolved))
  // The URL whose load failed; a later resolver naming another URL tries again.
  const [failed, setFailed] = useState<string | undefined>(undefined)
  // Loads of a syncing image so far; a new count mounts a fresh element, which loads the URL again.
  const [attempt, setAttempt] = useState(0)
  // The host may have dropped the source on purpose, showing the same image
  // elsewhere; that is not a failure and must not read as one.
  const suppressed = src !== undefined && options?.imageVisible?.(src) === false
  const syncing = !suppressed && blocked === undefined && src !== undefined && options?.imageSyncing?.(src) === true
  const retrying = syncing && resolved !== undefined && resolved === failed

  useEffect(() => {
    if (!retrying) return undefined
    const timer = setTimeout(() => {
      setFailed(undefined)
      setAttempt(count => count + 1)
    }, Math.min(SYNC_RETRY_MS * 2 ** attempt, SYNC_RETRY_MAX_MS))
    return () => { clearTimeout(timer) }
  }, [attempt, retrying])

  if (resolved === undefined || (!syncing && resolved === failed)) {
    if (syncing) {
      return (
        <span className="markdown-image-container" data-syncing aria-busy="true" title={src}>
          <span className="markdown-image">
            <span className="image-loader"><SyncingMark /></span>
          </span>
        </span>
      )
    }

    const authored = blocked ?? src
    const unavailable = options?.imageUnavailableLabel

    // Without copy from the host this renderer has no language to speak, so
    // the older alt-only rendering stands rather than inventing English.
    if (unavailable === undefined || suppressed) {
      return <span className="markdown-image-alt">{alt ?? ''}</span>
    }

    return (
      <span
        className="markdown-image-unavailable"
        role="img"
        aria-label={alt === undefined || alt === '' ? unavailable : `${unavailable}: ${alt}`}
        title={authored}
      >
        <MissingMark />
      </span>
    )
  }

  const open = options?.onImageOpen
  const onOpen = open === undefined
    ? undefined
    : () => { open({ src: resolved, alt: alt ?? '' }) }

  return (
    <span
      className="markdown-image-container"
      data-orientation={orientation}
      data-loaded={loaded ? true : undefined}
      data-syncing={syncing ? true : undefined}
      data-sized={size === undefined ? undefined : true}
      style={size === undefined ? undefined : { '--markdown-image-width': `${String(size.width)}px`, '--markdown-image-ratio': `${String(size.width)} / ${String(size.height)}` } as CSSProperties}
      aria-busy={syncing && !loaded ? true : undefined}
    >
      <span className="markdown-image">
        <span className="image-error" />
        <span className="image-loader">{syncing ? <SyncingMark /> : null}</span>
        {/*
          Defaults for images a document author does not control: deferred and
          off-thread decoding keep a long answer's images from blocking the
          render, and no referrer is sent, so the page a reader is on is not
          disclosed to whatever host the markdown pointed at.
        */}
        {retrying ? null : (
          <img
            key={attempt}
            className="image"
            src={resolved}
            alt={alt ?? ''}
            title={title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            data-openable={onOpen === undefined ? undefined : true}
            data-orientation={orientation}
            role={onOpen === undefined ? undefined : 'button'}
            tabIndex={onOpen === undefined ? undefined : 0}
            onClick={onOpen}
            onLoad={(event) => {
              const image = event.currentTarget
              const natural = { width: image.naturalWidth, height: image.naturalHeight }
              loadedUrls.add(resolved)
              if (natural.width > 0 && natural.height > 0) keepImageSize(resolved, natural)
              setOrientation(orientationOf(natural))
              setLoaded(true)
            }}
            onError={() => { setFailed(resolved) }}
            onKeyDown={onOpen === undefined ? undefined : (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onOpen()
            }}
          />
        )}
      </span>
    </span>
  )
}

// Re-renders only when the source, or the refused source, changes.
const MemoMarkdownImage = memo(
  MarkdownImage,
  (prev, next) => prev.src === next.src && prev['data-blocked-src'] === next['data-blocked-src'],
)

MemoMarkdownImage.displayName = 'MarkdownImage'

export default MemoMarkdownImage
