/**
 * Which session's surface column is full screen, and which holds a pill. The
 * column draws the full screen presentation and the frame's corner holds the
 * toggle, so both read one instance; switching sessions leaves full screen.
 */
import { useSyncExternalStore } from 'react'

/** The full screen session, shared by the column and its corner toggle. */
export class SurfaceFullscreen {
  private session: string | null = null
  private pilled: string | null = null
  private readonly listeners = new Set<() => void>()

  /**
   * The session whose column is full screen.
   * @returns its id, or null when no column is full screen.
   */
  get(): string | null {
    return this.session
  }

  /**
   * Put one session's column in full screen, or leave full screen.
   * @param sessionId - the session to show full screen, or null to leave it.
   */
  set(sessionId: string | null): void {
    if (this.session === sessionId) return
    this.session = sessionId
    for (const listener of this.listeners) listener()
  }

  /**
   * The session on show whose column holds a pill.
   * @returns its id, or null while the column shows the empty launcher.
   */
  holder(): string | null {
    return this.pilled
  }

  /**
   * Record whether the column on show holds a pill, which decides where the toggle stands.
   * @param sessionId - the session whose column holds one, or null for an empty launcher.
   */
  hold(sessionId: string | null): void {
    if (this.pilled === sessionId) return
    this.pilled = sessionId
    for (const listener of this.listeners) listener()
  }

  /**
   * Follow changes.
   * @param listener - called after every change.
   * @returns the unsubscribe callback.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/**
 * Whether a key leaves full screen: Escape does, unless a menu or dialog is open, which it closes instead.
 * @param event - the key event as it reaches the window.
 * @returns true when full screen should end.
 */
export function leavesFullscreen(event: KeyboardEvent): boolean {
  return event.key === 'Escape' && !event.defaultPrevented
    && document.querySelector('[role="menu"],[role="dialog"],[role="alertdialog"]') === null
}

/**
 * Whether one session's column is full screen, re-rendering on change.
 * @param store - the shared full screen state.
 * @param sessionId - the session asked about.
 * @returns true while that session's column is full screen.
 */
export function useFullscreen(store: SurfaceFullscreen, sessionId: string | undefined): boolean {
  return useSyncExternalStore(
    listener => store.subscribe(listener),
    () => sessionId !== undefined && store.get() === sessionId,
  )
}

/**
 * Whether one session's column shows the empty launcher, re-rendering on change.
 * @param store - the shared state.
 * @param sessionId - the session asked about.
 * @returns true until that session's column says it holds a pill.
 */
export function useLauncher(store: SurfaceFullscreen, sessionId: string | undefined): boolean {
  return useSyncExternalStore(listener => store.subscribe(listener), () => sessionId === undefined || store.holder() !== sessionId)
}
