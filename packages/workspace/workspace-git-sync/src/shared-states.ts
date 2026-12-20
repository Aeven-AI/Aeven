/**
 * The states of a work tree this device published, which tell what each of two devices changed since they last held the
 * same: a file only one of them changed, removed, or put back as committed is that device's to decide.
 * @module @aeven/workspace-git-sync/shared-states
 */

/**
 * The time of each device's latest work a copy of a repository holds, by device id. A checkpoint brings something new
 * to a copy when it holds later work of any device than the copy does, and replaces the copy's work only when it
 * holds all of it.
 */
export type Seen = Readonly<Record<string, number>>

/** The files a work tree holds differently from its commit, each with its content's digest; empty for a deleted file. */
export type Changes = Readonly<Record<string, string>>

/** A state of a work tree as this device published it. */
export interface SharedState {
  /** The checkpoint's content address. */
  id: string
  /** The work it held when it was first published. */
  seen: Seen
  files: Changes
}

/** How many of the latest states stay, besides the ones other devices still build on. */
const LATEST = 20
/** How many files the latest states may name together; more of them keep fewer states. */
const LATEST_FILES = 10_000

/**
 * Whether work holds later work of any device than other work does.
 * @param work - the work asked about.
 * @param than - the work it is compared with.
 * @returns whether it brings something new.
 */
export function brings(work: Seen, than: Seen): boolean {
  return Object.entries(work).some(([device, at]) => at > (than[device] ?? 0))
}

/**
 * The latest published state a checkpoint builds on.
 * @param states - this device's published states, oldest first.
 * @param seen - the work the checkpoint holds.
 * @returns the state, or undefined when the checkpoint holds none of them.
 */
export function baseOf(states: readonly SharedState[], seen: Seen): SharedState | undefined {
  return states.findLast(state => !brings(state.seen, seen))
}

/**
 * Add a state just published.
 * @param states - the states so far, oldest first.
 * @param state - the new one.
 * @param others - the work each other device's latest checkpoint holds, whose base stays however old it is.
 * @returns the states to keep, oldest first.
 */
export function withState(states: readonly SharedState[], state: SharedState, others: readonly Seen[]): SharedState[] {
  const all = [...states, state]
  const needed = new Set(others.map(seen => baseOf(all, seen)))
  let files = 0
  const kept: SharedState[] = []
  for (const [index, entry] of all.toReversed().entries()) {
    files += Object.keys(entry.files).length
    if (index === 0 || (index < LATEST && files <= LATEST_FILES) || needed.has(entry)) kept.push(entry)
  }
  return kept.toReversed()
}

/**
 * Which device decides about each file of the state both held last.
 * @param base - that state's changes.
 * @param here - this device's changes now.
 * @param there - the other device's changes now.
 * @returns the files only this device changed since, and the ones only the other device did.
 */
export function decided(base: Changes, here: Changes, there: Changes): { here: string[]; there: string[] } {
  const files = Object.keys(base).filter(file => here[file] !== there[file])
  return {
    here: files.filter(file => there[file] === base[file]),
    there: files.filter(file => here[file] === base[file]),
  }
}
