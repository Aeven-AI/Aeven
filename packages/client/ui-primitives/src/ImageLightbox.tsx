import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip } from './Tooltip.tsx'
import { VideoPlayer, videoPlayerLabels } from './VideoPlayer.tsx'
import { saveClip } from './video-playback.ts'
import type { VideoPlayerLabelKey, VideoPlayerLabels } from './VideoPlayer.tsx'
import css from './ImageLightbox.module.css'

/** Lightbox strings the owner resolves from its own locale namespace. */
export interface ImageLightboxLabels {
  /** Accessible name of the preview dialog. */
  dialog: string
  /** Accessible label of the close control. */
  close: string
  /** Accessible label of the previous-image control. */
  previous: string
  /** Accessible label of the next-image control. */
  next: string
  /** Accessible label of the download control. */
  download: string
  /** The previous-entry control's label when that entry is a video; a caller whose entries include videos sets it. */
  previousVideo?: string | undefined
  /** The next-entry control's label when that entry is a video; a caller whose entries include videos sets it. */
  nextVideo?: string | undefined
  /** The download control's label while a video shows; a caller whose entries include videos sets it. */
  downloadVideo?: string | undefined
  /** The dialog's accessible name while a video shows; a caller whose entries include videos sets it. */
  dialogVideo?: string | undefined
  /** The close control's label while a video shows; a caller whose entries include videos sets it. */
  closeVideo?: string | undefined
  /** The info control's label while a video shows; a caller whose entries include videos sets it. */
  infoVideo?: string | undefined
  /** The info popover's media-type caption while a video shows; a caller whose entries include videos sets it. */
  infoTypeVideo?: string | undefined
  /** Accessible label of the image-info control. */
  info: string
  /** Info-popover caption of the media type. */
  infoType: string
  /** Info-popover caption of the byte size. */
  infoSize: string
  /** Info-popover caption of the file name. */
  infoName: string
  /** Info-popover value for a field the image does not report. */
  unknown: string
  /** Byte size in megabytes; receives the value with two decimals. */
  megabytes: (value: string) => string
  /** The video player's chrome sentences; absent plays a video entry under the browser's own controls. */
  video?: VideoPlayerLabels | undefined
}

/** The dictionary keys {@link imageLightboxLabels} reads. */
export type ImageLightboxLabelKey =
  | 'image.preview' | 'image.closePreview' | 'image.previous' | 'image.next' | 'image.download'
  | 'video.previous' | 'video.next' | 'video.preview' | 'video.closePreview' | 'video.info' | 'video.infoType'
  | 'image.info' | 'image.infoType' | 'image.infoSize' | 'image.infoName' | 'image.infoUnknown' | 'image.megabytes'
  | VideoPlayerLabelKey

/**
 * Read the lightbox's strings, those of its video player included, from a dictionary that carries the conversation's
 * `image.*` and `video.*` keys.
 * @param t - the translator of that dictionary; `image.megabytes` receives `value`.
 * @returns the labels the lightbox reads.
 */
export function imageLightboxLabels(t: (key: ImageLightboxLabelKey, params?: { value: string }) => string): ImageLightboxLabels {
  return {
    dialog: t('image.preview'),
    close: t('image.closePreview'),
    previous: t('image.previous'),
    next: t('image.next'),
    download: t('image.download'),
    previousVideo: t('video.previous'),
    nextVideo: t('video.next'),
    downloadVideo: t('video.download'),
    dialogVideo: t('video.preview'),
    closeVideo: t('video.closePreview'),
    infoVideo: t('video.info'),
    infoTypeVideo: t('video.infoType'),
    info: t('image.info'),
    infoType: t('image.infoType'),
    infoSize: t('image.infoSize'),
    infoName: t('image.infoName'),
    unknown: t('image.infoUnknown'),
    megabytes: value => t('image.megabytes', { value }),
    video: videoPlayerLabels(key => t(key)),
  }
}

/** A control that acts on one image or video: open its chat, share it, report it. */
export interface LightboxChatAction {
  /** Accessible label and tooltip of the control. */
  label: string
  /**
   * Act on one image or video: open its chat, its share dialog, or the report dialog.
   * @param index - the shown entry's index in `images`.
   */
  open: (index: number) => void
}

/** One image or video the lightbox can show. */
export interface LightboxImage {
  /** Original image or video URL; also the download source. */
  src: string
  /** `video` plays the source in a video player; absent shows an image. */
  kind?: 'image' | 'video' | undefined
  /** A video's still, shown at once and sizing its frame until the clip itself loads. */
  poster?: string | undefined
  alt: string
  /** File name shown in the info popover and used for the download. */
  name?: string | undefined
  /** Media type shown in the info popover. */
  mediaType?: string | undefined
  /** Byte size shown in the info popover. */
  bytes?: number | undefined
}

/** Metadata one source's own bytes report, for the fields its caller did not supply. */
interface SourceMetadata {
  readonly mediaType?: string | undefined
  readonly bytes?: number | undefined
}

/**
 * File name a source URL names: the `path` this app's file route carries, else
 * the URL's last path segment. A source that names no file — an opaque `blob:`
 * URL, or a URL ending in a bare origin — reports none rather than an invented
 * name.
 *
 * @param src - the URL the image loads from.
 * @returns the file name, or undefined.
 */
export function imageFileName(src: string): string | undefined {
  let url: URL
  try {
    url = new URL(src, document.baseURI)
  } catch {
    // A source the URL parser refuses names no file.
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  return (url.searchParams.get('path') ?? url.pathname).split('/').filter(Boolean).pop()
}

/** Download name: the entry's own name, else the name its URL carries. */
function downloadName(image: LightboxImage): string {
  if (image.name !== undefined && image.name !== '') return image.name
  return imageFileName(image.src) ?? (image.kind === 'video' ? 'video' : 'image')
}

/** Largest magnification the gallery offers, and the lowest (never below fit). */
const MAX_ZOOM = 8
const MIN_ZOOM = 1
/** Scale a double-click asks for, before the second one returns to fit. */
const DOUBLE_CLICK_ZOOM = 2
/** A trackpad pinch arrives as ctrl+wheel; this is the exponent per wheel delta unit. */
const PINCH_STEP = 0.01
/** A pinch released this close to fit settles at fit rather than a hair above it. */
const SETTLE_EPSILON = 1.02
/** How long the settle transition runs, in ms — the transform transition in the module sheet. */
const SETTLE_MS = 200

/** Where the image is drawn: magnification and its offset from the stage centre. */
interface ViewTransform {
  scale: number
  x: number
  y: number
}

/**
 * Save one image through a blob link so a cross-origin or object URL keeps its
 * file name. A fetch the browser refuses opens the original in a new tab instead.
 */
async function saveImage(image: LightboxImage): Promise<void> {
  try {
    const response = await fetch(image.src, { credentials: 'include' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = url
    link.download = downloadName(image)
    document.body.append(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  } catch {
    // A CORS-blocked or failed fetch cannot produce a named file; the new tab
    // still gives the user the original to save.
    window.open(image.src, '_blank', 'noopener')
  }
}

/**
 * The width-to-height ratio of a decoded still.
 * @param src - the still's URL.
 * @returns the ratio, or undefined when the still is not decoded yet or has no size.
 */
function decodedRatio(src: string | undefined): number | undefined {
  if (src === undefined) return undefined
  const still = new Image()
  still.src = src
  return still.complete && still.naturalHeight > 0 ? still.naturalWidth / still.naturalHeight : undefined
}

/**
 * A video in the gallery: the product's player in a frame of the clip's own shape, as large as the stage allows. The
 * frame stays hidden until that shape is known, from the tile's poster or the clip's own metadata, so it never opens
 * at a guessed size and resizes.
 */
function LightboxVideo({ image, labels }: { image: LightboxImage; labels: VideoPlayerLabels }) {
  // A poster the tile already drew is decoded, so its shape is usually known on the first render.
  const [ratio, setRatio] = useState<number | undefined>(() => decodedRatio(image.poster))
  useEffect(() => {
    if (image.poster === undefined || ratio !== undefined) return
    const still = new Image()
    still.onload = () => {
      if (still.naturalHeight > 0) setRatio(current => current ?? still.naturalWidth / still.naturalHeight)
    }
    still.src = image.poster
  }, [image.poster, ratio])
  return (
    <div
      className={css.videoFrame}
      data-sized={ratio !== undefined || undefined}
      style={{ '--avn-video-ratio': String(ratio ?? 1) } as React.CSSProperties}
    >
      <VideoPlayer
        src={image.src}
        label={image.alt}
        saveName={downloadName(image)}
        labels={labels}
        onRatio={(clip) => { setRatio(clip) }}
        poster={image.poster}
        autoPlay
      />
    </div>
  )
}

function LightboxIcon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

/**
 * Document-level image gallery (the Aeven web client's Gallery): the selected
 * image fills the viewport over the page surface, with an info popover, an
 * optional open-chat control, download, and close at the top, and
 * previous/next at the sides when there is more than one image; a tooltip
 * names each control. A video entry plays in the product's video player, sized
 * to the clip, and is not magnified. Escape closes; ArrowLeft and ArrowRight wrap through
 * the images. Focus moves to the close control and returns to the opener on
 * unmount. Rendered through a body portal: an opener inside a transformed or
 * filtered ancestor would otherwise trap the fixed layer in that ancestor's box.
 *
 * @param props.images - the images in display order.
 * @param props.index - the image shown first.
 * @param props.labels - control, info, and dialog strings.
 * @param props.chat - a control left of download that opens the shown entry's chat; absent shows none.
 * @param props.share - a control left of the chat control that opens the shown entry's share dialog; absent shows none.
 * @param props.report - a control left of the share control that opens the report dialog for the shown entry; absent shows none.
 * @param props.covered - another dialog is open over the lightbox, so its keys are that dialog's: Escape and the
 * arrow keys do nothing here while it is set.
 * @param props.onClose - dismiss callback owned by the opener; runs after the fade-out.
 * @returns the modal gallery dialog.
 */
export function ImageLightbox({ images, index: startIndex, labels, chat, share, report, covered = false, onClose }: {
  images: readonly LightboxImage[]
  index: number
  labels: ImageLightboxLabels
  chat?: LightboxChatAction | undefined
  share?: LightboxChatAction | undefined
  report?: LightboxChatAction | undefined
  covered?: boolean | undefined
  onClose: () => void
}) {
  const count = images.length
  const [index, setIndex] = useState(() => Math.min(Math.max(startIndex, 0), Math.max(count - 1, 0)))
  const [closing, setClosing] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set())
  const [sourceMetadata, setSourceMetadata] = useState<ReadonlyMap<string, SourceMetadata>>(() => new Map())
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const infoRef = useRef<HTMLDivElement | null>(null)
  const galleryRef = useRef<HTMLDivElement | null>(null)
  /** Sources whose metadata read is in flight, so a re-render does not start a second one. */
  const metadataPending = useRef(new Set<string>())
  /** The image's own transform, held outside React so a pinch does not re-render per frame. */
  const view = useRef<ViewTransform>({ scale: MIN_ZOOM, x: 0, y: 0 })
  const selected = images[Math.min(index, count - 1)]

  const close = useCallback(() => { setClosing(true) }, [])
  const step = useCallback((delta: 1 | -1) => {
    if (count > 1) setIndex(current => (current + delta + count) % count)
  }, [count])

  useEffect(() => {
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    return () => { restoreRef.current?.focus() }
  }, [])

  useEffect(() => {
    if (covered) return undefined
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') close()
      else if (event.key === 'ArrowLeft') step(-1)
      else if (event.key === 'ArrowRight') step(1)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [close, covered, step])

  useEffect(() => {
    if (!infoOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || infoRef.current?.contains(event.target) !== true) setInfoOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => { document.removeEventListener('pointerdown', onPointerDown) }
  }, [infoOpen])

  // The info popover reports what its caller knew and resolves the rest from
  // the source's own bytes: the image is already on screen, so a same-origin
  // read of it reports the media type and the exact size. An unreadable source
  // (a cross-origin image, an object URL) keeps the caller's own fields.
  useEffect(() => {
    if (!infoOpen || selected === undefined) return
    const { src, mediaType, bytes } = selected
    if ((mediaType !== undefined && bytes !== undefined) || sourceMetadata.has(src) || metadataPending.current.has(src)) return
    metadataPending.current.add(src)
    let live = true
    void fetch(src, { credentials: 'include' }).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      if (!live) return
      setSourceMetadata(previous => new Map(previous).set(src, {
        mediaType: blob.type === '' ? undefined : blob.type,
        bytes: blob.size,
      }))
    }).catch(() => {
      // The popover keeps reporting `unknown` for a source whose bytes it cannot read.
    }).finally(() => { metadataPending.current.delete(src) })
    return () => { live = false }
  }, [infoOpen, selected, sourceMetadata])

  // Pinch, wheel, drag, and double-click magnify the IMAGE and never the layout:
  // an unprevented trackpad pinch is the browser's own ctrl+wheel page zoom, so
  // this layer cancels it, and `.stack` claims touch gestures with
  // `touch-action: none`. Listeners are attached by hand because React registers
  // `wheel` passively, where `preventDefault` is ignored.
  useEffect(() => {
    const gallery = galleryRef.current
    if (gallery === null) return
    // The transform is drawn on the selected image. Its box is the whole stage,
    // and `object-fit: contain` letterboxes the picture inside that box, so the
    // clamp below measures the drawn picture rather than the box: measuring the
    // box would let a drag push the picture out of the stage, because the
    // letterbox travels with it.
    const paint = (settle: boolean): void => {
      const image = gallery.querySelector<HTMLImageElement>('[data-selected] img')
      if (image === null) return
      const { scale, x, y } = view.current
      if (settle) {
        image.setAttribute('data-settling', '')
        window.setTimeout(() => { image.removeAttribute('data-settling') }, SETTLE_MS)
      } else {
        image.removeAttribute('data-settling')
      }
      image.toggleAttribute('data-zoomed', scale > MIN_ZOOM)
      image.style.transform = scale === MIN_ZOOM && x === 0 && y === 0
        ? ''
        : `translate(${String(x)}px, ${String(y)}px) scale(${String(scale)})`
    }
    /** The picture `object-fit: contain` draws inside the stage-sized box. */
    const drawnSize = (image: HTMLImageElement, box: DOMRect): { readonly width: number; readonly height: number } => {
      const ratio = image.naturalWidth / image.naturalHeight
      if (!Number.isFinite(ratio) || ratio <= 0) return { width: box.width, height: box.height }
      return box.width / box.height > ratio
        ? { width: box.height * ratio, height: box.height }
        : { width: box.width, height: box.width / ratio }
    }
    const clamp = (): void => {
      const image = gallery.querySelector<HTMLImageElement>('[data-selected] img')
      const box = gallery.getBoundingClientRect()
      if (image === null) return
      const { scale } = view.current
      const drawn = drawnSize(image, box)
      const maxX = Math.max(0, (drawn.width * scale - box.width) / 2)
      const maxY = Math.max(0, (drawn.height * scale - box.height) / 2)
      view.current.x = Math.min(maxX, Math.max(-maxX, view.current.x))
      view.current.y = Math.min(maxY, Math.max(-maxY, view.current.y))
    }
    // Magnify to `target` with the point under the pointer left where it is.
    const scaleAt = (clientX: number, clientY: number, target: number, settle: boolean): void => {
      const box = gallery.getBoundingClientRect()
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, target))
      view.current.x -= (clientX - (box.left + box.width / 2)) * (next - view.current.scale)
      view.current.y -= (clientY - (box.top + box.height / 2)) * (next - view.current.scale)
      view.current.scale = next
      clamp()
      paint(settle)
    }
    const fit = (settle: boolean): void => {
      view.current = { scale: MIN_ZOOM, x: 0, y: 0 }
      paint(settle)
    }
    /** Controls, and a video's own player, keep their own pointer and wheel behaviour. */
    const onControl = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('button, video') !== null
    const onWheel = (event: WheelEvent): void => {
      if (onControl(event.target)) return
      if (event.ctrlKey) {
        event.preventDefault()
        scaleAt(event.clientX, event.clientY, view.current.scale * Math.exp(-event.deltaY * PINCH_STEP), false)
        return
      }
      if (view.current.scale <= MIN_ZOOM) return
      event.preventDefault()
      view.current.x -= event.deltaX
      view.current.y -= event.deltaY
      clamp()
      paint(false)
    }
    const onDoubleClick = (event: MouseEvent): void => {
      if (onControl(event.target)) return
      event.preventDefault()
      if (view.current.scale > MIN_ZOOM) fit(true)
      else scaleAt(event.clientX, event.clientY, DOUBLE_CLICK_ZOOM, true)
    }
    const pointers = new Map<number, { readonly x: number; readonly y: number }>()
    let pinch: { readonly distance: number; readonly scale: number } | undefined
    let drag: { readonly x: number; readonly y: number } | undefined
    const onPointerDown = (event: PointerEvent): void => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      if (onControl(event.target)) return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()]
        if (a === undefined || b === undefined) return
        pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale: view.current.scale }
        drag = undefined
        return
      }
      if (pointers.size === 1 && view.current.scale > MIN_ZOOM) {
        drag = { x: event.clientX, y: event.clientY }
        gallery.setPointerCapture(event.pointerId)
      }
    }
    const onPointerMove = (event: PointerEvent): void => {
      const previous = pointers.get(event.pointerId)
      if (previous === undefined) return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pinch !== undefined && pointers.size >= 2 && pinch.distance > 0) {
        const [a, b] = [...pointers.values()]
        if (a === undefined || b === undefined) return
        event.preventDefault()
        scaleAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinch.scale * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance), false)
        return
      }
      if (drag === undefined) return
      event.preventDefault()
      view.current.x += event.clientX - drag.x
      view.current.y += event.clientY - drag.y
      drag = { x: event.clientX, y: event.clientY }
      clamp()
      paint(false)
    }
    const onPointerUp = (event: PointerEvent): void => {
      pointers.delete(event.pointerId)
      if (pointers.size < 2) pinch = undefined
      if (pointers.size > 0) return
      drag = undefined
      // A pinch released at almost fit settles at fit instead of a hair above it.
      if (view.current.scale < SETTLE_EPSILON) fit(view.current.scale !== MIN_ZOOM)
    }
    const stop = (event: Event): void => { event.preventDefault() }
    gallery.addEventListener('wheel', onWheel, { passive: false })
    gallery.addEventListener('dblclick', onDoubleClick)
    gallery.addEventListener('pointerdown', onPointerDown)
    gallery.addEventListener('pointermove', onPointerMove)
    gallery.addEventListener('pointerup', onPointerUp)
    gallery.addEventListener('pointercancel', onPointerUp)
    // Safari reports a pinch as its own gesture events; they zoom the page too.
    gallery.addEventListener('gesturestart', stop)
    gallery.addEventListener('gesturechange', stop)
    return () => {
      gallery.removeEventListener('wheel', onWheel)
      gallery.removeEventListener('dblclick', onDoubleClick)
      gallery.removeEventListener('pointerdown', onPointerDown)
      gallery.removeEventListener('pointermove', onPointerMove)
      gallery.removeEventListener('pointerup', onPointerUp)
      gallery.removeEventListener('pointercancel', onPointerUp)
      gallery.removeEventListener('gesturestart', stop)
      gallery.removeEventListener('gesturechange', stop)
    }
  }, [])

  // The magnification belongs to the image it was made on: a step to the next one
  // opens at fit.
  useEffect(() => {
    const image = galleryRef.current?.querySelector<HTMLImageElement>('[data-selected] img')
    view.current = { scale: MIN_ZOOM, x: 0, y: 0 }
    if (image === null || image === undefined) return
    image.removeAttribute('data-zoomed')
    image.removeAttribute('data-settling')
    image.style.transform = ''
  }, [index])

  if (selected === undefined) return null
  const resolved = sourceMetadata.get(selected.src)
  const name = selected.name ?? imageFileName(selected.src)
  const mediaType = selected.mediaType ?? resolved?.mediaType
  const bytes = selected.bytes ?? resolved?.bytes
  const size = bytes === undefined ? labels.unknown : labels.megabytes((bytes / 1_000_000).toFixed(2))
  // Only the entry on show and the one on each side are mounted, so a long gallery loads three originals rather
  // than all of them, and a step still crossfades from a picture already drawn.
  const near = (i: number): boolean => {
    const ahead = (i - index + count) % count
    return ahead <= 1 || ahead === count - 1
  }
  // Each arrow names the entry it moves to, and the download control the entry on show.
  const previous = images[(index - 1 + count) % count]?.kind === 'video' ? labels.previousVideo ?? labels.previous : labels.previous
  const next = images[(index + 1) % count]?.kind === 'video' ? labels.nextVideo ?? labels.next : labels.next
  const video = selected.kind === 'video'
  const download = video ? labels.downloadVideo ?? labels.download : labels.download
  const dialog = video ? labels.dialogVideo ?? labels.dialog : labels.dialog
  const closeLabel = video ? labels.closeVideo ?? labels.close : labels.close
  const info = video ? labels.infoVideo ?? labels.info : labels.info
  const infoType = video ? labels.infoTypeVideo ?? labels.infoType : labels.infoType

  return createPortal(
    <div
      ref={galleryRef}
      className={css.gallery}
      data-closing={closing || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={dialog}
      onAnimationEnd={(event) => { if (closing && event.target === event.currentTarget) onClose() }}
    >
      <div className={css.stack} data-video={selected.kind === 'video' || undefined}>
        {images.map((image, i) => near(i) && (
          <div key={`${image.src}:${i}`} className={css.imageBox} data-selected={i === index || undefined}>
            {image.kind === 'video'
              // Only the selected video is mounted, so stepping away stops it and no other video loads.
              ? i === index && (labels.video === undefined
                ? (
                  <video
                    className={css.image}
                    data-loaded={loaded.has(image.src) || undefined}
                    src={image.src}
                    aria-label={image.alt}
                    controls
                    autoPlay
                    playsInline
                    onLoadedData={() => { setLoaded(previous => new Set(previous).add(image.src)) }}
                  />
                )
                : <LightboxVideo image={image} labels={labels.video} />)
              : (
                <img
                  className={css.image}
                  data-loaded={loaded.has(image.src) || undefined}
                  src={image.src}
                  alt={i === index ? image.alt : ''}
                  draggable={false}
                  onLoad={() => { setLoaded(previous => new Set(previous).add(image.src)) }}
                />
              )}
          </div>
        ))}
      </div>

      {count > 1 && <>
        <Tooltip label={previous} side="right">
          <button type="button" className={`${css.button} ${css.side} ${css.prev}`} aria-label={previous} onClick={() => { step(-1) }}>
            <LightboxIcon><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></LightboxIcon>
          </button>
        </Tooltip>
        <Tooltip label={next} side="left">
          <button type="button" className={`${css.button} ${css.side} ${css.next}`} aria-label={next} onClick={() => { step(1) }}>
            <LightboxIcon><path d="M5 12h14" /><path d="m12 5 7 7-7 7" /></LightboxIcon>
          </button>
        </Tooltip>
      </>}

      <div ref={infoRef} className={css.infoCorner}>
        <Tooltip label={info} side="bottom" disabled={infoOpen}>
          <button
            type="button"
            className={css.button}
            aria-label={info}
            aria-expanded={infoOpen}
            onClick={() => { setInfoOpen(open => !open) }}
          >
            <LightboxIcon><circle cx="12" cy="12" r="10" /><path d="M12 16v-4" /><path d="M12 8h.01" /></LightboxIcon>
          </button>
        </Tooltip>
        {infoOpen && (
          <div className={css.info} role="status">
            <span className={css.infoItem}>
              <span className={css.infoCaption}>{infoType}</span>
              <span className={css.infoValue}>{mediaType ?? labels.unknown}</span>
            </span>
            <span className={css.infoItem}>
              <span className={css.infoCaption}>{labels.infoSize}</span>
              <span className={css.infoValue}>{size}</span>
            </span>
            <span className={css.infoItem}>
              <span className={css.infoCaption}>{labels.infoName}</span>
              <span className={css.infoValue}>{name ?? labels.unknown}</span>
            </span>
          </div>
        )}
      </div>

      <div className={css.actions}>
        {report !== undefined && (
          <Tooltip label={report.label} side="bottom">
            <button type="button" className={css.button} aria-label={report.label} onClick={() => { report.open(Math.min(index, count - 1)) }}>
              {/* lucide `flag` */}
              <LightboxIcon>
                <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><path d="M4 22v-7" />
              </LightboxIcon>
            </button>
          </Tooltip>
        )}
        {share !== undefined && (
          <Tooltip label={share.label} side="bottom">
            <button type="button" className={css.button} aria-label={share.label} onClick={() => { share.open(Math.min(index, count - 1)) }}>
              {/* lucide `share-2` */}
              <LightboxIcon>
                <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
                <path d="m8.59 13.51 6.83 3.98" /><path d="m15.41 6.51-6.82 3.98" />
              </LightboxIcon>
            </button>
          </Tooltip>
        )}
        {chat !== undefined && (
          <Tooltip label={chat.label} side="bottom">
            <button type="button" className={css.button} aria-label={chat.label} onClick={() => { chat.open(Math.min(index, count - 1)) }}>
              {/* lucide `message-circle-text` */}
              <LightboxIcon>
                <path d="M3.086 17.509a2 2 0 0 0-.094-1.167 10 10 0 1 1 4.777 4.719 2 2 0 0 0-1.099-.092l-3.413.998a1 1 0 0 1-1.236-1.168z" />
                <path d="M8 12h9" /><path d="M8 16h5" /><path d="M8 8h7" />
              </LightboxIcon>
            </button>
          </Tooltip>
        )}
        <Tooltip label={download} side="bottom">
          <button
            type="button" className={css.button} aria-label={download}
            // A clip saves straight from its stored address, as the video player's own save does.
            onClick={() => { if (selected.kind === 'video') saveClip(selected.src, downloadName(selected)); else void saveImage(selected) }}
          >
            <LightboxIcon><path d="M12 17V3" /><path d="m6 11 6 6 6-6" /><path d="M19 21H5" /></LightboxIcon>
          </button>
        </Tooltip>
        <Tooltip label={closeLabel} side="bottom">
          <button ref={closeRef} type="button" className={css.button} aria-label={closeLabel} onClick={close}>
            <LightboxIcon><path d="M18 6 6 18" /><path d="m6 6 12 12" /></LightboxIcon>
          </button>
        </Tooltip>
      </div>
    </div>,
    document.body,
  )
}
