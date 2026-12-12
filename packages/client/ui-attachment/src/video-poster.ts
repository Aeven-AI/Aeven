/** Video attachments: which files the trays show as videos, and the still each one's tile shows. */

import { useEffect, useState } from 'react'

/** Extensions of videos a browser plays, for an upload whose browser declared no media type. */
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv'])

/** Longer edge of a poster, in pixels: two tile heights, sharp on a 2x screen. */
const POSTER_EDGE = 320

/** How long a poster may take before the tile gives up on it and shows its play mark alone. */
const POSTER_TIMEOUT_MS = 15_000

/** Posters kept in memory; the least recently drawn goes first. */
const POSTER_MEMORY_LIMIT = 200

/** Posters kept in browser storage for later visits; the least recently kept goes first. */
const POSTER_STORAGE_LIMIT = 100

/** Videos decoded at once for their posters; the others wait their turn. */
const POSTER_DECODERS = 3

/**
 * Whether one attachment is a video the trays show as a playable tile.
 * @param name - display name including its extension, or undefined.
 * @param mediaType - browser-declared or stored media type, possibly empty.
 * @returns true for a video.
 */
export function isVideoAttachment(name: string | undefined, mediaType: string | undefined): boolean {
  if ((mediaType ?? '').trim().toLowerCase().startsWith('video/')) return true
  const lower = (name ?? '').toLowerCase()
  const dot = lower.lastIndexOf('.')
  return dot > 0 && VIDEO_EXTENSIONS.has(lower.slice(dot + 1))
}

/** Posters already made or in progress, by video URL, least recently drawn first. */
const posters = new Map<string, Promise<string>>()

/**
 * Remember a poster in memory as the most recently drawn, forgetting the least recently drawn beyond the limit.
 * @param src - the video URL.
 * @param poster - its poster, made or in progress.
 */
function remember(src: string, poster: Promise<string>): void {
  posters.delete(src)
  posters.set(src, poster)
  for (const oldest of posters.keys()) {
    if (posters.size <= POSTER_MEMORY_LIMIT) break
    posters.delete(oldest)
  }
}

/** Browser-storage key prefix of a stored original's poster, so a revisit draws it without fetching the video. */
const STORED_POSTER_PREFIX = 'avn-video-poster:'

/** Browser-storage key of the stored posters' URLs, least recently kept first. */
const STORED_POSTER_INDEX = 'avn-video-posters'

/**
 * The poster stored for a URL in an earlier visit.
 * @param src - a stored original's URL.
 * @returns the poster, or undefined when none is stored or storage is unavailable.
 */
function storedPoster(src: string): string | undefined {
  try {
    return localStorage.getItem(STORED_POSTER_PREFIX + src) ?? undefined
  } catch {
    // Storage blocked or unavailable: the poster is made from the video instead.
    return undefined
  }
}

/**
 * Keep a stored original's poster for later visits; an object URL lives only for this page, so it is never kept.
 * @param src - the video URL.
 * @param poster - its poster.
 */
function keepPoster(src: string, poster: string): void {
  if (src.startsWith('blob:')) return
  try {
    const kept = storedIndex().filter(url => url !== src)
    kept.push(src)
    // Full storage gives up the oldest posters first, then this one if nothing else is left to give up.
    for (;;) {
      while (kept.length > POSTER_STORAGE_LIMIT) localStorage.removeItem(STORED_POSTER_PREFIX + (kept.shift() ?? ''))
      try {
        localStorage.setItem(STORED_POSTER_PREFIX + src, poster)
        break
      } catch (error) {
        if (kept.length <= 1) throw error
        localStorage.removeItem(STORED_POSTER_PREFIX + (kept.shift() ?? ''))
      }
    }
    localStorage.setItem(STORED_POSTER_INDEX, JSON.stringify(kept))
  } catch {
    // Storage full or blocked: the poster is made again on the next visit.
  }
}

/**
 * The URLs of the posters kept in browser storage, read from the index this module writes.
 * @returns the URLs, least recently kept first; empty when the index is missing or unreadable.
 */
function storedIndex(): string[] {
  try {
    const raw = localStorage.getItem(STORED_POSTER_INDEX)
    // Posters kept before the index existed are found by their keys, so they are given up like any other.
    if (raw === null) {
      return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')
        .filter(key => key.startsWith(STORED_POSTER_PREFIX))
        .map(key => key.slice(STORED_POSTER_PREFIX.length))
    }
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === 'string') : []
  } catch {
    // A torn or foreign value: the index starts again, and posters it no longer names stay until storage is cleared.
    return []
  }
}

/** Decoders in use, and the posters waiting for one. */
let decoding = 0
const decoderQueue: Array<() => void> = []

/**
 * Run one poster's decode once fewer than {@link POSTER_DECODERS} run.
 * @param decode - makes the poster.
 * @returns the poster.
 */
async function withDecoder(decode: () => Promise<string>): Promise<string> {
  while (decoding >= POSTER_DECODERS) await new Promise<void>((resolve) => { decoderQueue.push(resolve) })
  decoding += 1
  try {
    return await decode()
  } finally {
    decoding -= 1
    decoderQueue.shift()?.()
  }
}

/**
 * Whether a video URL is served from another origin, which needs a CORS request for its frame to be readable.
 * @param src - the video URL.
 * @returns true for a cross-origin URL.
 */
function crossOrigin(src: string): boolean {
  if (src.startsWith('blob:') || src.startsWith('data:')) return false
  try {
    return new URL(src, document.baseURI).origin !== window.location.origin
  } catch {
    // An unparseable URL is treated as same-origin; the browser reports the failure as a load error.
    return false
  }
}

/**
 * The first frame of a video as a JPEG data URL, made once per URL.
 * @param src - an object URL or a same-origin URL of the video.
 * @returns the poster; rejects when the browser cannot decode the video or the frame cannot be read.
 */
export function videoPoster(src: string): Promise<string> {
  const known = posters.get(src)
  if (known !== undefined) {
    remember(src, known)
    return known
  }
  const stored = storedPoster(src)
  if (stored !== undefined) {
    const ready = Promise.resolve(stored)
    remember(src, ready)
    return ready
  }
  const made = withDecoder(() => decodePoster(src))
  remember(src, made)
  made.then((poster) => { keepPoster(src, poster) }, () => { if (posters.get(src) === made) posters.delete(src) })
  return made
}

/**
 * Decode a video's first frame into a JPEG data URL.
 * @param src - the video URL.
 * @returns the poster; rejects when the browser cannot decode the video or the frame cannot be read.
 */
function decodePoster(src: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const video = document.createElement('video')
    const timer = window.setTimeout(() => { finish(new Error('video poster timed out')) }, POSTER_TIMEOUT_MS)
    function finish(error: Error | null, poster?: string): void {
      window.clearTimeout(timer)
      video.removeAttribute('src')
      video.load()
      if (error === null && poster !== undefined) resolve(poster)
      else reject(error ?? new Error('video poster failed'))
    }
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    // A same-origin request keeps the browser's ordinary cache, so the gallery's player reuses these bytes.
    if (crossOrigin(src)) video.crossOrigin = 'anonymous'
    // A frame a moment in avoids the black first frame many encoders start with.
    video.addEventListener('loadedmetadata', () => {
      video.currentTime = Number.isFinite(video.duration) ? Math.min(0.1, video.duration / 2) : 0
    }, { once: true })
    video.addEventListener('seeked', () => {
      const scale = Math.min(1, POSTER_EDGE / Math.max(video.videoWidth, video.videoHeight, 1))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
      try {
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
        finish(null, canvas.toDataURL('image/jpeg', 0.82))
      } catch (error) {
        // A video served without CORS taints the canvas; the tile keeps its play mark alone.
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    }, { once: true })
    video.addEventListener('error', () => { finish(new Error('video could not be decoded')) }, { once: true })
    video.src = src
  })
}

/**
 * Posters for the given video URLs, made in the background as the URLs appear.
 * @param sources - video URLs; null entries are skipped.
 * @returns each finished URL's poster, or null when the browser could not make it; a URL still in progress is absent.
 */
export function useVideoPosters(sources: readonly (string | null)[]): ReadonlyMap<string, string | null> {
  // A poster stored in an earlier visit is drawn on the first render, with no loader in between.
  const [states, setStates] = useState<ReadonlyMap<string, string | null>>(() => new Map(sources.flatMap((src) => {
    const stored = src === null ? undefined : storedPoster(src)
    return src === null || stored === undefined ? [] : [[src, stored] as const]
  })))
  const key = sources.filter((src): src is string => src !== null).join('\n')
  useEffect(() => {
    const wanted = key === '' ? [] : key.split('\n')
    // Cleared when the URLs change or the tray unmounts, so a late poster sets no state.
    const run = { live: true }
    for (const src of wanted) {
      videoPoster(src).then(
        (poster) => { if (run.live) setStates(previous => new Map(previous).set(src, poster)) },
        () => { if (run.live) setStates(previous => new Map(previous).set(src, null)) },
      )
    }
    return () => { run.live = false }
  }, [key])
  return states
}
