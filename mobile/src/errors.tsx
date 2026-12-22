/**
 * Keeps one failure from ending the app. React Native ends the process on any error nobody caught, also on one in a
 * module a pane loads late; in a browser that costs the pane alone, which is what the shared client counts on.
 */

import { Component, Fragment, type ReactNode } from 'react'

interface ErrorUtilities { getGlobalHandler(): Handler; setGlobalHandler(handler: Handler): void }
type Handler = (error: unknown, fatal?: boolean) => void
const utilities = (globalThis as unknown as { ErrorUtils: ErrorUtilities }).ErrorUtils
const end = utilities.getGlobalHandler()

if (!__DEV__) utilities.setGlobalHandler((error) => { console.error('[app] uncaught', error) })

/** A client that fails again this soon after it was drawn anew will not recover. */
const AGAIN_MS = 10_000

/** Draws the client anew when an error none of its own boundaries caught took it down. */
export class Recover extends Component<{ readonly children: ReactNode }, { readonly round: number }> {
  override state = { round: 0 }
  private failedAt = Number.NEGATIVE_INFINITY

  override componentDidCatch(error: unknown): void {
    const now = performance.now()
    if (now - this.failedAt < AGAIN_MS) { end(error, true); return }
    this.failedAt = now
    console.error('[app] the client failed and is drawn anew', error)
    this.setState(({ round }) => ({ round: round + 1 }))
  }

  override render(): ReactNode { return <Fragment key={this.state.round}>{this.props.children}</Fragment> }
}
