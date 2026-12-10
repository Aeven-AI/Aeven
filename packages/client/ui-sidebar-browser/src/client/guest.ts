/** The Electron `<webview>` guest: what the pane may call on it, where it stores, and the shell's browser bridge. */
import type { Branded } from '@aeven/brand'
import { mobileBrowser } from './mobile-guest.ts'

/**
 * The guest element's surface, narrowed to what the pane uses.
 *
 * Electron's `<webview>` is not a DOM type this project can import, and the
 * renderer holds it as an `HTMLElement`, so the methods the toolbar drives are
 * declared here rather than asserted at each call.
 */
export interface BrowserGuest extends HTMLElement {
  /** Navigate the guest to an absolute URL. */
  loadURL: (url: string) => Promise<void>
  /** The URL the guest currently shows. */
  getURL: () => string
  /** The page's title. */
  getTitle: () => string
  /** Whether a load is in progress. */
  isLoading: () => boolean
  /** Whether the guest's own history can move back. */
  canGoBack: () => boolean
  /** Whether the guest's own history can move forward. */
  canGoForward: () => boolean
  /** Move back one entry in the guest's history. */
  goBack: () => void
  /** Move forward one entry in the guest's history. */
  goForward: () => void
  /** Reload the visited page. */
  reload: () => void
  /** Reload the visited page, bypassing the HTTP cache. */
  reloadIgnoringCache: () => void
  /** Stop the load in progress. */
  stop: () => void
  /** Open Chromium DevTools on the visited page. */
  openDevTools: () => void
  /** Set the page zoom, where 1 is 100%. */
  setZoomFactor: (factor: number) => void
  /** The guest's web contents id, which the shell's browser operations address. */
  getWebContentsId: () => number
  /**
   * Evaluate code in the visited page's main world.
   * @returns the value the code produced.
   */
  executeJavaScript: (code: string) => Promise<unknown>
}

/**
 * Appearance a guest is shown with. `dark` forces it: the shell both answers
 * `prefers-color-scheme: dark` and turns Chromium's auto-dark on, so a page that
 * ignores the media query is darkened too. `light` answers light and forces
 * auto-dark off; `system` clears both and leaves the page to the OS.
 */
export type BrowserColorScheme = 'system' | 'light' | 'dark'

/** Identity of one pending Electron browser action. */
export type DesktopBrowserRequestId = Branded<'DesktopBrowserRequestId'>

/**
 * The shell's browser operations (desktop `ipc.ts` `AvnDesktopBrowserApi`),
 * restated because the client cannot import the desktop application.
 */
export interface DesktopBrowserBridge {
  /** Open an HTTP(S) address in the system browser. */
  openExternal: (url: string) => Promise<void>
  /** Show one guest with the reader's chosen appearance. */
  setColorScheme: (webContentsId: number, scheme: BrowserColorScheme) => Promise<void>
  /** Clear cookies or HTTP cache from a browser partition. */
  clearData: (partition: string, kind: 'cookies' | 'cache') => Promise<void>
  /** Copy the guest's visible page to the clipboard as an image. */
  capture: (webContentsId: number) => Promise<void>
  /**
   * Ask a search engine to complete a query. The shell performs the request
   * because no engine answers its completion endpoint with CORS headers, so a
   * page-origin request is refused.
   * @param url - the engine's completion endpoint.
   * @returns the response body.
   */
  suggest: (url: string) => Promise<string>
  /** Perform one agent action on a guest over its CDP debugger. */
  automate: (
    webContentsId: number,
    operation: string,
    input: Record<string, unknown>,
    requestId?: DesktopBrowserRequestId,
    timeoutMs?: number,
  ) => Promise<unknown>
  /** Cancel the owned browser request. */
  cancelAutomation: (webContentsId: number | string, requestId: DesktopBrowserRequestId) => void
  /** List a Chrome's web tabs (desktop `chromeTabs`). */
  chromeTabs: (kind: ChromeKind, browserUrl?: string) => Promise<Array<{ targetId: string; url: string; title: string; browser?: string }>>
  /** Open a Chrome tab and return its id; `browserName` picks among the extension's browsers (desktop `chromeOpen`). */
  chromeOpen: (kind: ChromeKind, browserUrl: string | undefined, url: string, browserName?: string) => Promise<string>
  /** Close a Chrome tab (desktop `chromeClose`). */
  chromeClose: (kind: ChromeKind, browserUrl: string | undefined, targetId: string) => Promise<void>
  /** Search the extension browsers' history or bookmarks (desktop `extensionRead`). */
  extensionRead: (what: 'history' | 'bookmarks', query: string, limit: number) => Promise<unknown>
  /** The browsers whose Aeven extension is connected (desktop `extensionStatus`). */
  extensionStatus: () => Promise<Array<{ instance: string; browser: string }>>
  /** Whether the extension may connect to the app (desktop `extensionEnabled`); absent in a shell that offers no choice. */
  extensionEnabled?: () => Promise<boolean>
  /** Turn the extension's connection to the app on or off (desktop `setExtensionEnabled`); absent with `extensionEnabled`. */
  setExtensionEnabled?: (enabled: boolean) => Promise<void>
  /** Run one engine operation on a Chrome tab (desktop `chromeAutomate`). */
  chromeAutomate: (
    kind: ChromeKind, browserUrl: string | undefined, targetId: string, operation: string, input: Record<string, unknown>,
    requestId?: DesktopBrowserRequestId, timeoutMs?: number,
  ) => Promise<unknown>
  /**
   * Acknowledge a cursor step: a `control` step after arrival or when the pane is invisible, a page step at once.
   * @param webContentsId - guest id.
   * @param sequence - announced step.
   * @param reply - a page step's answer; absent for a `control` step.
   */
  cursorArrived(webContentsId: number, sequence: number, reply?: BrowserCursorReply): void
  /** Observe pointer steps before native input; returns a disposer. */
  onCursor: (listener: (cursor: BrowserCursor) => void) => () => void
}

/**
 * One row of a menu the app page describes for the shell to pop (desktop
 * `ipc.ts` `DesktopMenuItem`), restated for the same reason as the bridge below.
 */
export type DesktopMenuItem =
  | { readonly type: 'separator' }
  | {
    readonly type: 'row'
    /** Value the page receives back when this row is chosen. */
    readonly id: string
    readonly label: string
    /** Whether the row can be chosen; a row that omits it can. */
    readonly enabled?: boolean
  }

/**
 * The shell's menu operations, as this client needs them.
 *
 * The page owns what a right-click means — the destinations its links carry,
 * the paths its file names name — while the shell owns the menu a desktop
 * draws. The page suppresses the platform's own menu on the elements it
 * answers for, so exactly one menu is ever up.
 */
export interface DesktopMenuBridge {
  /**
   * Pop one native menu for the app page.
   * @param items - the rows to show, in display order.
   * @returns the chosen row's id, or null when the reader dismissed the menu.
   */
  show: (items: readonly DesktopMenuItem[]) => Promise<string | null>
}

/**
 * The shell's report of the addresses the app page's own content opened,
 * as this client needs it. A window the page asks for never opens in the
 * shell: it is told the address instead, because where a link lands is the
 * client's decision.
 */
export interface DesktopLinksBridge {
  /**
   * Observe the external addresses the page's content asked to open.
   * @param listener - called with each absolute http(s) address.
   * @returns disposer removing the listener.
   */
  onOpen: (listener: (url: string) => void) => () => void
}

/**
 * One agent pointer step, in the guest's viewport CSS pixels (desktop `ipc.ts`
 * `DesktopBrowserCursor`). Visible arrival precedes discrete native input. The
 * shell draws a page step inside the guest's page once the pane answers it with
 * a {@link BrowserCursorReply}; the pane draws a `control` step over its toolbar.
 */
export interface BrowserCursor {
  readonly webContentsId: number
  readonly action: 'move' | 'click' | 'type' | 'scroll' | 'control' | 'cancel'
  readonly sequence: number
  readonly x: number
  readonly y: number
  readonly deltaY?: number
  /** Selector of the element this action named, when it named one. */
  readonly selector?: string
  /**
   * The pane chrome control this action presses, by its `data-control` name, or
   * `navigate` for the address field. The pane places the pointer and clicks the
   * element, because a control is not part of the page.
   */
  readonly control?: string
  /** Address a `navigate` control types into the pane's address field. */
  readonly url?: string
}

/** The pane's answer to a page step (desktop `ipc.ts` `DesktopBrowserCursorReply`). */
export interface BrowserCursorReply {
  /** Whether the guest is on screen; a guest that is not draws nothing and is not waited for. */
  readonly draw: boolean
  /** Where the pane's pointer stood, in the guest's viewport CSS pixels, when it was showing; the page's pointer enters from there. */
  readonly from?: { readonly x: number; readonly y: number }
}

/**
 * Which Chrome a tab lives in: Aeven's own profile, the reader's everyday Chrome over
 * remote debugging, or any Chromium through the Aeven extension.
 */
export type ChromeKind = 'aeven' | 'user' | 'extension'

/** A Chrome tab the agent's current tab can be, instead of a sidebar tab. */
export interface ChromeTabRef {
  readonly kind: ChromeKind
  readonly targetId: string
}

/** One open browser tab: the pill that shows it and the guest it holds. */
export interface BrowserTab {
  /** The tab's pill id, which the agent's tab commands name. */
  readonly tabId: string
  readonly guest: BrowserGuest
  /** Close the tab's pill. */
  readonly close: () => void
}

/**
 * Browser tabs by session: each pill of the browser kind mounts one guest, and
 * the session's current tab is the one last shown, which agent actions address.
 */
export class LiveGuests {
  readonly #tabs = new Map<string, Map<string, BrowserTab>>()
  readonly #current = new Map<string, string>()
  readonly #waiters = new Map<string, Set<(tab: BrowserTab) => void>>()
  readonly #chrome = new Map<string, ChromeTabRef>()

  /**
   * Make a Chrome tab the session's current tab; agent actions then address it.
   * @param sessionId - the session.
   * @param tab - the Chrome tab, or undefined to return to the sidebar's tab.
   */
  selectChrome(sessionId: string, tab: ChromeTabRef | undefined): void {
    if (tab === undefined) this.#chrome.delete(sessionId)
    else this.#chrome.set(sessionId, tab)
  }

  /**
   * The Chrome tab that is the session's current tab, when one is.
   * @param sessionId - the session.
   * @returns the tab, or undefined while a sidebar tab is current.
   */
  chrome(sessionId: string): ChromeTabRef | undefined {
    return this.#chrome.get(sessionId)
  }

  /**
   * Record a mounted tab and hand it to that session's waiters.
   * @param sessionId - session whose pane mounted the guest.
   * @param tab - the mounted tab.
   * @returns disposer removing the tab when its pane unmounts.
   */
  mount(sessionId: string, tab: BrowserTab): () => void {
    const tabs = this.#tabs.get(sessionId) ?? new Map<string, BrowserTab>()
    this.#tabs.set(sessionId, tabs)
    tabs.set(tab.tabId, tab)
    if (!this.#current.has(sessionId)) this.#current.set(sessionId, tab.tabId)
    const waiters = this.#waiters.get(sessionId)
    this.#waiters.delete(sessionId)
    for (const resolve of waiters ?? []) resolve(tab)
    return () => {
      if (tabs.get(tab.tabId) !== tab) return
      tabs.delete(tab.tabId)
      if (this.#current.get(sessionId) === tab.tabId) {
        const next = [...tabs.keys()].at(-1)
        if (next === undefined) this.#current.delete(sessionId)
        else this.#current.set(sessionId, next)
      }
      if (tabs.size === 0) this.#tabs.delete(sessionId)
    }
  }

  /**
   * Make a tab the session's current one, as its pill is shown.
   * @param sessionId - the session.
   * @param tabId - the tab shown.
   */
  activate(sessionId: string, tabId: string): void {
    if (this.#tabs.get(sessionId)?.has(tabId) !== true) return
    this.#current.set(sessionId, tabId)
    this.#chrome.delete(sessionId)
  }

  /**
   * The session's current tab's guest.
   * @param sessionId - the session.
   * @returns the guest, or undefined while no browser tab is mounted.
   */
  get(sessionId: string): BrowserGuest | undefined {
    return this.current(sessionId)?.guest
  }

  /**
   * The session's current tab.
   * @param sessionId - the session.
   * @returns the tab, or undefined while none is mounted.
   */
  current(sessionId: string): BrowserTab | undefined {
    const id = this.#current.get(sessionId)
    return id === undefined ? undefined : this.#tabs.get(sessionId)?.get(id)
  }

  /**
   * The session's open tabs in mount order.
   * @param sessionId - the session.
   * @returns the tabs.
   */
  tabs(sessionId: string): readonly BrowserTab[] {
    return [...this.#tabs.get(sessionId)?.values() ?? []]
  }

  /**
   * The next tab a session mounts, or its current one when `fresh` is false and one is mounted.
   * @param sessionId - session whose tab is awaited.
   * @param signal - abandons the wait.
   * @param fresh - wait for a tab mounted after this call even when one is mounted.
   * @returns the tab.
   * @throws the signal's reason when it aborts first.
   */
  whenTab(sessionId: string, signal?: AbortSignal, fresh = false): Promise<BrowserTab> {
    const mounted = this.current(sessionId)
    if (mounted !== undefined && !fresh) return Promise.resolve(mounted)
    return new Promise((resolve, reject) => {
      const waiters = this.#waiters.get(sessionId) ?? new Set()
      this.#waiters.set(sessionId, waiters)
      const settle = (tab: BrowserTab): void => {
        signal?.removeEventListener('abort', abort)
        resolve(tab)
      }
      const abort = (): void => {
        waiters.delete(settle)
        reject(signal?.reason as Error)
      }
      if (signal?.aborted === true) {
        abort()
        return
      }
      signal?.addEventListener('abort', abort, { once: true })
      waiters.add(settle)
    })
  }

  /**
   * The session's current guest, once a pane mounts one.
   * @param sessionId - session whose guest is awaited.
   * @param signal - abandons the wait.
   * @returns the mounted guest.
   */
  async whenMounted(sessionId: string, signal?: AbortSignal): Promise<BrowserGuest> {
    return (await this.whenTab(sessionId, signal)).guest
  }
}

/**
 * The browser tabs each session's panes hold while they are mounted, so an agent
 * action addressed to a session reaches the tab its user sees.
 */
export const liveGuests = new LiveGuests()

/**
 * Controls in the pane's own chrome the agent can drive, each of which the pane
 * shows the pointer pressing.
 */
export type PaneCursorControl = 'back' | 'forward' | 'refresh' | 'stop'

/**
 * Everything in the pane's chrome the agent can press with the pointer: the
 * toolbar buttons, the three-dot menu's rows and zoom steppers, and the
 * appearance submenu's schemes.
 */
export const PANE_CONTROLS = [
  'back', 'forward', 'refresh', 'capture', 'open-in-chrome', 'hard-reload', 'devtools', 'clear-cache', 'clear-cookies',
  'zoom-in', 'zoom-out', 'zoom-reset', 'appearance:system', 'appearance:light', 'appearance:dark',
] as const

/** One control of {@link PANE_CONTROLS}. */
export type PaneControl = typeof PANE_CONTROLS[number]

/**
 * What a pane can draw for the agent outside its guest.
 *
 * A pane's chrome is part of the browser the agent is using, so driving it is
 * something the reader should see the pointer do rather than something that
 * happens to the window around the page.
 */
export interface PaneCursorPresentation {
  /**
   * Glide the pointer onto one of the pane's controls and show it pressed.
   * @param signal - cancels the action while its pointer travels.
   * @param control - the control being driven.
   * @returns once the pointer has arrived and the press is drawn.
   */
  announceControl(control: PaneCursorControl, signal?: AbortSignal): Promise<void>
  /**
   * Glide the pointer to the address bar and type the address into it.
   *
   * The presentation draws the gesture only: the caller that owns the request
   * loads the page, exactly once, after this resolves.
   * @param url - the address being typed.
   * @param signal - cancels the action while its pointer travels.
   * @returns once the address has been typed and the gesture has settled.
   */
  announceNavigation(url: string, signal?: AbortSignal): Promise<void>
  /**
   * Press a pane control with the pointer: a toolbar button directly, a menu row
   * or zoom stepper after opening the three-dot menu, a scheme after opening the
   * appearance submenu. Each press waits for the pointer to arrive first.
   * @param control - the control to press.
   * @param signal - cancels the gesture.
   * @returns once the control has been pressed.
   * @throws {Error} when the control is missing or disabled.
   */
  pressControl(control: PaneControl, signal?: AbortSignal): Promise<void>
  /**
   * Press an element of the sidebar column with the pointer, such as a tab's pill
   * or the plus button, once it is placed on screen.
   * @param find - finds the element; polled until it is placed.
   * @param signal - cancels the gesture.
   * @returns once the element has been pressed.
   * @throws {Error} when the element does not appear.
   */
  pressElement(find: () => HTMLElement | null, signal?: AbortSignal): Promise<void>
}

/**
 * A guest's web contents id, or undefined until the element is ready for one.
 *
 * Electron's `<webview>` throws from `getWebContentsId()` until the element is
 * in the DOM and has emitted `dom-ready`. Reading it a moment early used to
 * throw inside a mount effect and take the whole pane down, so every caller
 * goes through here and treats `undefined` as "not ready yet".
 * @param guest - the guest whose id is wanted.
 * @returns the id, or undefined while the guest has not attached.
 */
export function webContentsIdOf(guest: BrowserGuest): number | undefined {
  try {
    return guest.getWebContentsId()
  } catch {
    // The only failure here is the not-yet-attached throw above; the id has no
    // other way to fail.
    return undefined
  }
}

/**
 * The pane's own cursor surface, per mounted guest.
 *
 * Keyed by the guest element, not its web contents id: that id can only be read
 * once the element is attached and dom-ready, and a pane that asked for it while
 * mounting crashed instead of showing its browser at all.
 */
export const livePaneCursors = new Map<BrowserGuest, PaneCursorPresentation>()

/**
 * What the pill over a session's browser says: the step the agent is taking there, that a step waits for the
 * reader, or that the agent finished. `message` is what the agent wrote with a handoff, or empty.
 */
export type BrowserActivity =
  | { readonly tone: 'working'; readonly operation: string }
  | { readonly tone: 'input' | 'done'; readonly message: string }

/** How long the finished pill stays before it is removed, in ms, as the Aeven extension's tag does. */
const ACTIVITY_DONE_MS = 4000
/** Each session's pill, and the listeners each change reports to. */
const activities = new Map<string, BrowserActivity>()
const activityListeners = new Map<string, Set<(activity: BrowserActivity | undefined) => void>>()
const doneTimers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Observe the pill of a session's browser.
 * @param sessionId - the session to watch.
 * @param listener - called with the current pill, then again at each change; undefined when none shows.
 * @returns disposer removing the listener.
 */
export function onBrowserActivity(sessionId: string, listener: (activity: BrowserActivity | undefined) => void): () => void {
  const listeners = activityListeners.get(sessionId) ?? new Set<(activity: BrowserActivity | undefined) => void>()
  listeners.add(listener)
  activityListeners.set(sessionId, listeners)
  listener(activities.get(sessionId))
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && activityListeners.get(sessionId) === listeners) activityListeners.delete(sessionId)
  }
}

/**
 * Show, change, or remove the pill of a session's browser. A `done` pill removes itself after {@link ACTIVITY_DONE_MS}.
 * @param sessionId - the session whose browser the agent uses.
 * @param activity - what the pill says; undefined removes it.
 */
export function setBrowserActivity(sessionId: string, activity: BrowserActivity | undefined): void {
  clearTimeout(doneTimers.get(sessionId))
  doneTimers.delete(sessionId)
  if (activity === undefined) activities.delete(sessionId)
  else activities.set(sessionId, activity)
  if (activity?.tone === 'done') doneTimers.set(sessionId, setTimeout(() => { setBrowserActivity(sessionId, undefined) }, ACTIVITY_DONE_MS))
  for (const listener of activityListeners.get(sessionId) ?? []) listener(activity)
}

/**
 * Report that a session's agent turn ended: a pill that shows turns to `done`, or stays on a step that waits for the reader.
 * @param sessionId - the session whose turn ended.
 */
export function endBrowserActivity(sessionId: string): void {
  const current = activities.get(sessionId)
  if (current === undefined || current.tone !== 'working') return
  setBrowserActivity(sessionId, { tone: 'done', message: '' })
}

/**
 * The shell's browser bridge, present only inside the desktop shell.
 * @returns the bridge, or undefined when served over HTTP.
 */
export function desktopBrowser(): DesktopBrowserBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { avnDesktop?: { browser?: DesktopBrowserBridge } }).avnDesktop?.browser
}

/**
 * The browser bridge of the shell this page runs in: the desktop shell's, or the phone app's
 * (`mobile-guest.ts`), which answers the same operations against its native web view.
 * @returns the bridge, or undefined in a plain browser tab.
 */
export function shellBrowser(): DesktopBrowserBridge | undefined {
  return desktopBrowser() ?? mobileBrowser()
}

/**
 * Whether this page runs in the Æven phone app with its native browser.
 * @returns true there.
 */
export function isMobileShell(): boolean {
  return desktopBrowser() === undefined && mobileBrowser() !== undefined
}

/**
 * The shell's menu bridge, present only inside the desktop shell.
 * @returns the bridge, or undefined when served over HTTP.
 */
export function desktopMenus(): DesktopMenuBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { avnDesktop?: { contextMenu?: DesktopMenuBridge } }).avnDesktop?.contextMenu
}

/**
 * The shell's link bridge, present only inside the desktop shell. Subscribing
 * is also what tells the shell this page takes the addresses its content opens
 * instead of handing them to the system browser.
 * @returns the bridge, or undefined when served over HTTP.
 */
export function desktopLinks(): DesktopLinksBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as { avnDesktop?: { links?: DesktopLinksBridge } }).avnDesktop?.links
}

/**
 * Whether this client runs inside the desktop shell.
 *
 * The `<webview>` tag exists only there; served over HTTP the element is
 * unknown and would render as an empty inline box, so the pane checks rather
 * than creating one that can never load.
 * @returns true in the desktop shell.
 */
export function isDesktopShell(): boolean {
  return desktopBrowser() !== undefined
}

/** The part of the page-stated reader the partition reads. */
interface ReaderScope {
  __AVN_AEVEN_READER__?: { readonly userId: string }
}

/**
 * The storage partition every guest of the signed-in account uses.
 *
 * One per Aeven account, so a site signed in to beside one session stays signed
 * in beside every other session and across restarts, while another account on
 * the same machine keeps its own sign-ins. A page with no signed-in reader uses
 * the `local` profile; an Aeven user id is hex and never collides with it. The
 * prefix is the one the shell allowlists; a guest naming anything else never
 * attaches (desktop `browser-guests.ts`).
 * @returns the partition name.
 */
export function browserPartition(): string {
  const userId = (globalThis as ReaderScope).__AVN_AEVEN_READER__?.userId
  return `persist:avn-browser-${userId === undefined || userId === '' ? 'local' : userId}`
}

/** Key prefix for the address each session's guest last showed. */
const LAST_URL_PREFIX = 'avn.sidebar-right.browser.url'

/**
 * The address a tab opens at: an address written for its session before any tab
 * mounted, taken once, or else the address that tab last showed.
 * @param sessionId - session whose address is read.
 * @param tabId - the tab mounting; omitted reads only the session's pending address.
 * @returns the address, or undefined when none is saved or storage is unavailable.
 */
export function readLastUrl(sessionId: string, tabId?: string): string | undefined {
  try {
    const pending = localStorage.getItem(`${LAST_URL_PREFIX}.${sessionId}`)
    if (tabId === undefined) return pending ?? undefined
    // An address written for the session before its tab mounted opens in that tab once.
    if (pending !== null) {
      localStorage.removeItem(`${LAST_URL_PREFIX}.${sessionId}`)
      return pending
    }
    return localStorage.getItem(`${LAST_URL_PREFIX}.${sessionId}.${tabId}`) ?? undefined
  } catch {
    // Storage unavailable (private mode, blocked site data): the guest opens blank.
    return undefined
  }
}

/**
 * Remember an address: the one a tab shows, or with no tab, the address the
 * session's next mounting tab opens at.
 * @param sessionId - session whose address is written.
 * @param url - the address.
 * @param tabId - the tab that shows it; omitted makes it the session's pending address.
 */
export function writeLastUrl(sessionId: string, url: string, tabId?: string): void {
  try {
    localStorage.setItem(tabId === undefined ? `${LAST_URL_PREFIX}.${sessionId}` : `${LAST_URL_PREFIX}.${sessionId}.${tabId}`, url)
  } catch {
    // Same unavailable storage as readLastUrl: the address is not restored.
  }
}

/** Key prefix for the page appearance each session's guest was set to. */
const COLOR_SCHEME_PREFIX = 'avn.sidebar-right.browser.color-scheme'

/**
 * The page appearance a session's guest was set to. The override itself lives
 * on the guest's web contents — the shell emulates `prefers-color-scheme` there
 * — and a guest created for a remounted pane does not inherit it, so the choice
 * is kept here and re-applied on attach.
 * @param sessionId - session whose appearance is read.
 * @returns the stored scheme, or undefined when none is saved or storage is unavailable.
 */
export function readColorScheme(sessionId: string): BrowserColorScheme | undefined {
  try {
    const value = localStorage.getItem(`${COLOR_SCHEME_PREFIX}.${sessionId}`)
    return value === 'system' || value === 'light' || value === 'dark' ? value : undefined
  } catch {
    // Storage unavailable (private mode, blocked site data): the guest follows the OS.
    return undefined
  }
}

/**
 * Remember the page appearance a session's guest is set to.
 * @param sessionId - session whose appearance is written.
 * @param scheme - the chosen appearance.
 */
export function writeColorScheme(sessionId: string, scheme: BrowserColorScheme): void {
  try {
    localStorage.setItem(`${COLOR_SCHEME_PREFIX}.${sessionId}`, scheme)
  } catch {
    // Same unavailable storage as readColorScheme: the choice is not restored.
  }
}
