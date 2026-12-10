/** Clip playback chrome: flat faces with dark glyphs over the clip's lower edge. @module */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  IconLucideArrowDownToLine, IconLucideEllipsisVertical, IconLucideMaximize2, IconLucideMinimize2,
  IconLucidePause, IconLucidePlay, IconLucideVolume2, IconLucideVolumeX,
} from './icons/index.tsx'
import { Tooltip } from './Tooltip.tsx'
import { useNarrowerThan } from './useNarrowerThan.ts'
import { usePopupMotion } from './usePopupMotion.ts'
import type { VideoPlayerLabels } from './VideoPlayer.tsx'
import { Spinner } from './Spinner.tsx'
import { seekClip, toggleClip, toggleFullscreen } from './video-playback.ts'
import type { ClipMedia } from './video-playback.ts'
import css from './VideoControls.module.css'

/** Bar width in px below which the time readout gives its room to the scrubber. */
const COMPACT_BAR_PX = 360

/**
 * Whether focus arrived the way a keyboard brings it. A browser without
 * `:focus-visible` focuses these controls only from the keyboard, since its
 * buttons take no focus on click and the level's input takes no pointer.
 * @param target - the element that received focus.
 * @returns whether the focus should show the control's keyboard state.
 */
function keyboardFocused(target: Element): boolean {
  return !CSS.supports('selector(:focus-visible)') || target.matches(':focus-visible')
}

/** A run of seconds as `m:ss`; a clip whose metadata has not loaded shows none. */
function clockTime(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** Props of one clip's playback chrome. */
export interface VideoControlsProps {
  /** The clip's own element, or another element with the same playback members. */
  video: ClipMedia
  /** The element the clip plays in, which takes the full-screen request. */
  player: HTMLDivElement
  /** Whether the element is playing, from its own events. */
  playing: boolean
  /** Whether playback has left the pointer alone long enough to clear the chrome. */
  idle: boolean
  /** Playback position in seconds, from the element's own events and seeks. */
  current: number
  /** Clip length in seconds, `NaN` until its metadata loads. */
  duration: number
  /** Runs the save menu's one row: a download, or a feature's own save such as an export. */
  onDownload: () => void
  /** Whether that save is still running; the save disc shows progress and stays closed meanwhile. */
  busy?: boolean
  /** Reports a seek, so the readout and scrubber follow the same position. */
  onSeek: (seconds: number) => void
  /** The owning feature's chrome sentences. */
  labels: VideoPlayerLabels
  /** Whether to offer the full-screen disc; a player already filling the screen leaves it out. */
  fullscreenControl?: boolean
}

/**
 * The controls over a generated clip: the play disc, the elapsed readout, the
 * scrubber, the volume disc with its level slider rising out of it, the save
 * popup, and the full-screen disc. The clip's own events drive every face, and
 * the bar clears itself while a playing clip is left alone.
 * @param props - the clip and its player, element-driven playback state, the save name, the seek report, and translator.
 * @returns the clip's playback chrome.
 */
export function VideoControls({
  video, player, playing, idle, current, duration, onDownload, busy = false, onSeek, labels, fullscreenControl = true,
}: VideoControlsProps) {
  const [muted, setMuted] = useState(video.muted)
  // A media that carries no level offers mute alone, at full level.
  const hasLevel = video.volume !== undefined
  const [volume, setVolume] = useState(video.volume ?? 1)
  const [fullscreen, setFullscreen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveCard, setSaveCard] = useState<CSSProperties | null>(null)
  const [volumeOpen, setVolumeOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const controlsRef = useRef<HTMLDivElement>(null)
  // The bar follows its own width, not the viewport's: a small player on a wide
  // screen drops the readout the same way a phone does.
  const compact = useNarrowerThan(controlsRef, COMPACT_BAR_PX)
  const saveRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const saveMotion = usePopupMotion(saveOpen, cardRef)
  const volumeRef = useRef<HTMLSpanElement>(null)
  const trackRef = useRef<HTMLSpanElement>(null)
  // Full screen is a document-level state: the browser's own escape key and
  // gesture leave it without this component running anything.
  useEffect(() => {
    const sync = (): void => { setFullscreen(document.fullscreenElement === player) }
    document.addEventListener('fullscreenchange', sync)
    return () => { document.removeEventListener('fullscreenchange', sync) }
  }, [player])

  // One level for one sound: a muted clip and a clip at zero are the same
  // silence to every face of this bar.
  const silent = muted || volume === 0

  // Only a media without a level mutes from the disc; a media with one is
  // silenced by taking its level to the bottom.
  const toggleMute = (): void => {
    video.muted = !silent
    setMuted(video.muted)
  }

  const setLevel = (level: number): void => {
    video.volume = level
    video.muted = level === 0
    setVolume(level)
    setMuted(video.muted)
  }

  // The level under a pointer: the track's bottom is silence and its top full
  // sound. The track follows the pointer itself because a range input turned
  // upright does not follow a finger drag in every browser.
  const levelAt = (clientY: number): number => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (rect === undefined || rect.height === 0) return video.volume ?? 1
    return Math.min(1, Math.max(0, (rect.bottom - clientY) / rect.height))
  }

  // A tap opens the level pill and a second tap, a tap elsewhere, or the
  // escape key closes it; touch screens have no hover to open it. A mouse
  // leaving the disc closes it too, since hover is what kept it open.
  useEffect(() => {
    if (!volumeOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setVolumeOpen(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (volumeRef.current?.contains(event.target as Node) === true) return
      setVolumeOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [volumeOpen])

  // The save card is the composer's own popup, placed like one: fixed above the
  // disc it belongs to, because the clip's frame clips every child it holds.
  useEffect(() => {
    if (!saveOpen) return
    const place = (): void => {
      const rect = saveRef.current?.getBoundingClientRect()
      if (rect === undefined) return
      setSaveCard({ right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.top + 8 })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSaveOpen(false)
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (saveRef.current?.contains(target) === true) return
      if (cardRef.current?.contains(target) === true) return
      setSaveOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [saveOpen])

  // A clip that cleared its own chrome takes the card with it: the disc the card
  // belongs to is no longer on the clip.
  useEffect(() => {
    if (!idle) return
    setSaveOpen(false)
    setVolumeOpen(false)
  }, [idle])

  const download = (): void => {
    setSaveOpen(false)
    onDownload()
  }

  const playLabel = playing ? labels.pause : labels.play
  const muteLabel = silent ? labels.unmute : labels.mute
  const fullscreenLabel = fullscreen ? labels.exitFullscreen : labels.fullscreen
  const total = Number.isFinite(duration) ? duration : 0
  const level = silent ? 0 : volume
  return (
    <div
      ref={controlsRef}
      className={css.controls}
      data-video-controls=""
      data-idle={idle ? 'true' : undefined}
      data-compact={compact ? 'true' : undefined}
    >
      <Tooltip label={playLabel} side="top">
        <button
          type="button"
          className={css.play}
          data-video-toggle-play=""
          aria-label={playLabel}
          onClick={() => { toggleClip(video) }}
        >
          {playing ? <IconLucidePause /> : <IconLucidePlay />}
        </button>
      </Tooltip>
      <span className={css.time} data-video-time="">{clockTime(current)} / {clockTime(duration)}</span>
      <span className={css.seekBox}>
        <span className={css.trackRail} />
        <span
          className={css.trackFill}
          data-video-progress=""
          style={{ '--track-progress': `${total > 0 ? Math.min(100, (current / total) * 100) : 0}%` } as CSSProperties}
        />
        <input
          type="range"
          className={css.slider}
          data-video-seek=""
          min={0}
          max={total}
          step="any"
          value={current}
          aria-label={labels.seek}
          onChange={(event) => {
            const seconds = Number(event.currentTarget.value)
            seekClip(video, seconds)
            onSeek(seconds)
          }}
        />
      </span>
      {/* The level lives inside the volume disc: tapping, hovering or focusing
          the disc grows it upward into a pill that holds the vertical slider,
          so the bar spends one disc's width on sound at every size. The pill is
          the tooltip's own place, so a disc with a level shows no bubble. */}
      <span
        ref={volumeRef}
        className={css.volume}
        data-video-volume-group=""
        data-open={volumeOpen ? 'true' : undefined}
        data-dragging={dragging ? 'true' : undefined}
        data-keyboard={keyboard ? 'true' : undefined}
        onFocus={(event) => { if (keyboardFocused(event.target)) setKeyboard(true) }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setKeyboard(false)
        }}
        onPointerLeave={(event) => { if (event.pointerType === 'mouse') setVolumeOpen(false) }}
      >
        <Tooltip label={muteLabel} side="top" disabled={hasLevel}>
          <button
            type="button"
            className={css.control}
            data-video-toggle-mute={hasLevel ? undefined : ''}
            data-video-volume-toggle={hasLevel ? '' : undefined}
            aria-label={hasLevel ? labels.volume : muteLabel}
            aria-expanded={hasLevel ? volumeOpen : undefined}
            onClick={hasLevel ? () => { setVolumeOpen(!volumeOpen) } : toggleMute}
          >
            {silent ? <IconLucideVolumeX /> : <IconLucideVolume2 />}
          </button>
        </Tooltip>
        {hasLevel && <span className={css.volumePanel}>
          <span
            ref={trackRef}
            className={css.levelTrack}
            style={{ '--track-progress': `${level * 100}%` } as CSSProperties}
            onPointerDown={(event) => {
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              setDragging(true)
              setLevel(levelAt(event.clientY))
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) setLevel(levelAt(event.clientY))
            }}
            onLostPointerCapture={() => { setDragging(false) }}
          >
            <span className={css.levelRail} />
            <span className={css.levelFill} data-video-volume-level="" />
            <input
              type="range"
              className={css.levelInput}
              data-video-volume=""
              min={0}
              max={1}
              step={0.05}
              value={level}
              aria-label={labels.volume}
              onChange={(event) => { setLevel(Number(event.currentTarget.value)) }}
            />
            <span className={css.levelThumb} />
          </span>
        </span>}
      </span>
      <Tooltip label={labels.save} side="top">
        <button
          ref={saveRef}
          type="button"
          className={css.control}
          data-video-save=""
          aria-label={labels.save}
          aria-haspopup="menu"
          aria-expanded={saveOpen}
          aria-busy={busy || undefined}
          onClick={() => { if (!busy) setSaveOpen(!saveOpen) }}
        >
          {busy ? <Spinner /> : <IconLucideEllipsisVertical />}
        </button>
      </Tooltip>
      {saveMotion.present && saveCard !== null && createPortal(
        <div
          className={`${css.saveCard} ${saveMotion.className}`}
          ref={cardRef}
          role="menu" aria-label={labels.save} style={saveCard}
          {...saveMotion.props}>
          <button
            type="button"
            role="menuitem"
            className={css.saveRow}
            data-video-download=""
            onClick={download}
          >
            <span className={css.saveRowIcon} aria-hidden>
              <IconLucideArrowDownToLine className={css.saveRowGlyph} />
            </span>
            <span className={css.saveRowLabel}>{labels.download}</span>
          </button>
        </div>,
        document.body,
      )}
      {fullscreenControl && (
        <Tooltip label={fullscreenLabel} side="top">
          <button
            type="button"
            className={css.control}
            data-video-toggle-fullscreen=""
            aria-label={fullscreenLabel}
            onClick={() => { toggleFullscreen(player) }}
          >
            {fullscreen ? <IconLucideMinimize2 /> : <IconLucideMaximize2 />}
          </button>
        </Tooltip>
      )}
    </div>
  )
}
