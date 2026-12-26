/**
 * The phone app's browser: the messages the page sends the Æven mobile shell about the native web views it lays
 * over the sidebar, and the `aeven:browser` window events the shell answers with (mobile `src/browser.tsx`).
 */

/** Window event the shell dispatches with each {@link MobileBrowserEvent} as its `detail`. */
export const MOBILE_BROWSER_EVENT = 'aeven:browser'

/** A rectangle of the page's viewport, in CSS pixels. */
export interface MobileFrame {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A message the page sends the shell about its browsers. */
export type MobileBrowserMessage =
  | { readonly op: 'reset' }
  | { readonly op: 'open'; readonly guest: number; readonly url: string }
  | { readonly op: 'close'; readonly guest: number }
  /** Where the guest shows, or null to take it off screen while keeping its page. */
  | { readonly op: 'frame'; readonly guest: number; readonly frame: MobileFrame | null }
  | { readonly op: 'load'; readonly guest: number; readonly url: string }
  | { readonly op: 'back' | 'forward' | 'reload' | 'stop'; readonly guest: number }
  /** Draw the guest's pages this much larger, those it opens later included. */
  | { readonly op: 'zoom'; readonly guest: number; readonly factor: number }
  /** Drop the pictures, scripts and pages the web views keep on the phone. */
  | { readonly op: 'clear-cache'; readonly guest: number }
  /** Remove the cookies of visited pages; the app's own sign-in stays. */
  | { readonly op: 'clear-cookies'; readonly guest: number }
  /** Run a function body in the guest's page; its return value, awaited, is the result. */
  | { readonly op: 'eval'; readonly guest: number; readonly id: string; readonly body: string }
  /** The guest's visible page as a JPEG, base64, in CSS pixels. */
  | { readonly op: 'screenshot'; readonly guest: number; readonly id: string }
  /** Copy the guest's visible page to the phone's clipboard as an image. */
  | { readonly op: 'capture'; readonly guest: number; readonly id: string }
  /** Fetch an HTTPS address from the app, where no CORS applies; the result is the response text. */
  | { readonly op: 'fetch'; readonly id: string; readonly url: string }

/** What the shell reports about one guest's page. */
export interface MobilePageState {
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
}

/** An event the shell sends the page. */
export type MobileBrowserEvent =
  | ({ readonly guest: number; readonly event: 'load-start' | 'load-end' | 'state' } & MobilePageState)
  | { readonly guest: number; readonly event: 'load-error'; readonly url: string; readonly description: string }
  /** The page's own content is there; its pictures and scripts may still load. */
  | { readonly guest: number; readonly event: 'dom-ready' }
  /** A same-document navigation or title change the page reported itself. */
  | { readonly guest: number; readonly event: 'in-page'; readonly url: string; readonly title: string }
  | { readonly guest: number; readonly event: 'console'; readonly level: string; readonly text: string }
  | { readonly event: 'result'; readonly id: string; readonly ok: true; readonly value: unknown }
  | { readonly event: 'result'; readonly id: string; readonly ok: false; readonly error: string }

/** The page's link to the shell's browsers. */
export interface MobileShell {
  /** Whether the shell draws a guest inside its placeholder, so the placeholder reports no frame. */
  readonly inPlace: boolean
  /** Whether the shell takes `zoom` and `clear-cache`. */
  readonly controls: boolean
  /** Whether the shell takes `clear-cookies`. */
  readonly cookies: boolean
  /**
   * Send one message to the shell.
   * @param message - the message.
   */
  post(message: MobileBrowserMessage): void
  /**
   * Observe the shell's browser events.
   * @param listener - called with each event.
   * @returns disposer removing the listener.
   */
  listen(listener: (event: MobileBrowserEvent) => void): () => void
}

/** The globals the mobile shell defines in the page. */
interface ShellScope {
  avnMobile?: { readonly capabilities: readonly string[] }
  ReactNativeWebView?: { postMessage: (message: string) => void }
}

/**
 * The mobile shell's browser link, present only in an app binary that offers the `browser` capability.
 * @returns the link, or undefined outside such an app.
 */
export function mobileShell(): MobileShell | undefined {
  if (typeof window === 'undefined') return undefined
  const scope = window as ShellScope
  const native = scope.ReactNativeWebView
  if (scope.avnMobile?.capabilities.includes('browser') !== true || native === undefined) return undefined
  return {
    inPlace: scope.avnMobile.capabilities.includes('browser-in-place'),
    controls: scope.avnMobile.capabilities.includes('browser-controls'),
    cookies: scope.avnMobile.capabilities.includes('browser-cookies'),
    post: (message) => { native.postMessage(JSON.stringify({ type: 'browser', ...message })) },
    listen: (listener) => {
      const handle = (event: Event): void => { listener((event as CustomEvent<MobileBrowserEvent>).detail) }
      window.addEventListener(MOBILE_BROWSER_EVENT, handle)
      return () => { window.removeEventListener(MOBILE_BROWSER_EVENT, handle) }
    },
  }
}
