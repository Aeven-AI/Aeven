/**
 * The Created list kept in the browser between page loads, one record per signed-in account, so a reloaded page
 * shows its cards before the Host has answered. The record also holds the card pictures' revision, which the
 * picture addresses carry, and how each picture settled, so a kept card paints at once from the browser's cache.
 * The Host's fresh list replaces the kept one as soon as it arrives.
 */
import type { Artifact } from '@aeven/host-artifacts/types'

/** Format of the stored record; a record of another format is ignored. */
const FORMAT = 1

/** How long a change waits before it is written, so a burst of changes is written once. */
const WRITE_DELAY_MS = 500

/** Picture outcomes kept at most; the oldest are dropped first, so the record does not grow with files long gone. */
const PICTURES_KEPT = 4000

/**
 * How one card's picture settled: the index of the candidate address that loaded, or the number of candidates when
 * none did, and the card's ground colour.
 */
export type PictureOutcome = readonly [attempt: number, ground?: string]

/** What is kept for one account. */
export interface Kept {
  /** The card pictures' revision, as the Host last stated it. */
  revision?: string | undefined
  /** The last complete list. */
  items?: readonly Artifact[] | undefined
  /** Each picture's outcome, by the key of its candidate addresses. */
  pictures: Map<string, PictureOutcome>
}

/** The kinds a stored item may name. */
const KINDS: ReadonlySet<string> = new Set(['document', 'slides', 'pdf', 'page', 'image', 'video', 'motion'])

/** The storage key of the signed-in account's record; one shared record where nobody is signed in. */
function storageKey(): string {
  const reader = (globalThis as { __AVN_AEVEN_READER__?: { readonly userId?: string } }).__AVN_AEVEN_READER__
  return `aeven.created.${reader?.userId ?? 'local'}`
}

/** Whether a stored value has the fields a card reads. */
function isArtifact(value: unknown): value is Artifact {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && typeof item.sessionId === 'string' && typeof item.path === 'string'
    && typeof item.name === 'string' && typeof item.title === 'string' && typeof item.createdAt === 'number'
    && typeof item.kind === 'string' && KINDS.has(item.kind)
}

/**
 * A short key for a long one, so a thousand picture addresses cost little storage.
 * @param text - the key of a picture's candidate addresses.
 * @returns a 53-bit hash in base 36.
 */
export function shortKey(text: string): string {
  let high = 0xdeadbeef
  let low = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    high = Math.imul(high ^ code, 2654435761)
    low = Math.imul(low ^ code, 1597334677)
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909)
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909)
  return (4294967296 * (2097151 & low) + (high >>> 0)).toString(36)
}

/**
 * Read the signed-in account's record.
 * @returns what was kept; empty when nothing was, or the browser refuses storage, or the record is unreadable.
 */
export function readKept(): Kept {
  const kept: Kept = { pictures: new Map() }
  let raw: string | null
  try {
    raw = localStorage.getItem(storageKey())
  } catch {
    // A browser that refuses storage keeps nothing; the page reads the Host as before.
    return kept
  }
  if (raw === null) return kept
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // A record cut short by a full disk or another build is as good as none.
    return kept
  }
  if (typeof parsed !== 'object' || parsed === null) return kept
  const record = parsed as { format?: unknown; revision?: unknown; items?: unknown; pictures?: unknown }
  if (record.format !== FORMAT) return kept
  if (typeof record.revision === 'string') kept.revision = record.revision
  if (Array.isArray(record.items)) kept.items = record.items.filter(isArtifact)
  if (typeof record.pictures === 'object' && record.pictures !== null) {
    for (const [key, value] of Object.entries(record.pictures)) {
      if (!Array.isArray(value) || typeof value[0] !== 'number') continue
      kept.pictures.set(key, typeof value[1] === 'string' ? [value[0], value[1]] : [value[0]])
    }
  }
  return kept
}

/** The pending write, when one is scheduled. */
let pending: ReturnType<typeof setTimeout> | undefined

/**
 * Write the record soon; calls within the delay are written once, with the state at that time.
 * @param kept - the live record, read when the write runs.
 */
export function writeKeptSoon(kept: Kept): void {
  if (pending !== undefined) return
  pending = setTimeout(() => {
    pending = undefined
    for (const key of kept.pictures.keys()) {
      if (kept.pictures.size <= PICTURES_KEPT) break
      kept.pictures.delete(key)
    }
    const body = JSON.stringify({
      format: FORMAT,
      ...kept.revision === undefined ? {} : { revision: kept.revision },
      ...kept.items === undefined ? {} : { items: kept.items },
      pictures: Object.fromEntries(kept.pictures),
    })
    try {
      localStorage.setItem(storageKey(), body)
    } catch {
      // Storage that is full or refused keeps the previous record; the page still works from the Host.
    }
  }, WRITE_DELAY_MS)
}
