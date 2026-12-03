/** Typed preload operations exposed only by the Electron shell. */
import type { Branded } from '@aeven/brand'
import type { SystemLocationState } from './system-location.ts'

/** One application-menu command the shell sends to the page it renders. */
export type DesktopMenuCommand = 'open-settings' | 'start-dictation' | 'show-update'

/** IPC channel names kept private to the desktop application bundle. */
export const DESKTOP_IPC = {
  menuCommand: 'avn-desktop:menu-command',
  appMenuShow: 'avn-desktop:app-menu-show',
  linksOpen: 'avn-desktop:links-open',
  linksListen: 'avn-desktop:links-listen',
  providerSignIn: 'avn-desktop:provider-sign-in',
  browserOpenExternal: 'avn-desktop:browser-open-external',
  browserSetColorScheme: 'avn-desktop:browser-set-color-scheme',
  browserClearData: 'avn-desktop:browser-clear-data',
  browserCapture: 'avn-desktop:browser-capture',
  browserAutomate: 'avn-desktop:browser-automate',
  browserCancelAutomation: 'avn-desktop:browser-cancel-automation',
  browserChromeTabs: 'avn-desktop:browser-chrome-tabs',
  browserChromeOpen: 'avn-desktop:browser-chrome-open',
  browserChromeClose: 'avn-desktop:browser-chrome-close',
  browserChromeAutomate: 'avn-desktop:browser-chrome-automate',
  browserExtensionRead: 'avn-desktop:browser-extension-read',
  browserExtensionStatus: 'avn-desktop:browser-extension-status',
  browserExtensionEnabledGet: 'avn-desktop:browser-extension-enabled-get',
  browserExtensionEnabledSet: 'avn-desktop:browser-extension-enabled-set',
  browserSuggest: 'avn-desktop:browser-suggest',
  browserCursor: 'avn-desktop:browser-cursor',
  browserCursorArrived: 'avn-desktop:browser-cursor-arrived',
  captionScheme: 'avn-desktop:caption-scheme',
  captionMenuLabels: 'avn-desktop:caption-menu-labels',
  captionMenuOpen: 'avn-desktop:caption-menu-open',
  captionWindowControl: 'avn-desktop:caption-window-control',
  captionButtonLabels: 'avn-desktop:caption-button-labels',
  backgroundModeGet: 'avn-desktop:background-mode-get',
  backgroundModeSet: 'avn-desktop:background-mode-set',
  backgroundModeState: 'avn-desktop:background-mode-state',
  updatesGet: 'avn-desktop:updates-get',
  updatesCheck: 'avn-desktop:updates-check',
  updatesInstall: 'avn-desktop:updates-install',
  updatesState: 'avn-desktop:updates-state',
  updatesListen: 'avn-desktop:updates-listen',
  locationAuthorize: 'avn-desktop:location-authorize',
  locationOpenSettings: 'avn-desktop:location-open-settings',
  windowFocus: 'avn-desktop:window-focus',
} as const

/** Window operation a page-drawn Linux caption button asks for; `maximize` toggles. */
export type DesktopCaptionAction = 'minimize' | 'maximize' | 'close'

/** `prefers-color-scheme` a browser guest is shown with; `system` clears the override. */
export type DesktopBrowserColorScheme = 'system' | 'light' | 'dark'

/**
 * One row of a menu the app page describes for the shell to pop.
 *
 * The app page knows what its own links and file names mean — an address it
 * can show in the sidebar's browser, a file it can reveal — and the shell
 * knows how to draw a native menu. A row carries only what it takes to draw
 * one, because the page performs the action itself once the reader chooses.
 */
export type DesktopMenuItem =
  | { readonly type: 'separator' }
  | {
    readonly type: 'row'
    /** Value the page receives back when this row is chosen; unique within its menu. */
    readonly id: string
    readonly label: string
    /** Whether the row can be chosen; a row that omits it can. */
    readonly enabled?: boolean
    /** A check mark beside the row, for an option that is on or off; a row that omits it has none. */
    readonly checked?: boolean
    /**
     * A platform edit action the shell runs on the page itself, as its own right-click menu does; choosing such a row
     * settles the menu on null.
     */
    readonly role?: DesktopMenuRole
  }

/** The platform edit actions an app-page menu row may run. */
export type DesktopMenuRole = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

/**
 * One agent pointer step over a guest, in the guest's viewport CSS pixels. The shell draws a page step
 * (`move`, `click`, `type`, `scroll`) inside the guest's page after the app window answers it with a
 * {@link DesktopBrowserCursorReply}; the app window draws a `control` step itself and acknowledges it on arrival.
 */
export interface DesktopBrowserCursor {
  /** The guest the action happens in. */
  readonly webContentsId: number
  /** What the pointer shows. */
  readonly action: 'move' | 'click' | 'type' | 'scroll' | 'control' | 'cancel'
  /** Per-shell pointer step number. */
  readonly sequence: number
  readonly x: number
  readonly y: number
  /**
   * The pane's own chrome control this action presses, by its `data-control` name
   * (`back`, `forward`, `refresh`, `capture`, `more`, `zoom-in`, `zoom-out`,
   * `zoom-reset`). A control lives in the app's chrome row rather than in the
   * page, so its position is the pane's to know: the shell names the control, and
   * the pane animates to it and clicks it.
   */
  readonly control?: string
  /** Address a `navigate` control types into the pane's address field. */
  readonly url?: string
  /** Scroll direction and distance for the scroll nudge. */
  readonly deltaY?: number
  /**
   * Selector of the element the action named, so the pane can ask where that
   * element is after a layout change instead of leaving the pointer at a pixel
   * whose meaning moved.
   */
  readonly selector?: string
}

/** The app window's answer to a page step of {@link DesktopBrowserCursor}. */
export interface DesktopBrowserCursorReply {
  /** Whether the guest is on screen; a guest that is not draws nothing and is not waited for. */
  readonly draw: boolean
  /**
   * Where the pane's own pointer stood, in the guest's viewport CSS pixels, when it was showing: the page's pointer
   * enters from there, so the pointer that pressed a toolbar control travels back into the page.
   */
  readonly from?: { readonly x: number; readonly y: number }
}

/** Storage a browser guest's partition can be cleared of. */
export type DesktopBrowserDataKind = 'cookies' | 'cache'

/** Identity of one pending Electron browser action. */
export type DesktopBrowserRequestId = Branded<'DesktopBrowserRequestId'>

/**
 * Right sidebar browser operations the app renderer cannot perform on the
 * `<webview>` element itself. Every guest is addressed by its web contents id,
 * and the shell refuses any id that is not a browser guest of the caller.
 */
export interface AvnDesktopBrowserApi {
  /**
   * Open an HTTP(S) address in the operating system's default browser.
   * @param url - absolute address to open.
   */
  openExternal(url: string): Promise<void>
  /**
   * Emulate `prefers-color-scheme` in one guest.
   * @param webContentsId - the guest's web contents id.
   * @param scheme - scheme to emulate, or `system` to follow the OS.
   */
  setColorScheme(webContentsId: number, scheme: DesktopBrowserColorScheme): Promise<void>
  /**
   * Clear one kind of stored data from a browser partition.
   * @param partition - the guest's `persist:avn-browser-…` partition.
   * @param kind - the data to clear.
   */
  clearData(partition: string, kind: DesktopBrowserDataKind): Promise<void>
  /**
   * Capture the guest's visible page onto the system clipboard as an image.
   * @param webContentsId - the guest's web contents id.
   */
  capture(webContentsId: number): Promise<void>
  /**
   * Perform one agent action on a guest over its CDP debugger.
   * @param webContentsId - the guest's web contents id.
   * @param operation - `snapshot`, `click`, `type`, `press`, `scroll`, `evaluate`, `upload`, `wait`, or `sequence`.
   * @param input - the tool's validated arguments.
   * @param requestId - id used to cancel a pending request.
   * @param timeoutMs - execution deadline in milliseconds.
   * @returns the action's JSON result.
   */
  automate(
    webContentsId: number, operation: string, input: Record<string, unknown>,
    requestId?: DesktopBrowserRequestId, timeoutMs?: number,
  ): Promise<unknown>
  /** Cancel the owned browser request. @param webContentsId - guest id, or a Chrome tab id. @param requestId - pending request id. */
  cancelAutomation(webContentsId: number | string, requestId: DesktopBrowserRequestId): void
  /**
   * List the ordinary web tabs of a Chrome the agent may drive.
   * @param kind - `aeven` for Aeven's own Chrome, `user` for the reader's Chrome.
   * @param browserUrl - Aeven's Chrome's debugging endpoint, for `aeven`.
   * @returns each tab's id, address, and title.
   */
  chromeTabs(kind: 'aeven' | 'user' | 'extension', browserUrl?: string): Promise<Array<{ targetId: string; url: string; title: string; browser?: string }>>
  /**
   * Open a tab in a Chrome.
   * @param kind - which Chrome. @param browserUrl - Aeven's Chrome's endpoint. @param url - first address, or empty.
   * @param browserName - for the extension, which connected browser by name; absent picks the newest connection.
   * @returns the new tab's id.
   */
  chromeOpen(kind: 'aeven' | 'user' | 'extension', browserUrl: string | undefined, url: string, browserName?: string): Promise<string>
  /** Close a Chrome tab. @param kind - which Chrome. @param browserUrl - Aeven's Chrome's endpoint. @param targetId - the tab. */
  chromeClose(kind: 'aeven' | 'user' | 'extension', browserUrl: string | undefined, targetId: string): Promise<void>
  /**
   * Perform one agent action on a Chrome tab with the sidebar browser's engine.
   * @param kind - which Chrome. @param browserUrl - Aeven's Chrome's endpoint. @param targetId - the tab.
   * @param operation - the engine operation. @param input - the tool's arguments.
   * @param requestId - id used to cancel. @param timeoutMs - execution deadline.
   * @returns the action's JSON result.
   */
  chromeAutomate(
    kind: 'aeven' | 'user' | 'extension', browserUrl: string | undefined, targetId: string, operation: string, input: Record<string, unknown>,
    requestId?: DesktopBrowserRequestId, timeoutMs?: number,
  ): Promise<unknown>
  /**
   * Search the history or bookmarks of the browsers the Aeven extension runs in.
   * @param what - `history` or `bookmarks`. @param query - words to match. @param limit - most entries.
   * @returns the matching entries.
   */
  extensionRead(what: 'history' | 'bookmarks', query: string, limit: number): Promise<unknown>
  /**
   * The browsers whose Aeven extension is connected.
   * @returns each install's id and browser name.
   */
  extensionStatus(): Promise<Array<{ instance: string; browser: string }>>
  /**
   * Whether this app serves the extension's connection.
   * @returns the stored choice; on until the reader turns it off.
   */
  extensionEnabled(): Promise<boolean>
  /**
   * Store the choice and apply it: off closes the extension's server and connections, on serves again.
   * @param enabled - whether the extension may connect.
   * @returns resolution after the server follows the choice.
   */
  setExtensionEnabled(enabled: boolean): Promise<void>
  /**
   * Ask a search engine to complete a query: the endpoint's response body.
   * @param url - the engine's completion endpoint.
   * @returns the response body, for the renderer to parse.
   */
  suggest(url: string): Promise<string>
  /**
   * Acknowledge a cursor step: a `control` step after arrival or when the pane is invisible, a page step at once.
   * @param webContentsId - guest id. @param sequence - announced step.
   * @param reply - a page step's answer; absent for a `control` step.
   */
  cursorArrived(webContentsId: number, sequence: number, reply?: DesktopBrowserCursorReply): void
  /** Observe pointer steps before native input. @param listener - action observer. @returns observer disposer. */
  onCursor(listener: (cursor: DesktopBrowserCursor) => void): () => void

}

/** The window the app page renders in. */
export interface AvnDesktopWindowApi {
  /**
   * Bring the window forward, as when a step the reader finished in the system browser, such as a passkey prompt,
   * hands them back to the app. A provider sign-in leaves focus with the browser instead.
   * @returns when the window has been asked to come forward.
   */
  focus(): Promise<void>
}

/** Bridge the app renderer receives: the carrier marker, the browser operations, and menu commands. */
export interface AvnDesktopAppApi {
  readonly protocolVersion: 1
  readonly background: AvnDesktopBackgroundApi
  readonly browser: AvnDesktopBrowserApi
  readonly contextMenu: AvnDesktopContextMenuApi
  readonly links: AvnDesktopLinksApi
  /** The Desktop release stream, which the application menu and the update popup both drive. */
  readonly update: AvnDesktopUpdateApi
  /** The operating system's location permission, which the shell asks for. */
  readonly location: AvnDesktopLocationApi
  /** The window the page renders in. */
  readonly window: AvnDesktopWindowApi
  /**
   * Observe the application menu's commands, which the shell issues on the page's behalf.
   * @param listener - called with each command the menu sends.
   * @returns disposer removing the listener.
   */
  onCommand(listener: (command: DesktopMenuCommand) => void): () => void
}

/**
 * Native menus the app page describes.
 *
 * The page owns what a right-click means — its links carry destinations the
 * sidebar's browser, the system browser, or the clipboard can take, and its
 * file names carry paths a desktop can open — while the shell owns the menu
 * itself. The page suppresses the platform's own menu on the elements it
 * answers for, so exactly one menu is ever up.
 */
export interface AvnDesktopContextMenuApi {
  /**
   * Pop one native menu for the app page and settle on the row the reader chose.
   * @param items - the rows to show, in display order.
   * @returns the chosen row's id, or null when the reader dismissed the menu.
   */
  show(items: readonly DesktopMenuItem[]): Promise<string | null>
}

/**
 * External addresses the app page's own content asked to open.
 *
 * A window the page asks for never opens here: the page is told the address
 * instead, because it owns where a link lands — the sidebar's browser, the
 * Host's Chromium, or the operating system's default browser.
 */
export interface AvnDesktopLinksApi {
  /**
   * Observe the external addresses the page's content asked to open.
   * @param listener - called with each absolute http(s) address.
   * @returns disposer removing the listener.
   */
  onOpen(listener: (url: string) => void): () => void
}

/**
 * Background mode, which the app page's Settings presents: whether the
 * application keeps running in the menu bar after its last window closes.
 */
export interface AvnDesktopBackgroundApi {
  /** @returns whether background mode is on. */
  get(): Promise<boolean>
  /**
   * Turn background mode on or off.
   * @param enabled - the new value.
   * @returns resolution after the choice is stored.
   */
  set(enabled: boolean): Promise<void>
  /**
   * Observe changes made from any window.
   * @param listener - called with each new value.
   * @returns disposer removing the listener.
   */
  onChange(listener: (enabled: boolean) => void): () => void
}

/**
 * The operating system's location permission.
 *
 * Chromium starts no location provider while the system holds no decision, and
 * Electron offers no API that asks for one, so the page asks the shell: it
 * raises the system's one-time alert where the platform has one and reports
 * what the system says, which tells the page whether to read or to send the
 * reader to the pane that carries the switch.
 */
export interface AvnDesktopLocationApi {
  /**
   * Ask the operating system for its decision, raising its alert when the
   * application has none.
   * @returns the system's answer, and whether a settings pane carries the switch.
   */
  authorize(): Promise<SystemLocationState>
  /**
   * Open the settings pane that carries this platform's location switch, where
   * one exists; a platform without such a pane does nothing.
   */
  openSettings(): Promise<void>
}

/**
 * One Desktop release update as the shell's own update popup shows it. The
 * phases that name a release always carry its version, so the popup never
 * renders a sentence about an unnamed one.
 */
export type DesktopUpdateState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'checking' }
  | {
    readonly phase: 'available' | 'downloading' | 'preparing' | 'ready' | 'installing'
    readonly version: string
    /** Download progress, 0 through 100, while `downloading`. */
    readonly percent?: number
  }
  | {
    readonly phase: 'error'
    /** Release the failure was about, when one was known. */
    readonly version?: string
    /** Failure text. */
    readonly message?: string
  }

/**
 * The Desktop release stream, which the application menu's Check for Updates…
 * and the update popup both drive. Installing restarts the application, so the
 * shell installs only when the reader confirms it.
 */
export interface AvnDesktopUpdateApi {
  /**
   * Read the state the shell last published, without starting a check.
   * @returns the current state.
   */
  get(): Promise<DesktopUpdateState>
  /**
   * Check the release stream. A found release downloads while the reader keeps
   * working; the popup follows it through `onChange`.
   * @returns the state the check lasted reached.
   */
  check(): Promise<DesktopUpdateState>
  /** Install the downloaded release and restart the application. */
  install(): Promise<void>
  /**
   * Observe every state the shell publishes.
   * @param listener - called with each state.
   * @returns disposer removing the listener.
   */
  onChange(listener: (state: DesktopUpdateState) => void): () => void
}

/**
 * How a provider sign-in the shell ran in the default browser ended, as the
 * window hears it: `signed-in` once the session is established, `ended` when the
 * sign-in timed out or failed without one.
 */
export type DesktopProviderSignInState = 'signed-in' | 'ended'
