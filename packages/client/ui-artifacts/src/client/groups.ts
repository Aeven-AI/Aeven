/** Date groups of the Artifacts grid: Today, Yesterday, Previous 7 days, Previous 30 days, then one group per month. */
import type { Artifact } from '@aeven/host-artifacts/types'

/** The fixed groups, newest first; an older artifact falls in its calendar month. */
export type FixedGroup = 'today' | 'yesterday' | 'week' | 'month'

/** One group of the grid. */
export interface ArtifactGroup {
  /** Stable key: a fixed group's name, or `YYYY-MM` for a calendar month. */
  readonly key: string
  /** The fixed group, absent for a calendar month. */
  readonly fixed?: FixedGroup | undefined
  /** A time inside a calendar-month group, for naming it; absent for a fixed group. */
  readonly monthOf?: number | undefined
  /** The group's artifacts, newest first. */
  readonly items: readonly Artifact[]
}

const DAY_MS = 86_400_000

/**
 * When an artifact was last made or changed: an app the Session edited after making it is dated by that edit.
 * @param artifact - the artifact.
 * @returns the later of its creation and its last edit, in Unix epoch milliseconds.
 */
export function datedAt(artifact: Artifact): number {
  return Math.max(artifact.createdAt, artifact.edited ?? 0)
}

/**
 * Split artifacts into date groups by local calendar days, each dated by {@link datedAt}.
 * @param artifacts - the artifacts in any order.
 * @param now - the current time, in Unix epoch milliseconds.
 * @returns the non-empty groups, newest first.
 */
export function groupByDate(artifacts: readonly Artifact[], now: number): ArtifactGroup[] {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.getTime()
  const fixedOf = (time: number): FixedGroup | undefined => {
    if (time >= today) return 'today'
    if (time >= today - DAY_MS) return 'yesterday'
    if (time >= today - 7 * DAY_MS) return 'week'
    if (time >= today - 30 * DAY_MS) return 'month'
    return undefined
  }
  const groups = new Map<string, { fixed?: FixedGroup; monthOf?: number; items: Artifact[] }>()
  for (const artifact of [...artifacts].sort((a, b) => datedAt(b) - datedAt(a))) {
    const at = datedAt(artifact)
    const fixed = fixedOf(at)
    const date = new Date(at)
    const key = fixed ?? `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}`
    const group = groups.get(key)
    if (group !== undefined) group.items.push(artifact)
    else groups.set(key, fixed === undefined ? { monthOf: at, items: [artifact] } : { fixed, items: [artifact] })
  }
  return [...groups].map(([key, group]) => ({ key, ...group }))
}

/**
 * A list with one conversation's artifacts replaced, newest first.
 * @param items - the list.
 * @param sessionId - the conversation whose artifacts changed.
 * @param next - all of that conversation's artifacts now.
 * @returns the new list.
 */
export function withSession(items: readonly Artifact[], sessionId: Artifact['sessionId'], next: readonly Artifact[]): Artifact[] {
  return [...items.filter(item => item.sessionId !== sessionId), ...next].sort((a, b) => datedAt(b) - datedAt(a))
}

/**
 * A freshly read list that keeps what is already shown: an artifact that did not change stays the same object, and a
 * list that did not change stays the same list, so the page draws nothing again for it.
 * @param shown - the list on screen.
 * @param read - the list just read.
 * @returns `shown` when both hold the same artifacts in the same order, else `read` with unchanged artifacts from `shown`.
 */
export function keepingSame(shown: readonly Artifact[], read: readonly Artifact[]): readonly Artifact[] {
  const known = new Map(shown.map(item => [item.id, item]))
  const items = read.map((item) => {
    const before = known.get(item.id)
    return before !== undefined && JSON.stringify(before) === JSON.stringify(item) ? before : item
  })
  return items.length === shown.length && items.every((item, index) => item === shown[index]) ? shown : items
}

/**
 * A list's artifacts by conversation, each conversation's in the list's order.
 * @param items - the list.
 * @returns each conversation's artifacts.
 */
export function bySession(items: readonly Artifact[]): Map<Artifact['sessionId'], Artifact[]> {
  const sessions = new Map<Artifact['sessionId'], Artifact[]>()
  for (const item of items) {
    const own = sessions.get(item.sessionId)
    if (own === undefined) sessions.set(item.sessionId, [item])
    else own.push(item)
  }
  return sessions
}
