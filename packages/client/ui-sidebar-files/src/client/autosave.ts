/**
 * Saving an edited file without a save button: an edit saves once typing pauses, ⌘S/Ctrl+S saves at once, and a
 * save names the version the edit started from, so a file that changed elsewhere in the meantime (the agent, another
 * device) is never overwritten unasked. A change on disk while nothing is unsaved simply loads.
 * @module
 */

import type { WorkspaceFileVersion } from '@aeven/api-workspace-files/types'
import { assertNever } from '@aeven/util-values'

/** Where the open file's edits stand. */
export type SaveState =
  /** Everything typed is on disk. */
  | { readonly kind: 'saved' }
  /** Edits wait for typing to pause. */
  | { readonly kind: 'dirty' }
  /** A save is on its way. */
  | { readonly kind: 'saving' }
  /** The file changed on disk while edits were unsaved; `version` is its content now, null when it was removed. */
  | { readonly kind: 'conflict'; readonly version: WorkspaceFileVersion | null }
  /** The last save failed; the next edit or save tries again. */
  | { readonly kind: 'failed'; readonly message: string }

/** How one save ended. */
export type SaveOutcome =
  | { readonly kind: 'saved'; readonly version: WorkspaceFileVersion }
  | { readonly kind: 'conflict'; readonly version: WorkspaceFileVersion | null }
  | { readonly kind: 'failed'; readonly message: string }

/** What an autosaver needs from its file and its editor. */
export interface AutosaveOptions {
  /** The version the editor's text was loaded from. */
  readonly base: WorkspaceFileVersion
  /** How long typing pauses before a save, in milliseconds. */
  readonly delayMs: number
  /** The editor's whole text now. */
  readonly read: () => string
  /**
   * Write the text if the file is still at `base`.
   * @param text - the whole content.
   * @param base - the version the edit started from.
   * @returns how the save ended.
   */
  readonly save: (text: string, base: WorkspaceFileVersion) => Promise<SaveOutcome>
  /**
   * Called whenever the state changes.
   * @param state - the new state.
   */
  readonly onState: (state: SaveState) => void
}

/** The autosaver of one open file. */
export interface Autosave {
  /** The state now. */
  readonly state: () => SaveState
  /** Report an edit; a save follows once typing pauses. */
  readonly edited: () => void
  /** Save at once when anything is unsaved, as ⌘S does and as closing the file does; resolves once settled. */
  readonly flush: () => Promise<void>
  /**
   * Report the file as loaded from disk again, such as after a change the workspace watcher saw.
   * @param version - the version on disk.
   * @returns `replace` when the editor should show the new content, `keep` when it keeps its own: the version is the
   * editor's own, or unsaved edits hold, which becomes a conflict.
   */
  readonly external: (version: WorkspaceFileVersion) => 'replace' | 'keep'
  /**
   * The reader chose the file on disk over their edits: the editor now shows the content at `version`.
   * @param version - the version the editor reloaded.
   */
  readonly reloaded: (version: WorkspaceFileVersion) => void
  /** The reader chose their edits over the file on disk: save them over the version now there. */
  readonly keepMine: () => Promise<void>
  /** Stop the pending timer; nothing saves after this. */
  readonly dispose: () => void
}

/**
 * Create the autosaver of one open file.
 * @param options - the file's base version, the pause, and the editor's and the Host's operations.
 * @returns the autosaver.
 */
export function createAutosave(options: AutosaveOptions): Autosave {
  let base = options.base
  let state: SaveState = { kind: 'saved' }
  let timer: ReturnType<typeof setTimeout> | undefined
  // What happened while the save in flight was on its way: an edit, which the next save must carry, and a disk version
  // reported meanwhile, settled once the save tells whether it is the editor's own. Each save starts a fresh record.
  let during: { edited: boolean; seen: WorkspaceFileVersion | undefined } = { edited: false, seen: undefined }
  let running: Promise<void> | undefined
  let disposed = false

  const set = (next: SaveState): void => {
    state = next
    options.onState(next)
  }
  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const schedule = (): void => {
    cancel()
    if (!disposed) timer = setTimeout(() => { void flush() }, options.delayMs)
  }

  const run = async (): Promise<void> => {
    cancel()
    const flight: typeof during = { edited: false, seen: undefined }
    during = flight
    set({ kind: 'saving' })
    const outcome = await options.save(options.read(), base)
    switch (outcome.kind) {
      case 'saved': {
        base = outcome.version
        const seen = flight.seen
        flight.seen = undefined
        if (seen !== undefined && seen !== base) set({ kind: 'conflict', version: seen })
        else if (flight.edited) {
          set({ kind: 'dirty' })
          schedule()
        } else set({ kind: 'saved' })
        return
      }
      case 'conflict':
        set({ kind: 'conflict', version: outcome.version })
        return
      case 'failed':
        set({ kind: 'failed', message: outcome.message })
        return
      default:
        assertNever(outcome)
    }
  }

  const flush = async (): Promise<void> => {
    if (running !== undefined) {
      await running
      if (state.kind !== 'dirty') return
    }
    if (state.kind !== 'dirty' && state.kind !== 'failed') return
    running = run().finally(() => { running = undefined })
    await running
  }

  return {
    state: () => state,
    edited: () => {
      if (state.kind === 'conflict') return
      if (state.kind === 'saving') {
        during.edited = true
        return
      }
      set({ kind: 'dirty' })
      schedule()
    },
    flush,
    external: (version) => {
      if (version === base) return 'keep'
      switch (state.kind) {
        case 'saved':
          base = version
          return 'replace'
        case 'saving':
          during.seen = version
          return 'keep'
        case 'dirty':
        case 'failed':
        case 'conflict':
          cancel()
          set({ kind: 'conflict', version })
          return 'keep'
        default:
          return assertNever(state)
      }
    },
    reloaded: (version) => {
      cancel()
      base = version
      set({ kind: 'saved' })
    },
    keepMine: async () => {
      if (state.kind !== 'conflict' || state.version === null) return
      base = state.version
      set({ kind: 'dirty' })
      await flush()
    },
    dispose: () => {
      disposed = true
      cancel()
    },
  }
}
