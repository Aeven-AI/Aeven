/**
 * The sidebar browser in the Æven phone app. The pane holds an `<avn-mobile-browser>` placeholder where the desktop
 * holds its `<webview>`; the app lays a native web view exactly over the placeholder's rectangle and drives it on
 * the page's request. The placeholder answers the pane's guest calls and fires the `<webview>` events the pane
 * listens for, and the engine's page actions reach the native page through {@link sendCdp}.
 *
 * Page content drawn over the placeholder, such as a menu, a dialog, or the address bar's suggestions, would sit
 * under the native view, so the view leaves the screen while one overlaps it.
 */

import type { ChromeTab } from '@aeven/browser-engine'
import type {
  BrowserCursor, BrowserGuest, ChromeKind, DesktopBrowserBridge, DesktopBrowserRequestId,
} from './guest.ts'
import { executeBody, sendCdp, type MobilePage } from './mobile-cdp.ts'
import { mobileShell, type MobileBrowserEvent, type MobileFrame, type MobilePageState, type MobileShell } from './mobile-shell.ts'

/** The tag of the placeholder element. */
const TAG = 'avn-mobile-browser'
/** How long one command waits for the page to answer, in ms; a navigation can drop an answer. */
const ANSWER_TIMEOUT_MS = 20_000
/** Animation frames without a change after which the placeholder stops measuring itself. */
const SETTLED_FRAMES = 30
/** Page content that the native view would hide when it overlaps the placeholder. */
const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
/** The main frame's id in the CDP answers. */
const MAIN_FRAME = 'main'

/**
 * The page's phone-browser state, kept in one page-wide slot: the element tag is registered once per page with the
 * class of whichever copy of this module ran first, so a copy loaded again, as after a plugin reload, must find the
 * same guests and waiting commands.
 */
interface PhoneBrowserState {
  /** Commands waiting for the shell's answer, by request id. */
  readonly answers: Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>
  /** Mounted placeholders by guest id. */
  readonly guests: Map<number, MobileBrowserGuest>
  nextGuest: number
  nextRequest: number
  listening: (() => void) | undefined
}
const STATE_KEY = Symbol.for('aeven.ui-sidebar-browser.phone')
const holder = globalThis as unknown as Record<symbol, PhoneBrowserState | undefined>
const state: PhoneBrowserState = holder[STATE_KEY] ??= {
  answers: new Map(), guests: new Map(), nextGuest: 0, nextRequest: 0, listening: undefined,
}
const { answers, guests } = state

/**
 * Send one command that the shell answers with a `result` event.
 * @param shell - the shell link.
 * @param send - posts the command under the given request id.
 * @returns the answer's value.
 */
function request(shell: MobileShell, send: (id: string) => void): Promise<unknown> {
  listen(shell)
  const id = `r${String(++state.nextRequest)}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      answers.delete(id)
      reject(new Error('the phone browser did not answer; the page may have navigated'))
    }, ANSWER_TIMEOUT_MS)
    answers.set(id, { resolve, reject, timer })
    send(id)
  })
}

/**
 * Route the shell's events to the waiting commands and the guests, once per page.
 * @param shell - the shell link.
 */
function listen(shell: MobileShell): void {
  state.listening ??= shell.listen((event: MobileBrowserEvent) => {
    if (event.event === 'result') {
      const pending = answers.get(event.id)
      if (pending === undefined) return
      answers.delete(event.id)
      clearTimeout(pending.timer)
      if (event.ok) pending.resolve(event.value)
      else pending.reject(new Error(event.error))
      return
    }
    guests.get(event.guest)?.receive(event)
  })
}

/**
 * The address of one script the web build serves for the phone browser, as the page's `<meta>` of that name states it.
 * @param name - the meta name.
 * @returns the absolute address, or undefined when the page names none.
 */
function phoneScript(name: 'avn-browser-engine' | 'avn-browser-overlay'): string | undefined {
  const address = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content
  return address === undefined || address === '' ? undefined : new URL(address, document.baseURI).href
}

/** The agent's browser engine module (`@aeven/browser-engine`). */
type Engine = typeof import('@aeven/browser-engine')
let engine: Promise<Engine> | undefined

/**
 * The browser engine, imported on first use from the module the web build serves beside the page, so only the phone
 * downloads it. A failed import is retried by the next call.
 * @returns the engine module.
 * @throws {Error} when the deployment serves no engine.
 */
function loadEngine(): Promise<Engine> {
  engine ??= (async () => {
    const address = phoneScript('avn-browser-engine')
    if (address === undefined) throw new Error('this Æven deployment does not serve the phone browser engine')
    return await import(/* @vite-ignore */ address) as Engine
  })()
  engine.catch(() => { engine = undefined })
  return engine
}

/** The pointer overlay as a classic page script. */
let overlay: Promise<string> | undefined

/**
 * The agent pointer's page script, fetched once from the address the web build serves it at.
 * @returns the script, or empty when the page names none or it cannot be fetched; the pointer is then not drawn.
 */
function overlayScript(): Promise<string> {
  overlay ??= (async () => {
    const address = phoneScript('avn-browser-overlay')
    if (address === undefined) return ''
    const response = await fetch(address)
    return response.ok ? await response.text() : ''
  })().catch((error: unknown) => {
    console.warn('ui-sidebar-browser: the agent pointer script did not load', error)
    return ''
  })
  return overlay
}

/** A CDP event listener as {@link ChromeTab}'s channel takes it. */
type CdpListener = (method: string, params: unknown) => void

/** The element base; the module also loads where no DOM exists (specs, the Host's imports), and only the phone app makes the element. */
const ElementBase: typeof HTMLElement = typeof HTMLElement === 'undefined' ? Object as unknown as typeof HTMLElement : HTMLElement

/** The placeholder element: what the pane drives, backed by the app's native web view. */
class MobileBrowserGuest extends ElementBase {
  readonly #id = ++state.nextGuest
  #state: MobilePageState = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false }
  #loads = 0
  #frame = ''
  #measuring = 0
  #stillFrames = 0
  #cleanup: Array<() => void> = []
  readonly #cdp = new Set<CdpListener>()
  #target: Promise<ChromeTab> | undefined

  /** The shell link; a placeholder exists only where there is one. */
  get #shell(): MobileShell {
    const shell = mobileShell()
    if (shell === undefined) throw new Error('the phone browser needs the Æven app')
    return shell
  }

  connectedCallback(): void {
    const shell = this.#shell
    listen(shell)
    guests.set(this.#id, this)
    shell.post({ op: 'open', guest: this.#id, url: this.getAttribute('src') ?? 'about:blank' })
    this.#trackFrame()
  }

  disconnectedCallback(): void {
    for (const dispose of this.#cleanup) dispose()
    this.#cleanup = []
    cancelAnimationFrame(this.#measuring)
    this.#measuring = 0
    guests.delete(this.#id)
    this.#target = undefined
    this.#frame = ''
    mobileShell()?.post({ op: 'close', guest: this.#id })
  }

  /**
   * Apply one shell event to the page state and fire the `<webview>` events and CDP events it implies.
   * @param event - the event for this guest.
   */
  receive(event: Exclude<MobileBrowserEvent, { event: 'result' }>): void {
    switch (event.event) {
      case 'load-start': {
        this.#loads++
        this.#update({ ...event, loading: true })
        this.dispatchEvent(new Event('did-start-loading'))
        this.#emit('Page.frameStartedLoading', { frameId: MAIN_FRAME })
        return
      }
      case 'state':
        this.#update(event)
        return
      case 'load-end': {
        this.#update({ ...event, loading: false })
        this.dispatchEvent(new Event('dom-ready'))
        this.dispatchEvent(new Event('did-stop-loading'))
        this.#emit('Page.domContentEventFired', {})
        this.#emit('Page.loadEventFired', {})
        return
      }
      case 'load-error':
        this.#update({ ...this.#state, loading: false })
        this.dispatchEvent(new Event('did-fail-load'))
        this.dispatchEvent(new Event('did-stop-loading'))
        return
      case 'in-page':
        this.#update({ ...this.#state, url: event.url, title: event.title })
        return
      case 'console':
        this.#emit('Runtime.consoleAPICalled', { type: event.level, args: [{ type: 'string', value: event.text }] })
        return
      default: {
        const unknown: never = event
        console.warn('ui-sidebar-browser: unknown phone browser event', unknown)
      }
    }
  }

  /**
   * Take a new page state, firing navigation and title events for what changed.
   * @param next - the state the shell reported.
   */
  #update(next: MobilePageState): void {
    const previous = this.#state
    this.#state = { url: next.url, title: next.title, loading: next.loading, canGoBack: next.canGoBack, canGoForward: next.canGoForward }
    if (next.url !== previous.url) {
      if (next.loading) {
        this.dispatchEvent(new Event('did-navigate'))
        this.#emit('Page.frameNavigated', { frame: { id: MAIN_FRAME, loaderId: String(this.#loads), url: next.url } })
      } else {
        this.dispatchEvent(new Event('did-navigate-in-page'))
        this.#emit('Page.navigatedWithinDocument', { frameId: MAIN_FRAME, url: next.url })
      }
    }
    if (next.title !== previous.title) this.dispatchEvent(new Event('page-title-updated'))
    void this.#target?.then((target) => { target.setInfo(next.url, next.title) })
  }

  #emit(method: string, params: unknown): void {
    for (const listener of this.#cdp) listener(method, params)
  }

  /**
   * Report where the placeholder is whenever the layout may have moved it, measuring every frame until it has stood
   * still for {@link SETTLED_FRAMES}, so a sliding sidebar carries the native view with it.
   */
  #trackFrame(): void {
    const kick = (): void => {
      this.#stillFrames = 0
      if (this.#measuring === 0) this.#measuring = requestAnimationFrame(step)
    }
    const step = (): void => {
      this.#measuring = 0
      if (!this.isConnected) return
      const frame = this.#visibleFrame()
      const key = frame === null ? '' : `${String(frame.x)},${String(frame.y)},${String(frame.width)},${String(frame.height)}`
      if (key !== this.#frame) {
        this.#frame = key
        this.#stillFrames = 0
        mobileShell()?.post({ op: 'frame', guest: this.#id, frame })
      } else {
        this.#stillFrames++
      }
      if (this.#stillFrames < SETTLED_FRAMES) this.#measuring = requestAnimationFrame(step)
    }
    const resize = new ResizeObserver(kick)
    resize.observe(this)
    const mutations = new MutationObserver(kick)
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-expanded', 'data-state'] })
    const events = ['transitionrun', 'transitionend', 'animationstart', 'animationend', 'scroll'] as const
    for (const name of events) document.addEventListener(name, kick, true)
    window.addEventListener('resize', kick)
    document.addEventListener('visibilitychange', kick)
    this.#cleanup.push(() => {
      resize.disconnect()
      mutations.disconnect()
      for (const name of events) document.removeEventListener(name, kick, true)
      window.removeEventListener('resize', kick)
      document.removeEventListener('visibilitychange', kick)
    })
    kick()
  }

  /**
   * Where the native view shows: the placeholder's rectangle, rounded to whole pixels, or null while it is hidden,
   * empty, or overlapped by page content the view would cover.
   * @returns the frame, or null.
   */
  #visibleFrame(): MobileFrame | null {
    if (document.visibilityState !== 'visible') return null
    const box = this.getBoundingClientRect()
    if (box.width < 1 || box.height < 1) return null
    if (typeof this.checkVisibility === 'function' && !this.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null
    for (const overlayElement of document.querySelectorAll(OVERLAY_SELECTOR)) {
      if (this.contains(overlayElement)) continue
      for (const rect of overlayElement.getClientRects()) {
        if (rect.right > box.left && rect.left < box.right && rect.bottom > box.top && rect.top < box.bottom) return null
      }
    }
    return { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }
  }

  /** This guest's page, as the CDP emulation reaches it. */
  get #page(): MobilePage {
    return {
      run: async body => await request(this.#shell, (id) => { this.#shell.post({ op: 'eval', guest: this.#id, id, body }) }),
      screenshot: async () => String(await request(this.#shell, (id) => { this.#shell.post({ op: 'screenshot', guest: this.#id, id }) })),
      frame: () => ({ id: MAIN_FRAME, loaderId: String(this.#loads), url: this.#state.url }),
    }
  }

  /**
   * The engine target for this guest, made once the pointer script is at hand.
   * @returns the target.
   */
  target(): Promise<ChromeTab> {
    this.#target ??= Promise.all([loadEngine(), overlayScript()]).then(([loaded, script]) => new loaded.ChromeTab({
      send: async (method, params) => await sendCdp(this.#page, method, params as Record<string, unknown>),
      subscribe: (listener) => {
        this.#cdp.add(listener)
        return () => { this.#cdp.delete(listener) }
      },
      isOpen: () => this.isConnected,
    }, String(this.#id), this.#state.url, this.#state.title, script))
    // A failed engine import is tried again on the next action.
    this.#target.catch(() => { this.#target = undefined })
    return this.#target
  }

  /**
   * Copy the visible page to the phone's clipboard as an image.
   * @returns once copied.
   */
  async capture(): Promise<void> {
    await request(this.#shell, (id) => { this.#shell.post({ op: 'capture', guest: this.#id, id }) })
  }

  loadURL(url: string): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        this.removeEventListener('did-stop-loading', done)
        resolve()
      }
      this.addEventListener('did-stop-loading', done)
      this.#shell.post({ op: 'load', guest: this.#id, url })
    })
  }

  getURL(): string { return this.#state.url }
  getTitle(): string { return this.#state.title }
  isLoading(): boolean { return this.#state.loading }
  canGoBack(): boolean { return this.#state.canGoBack }
  canGoForward(): boolean { return this.#state.canGoForward }
  goBack(): void { this.#shell.post({ op: 'back', guest: this.#id }) }
  goForward(): void { this.#shell.post({ op: 'forward', guest: this.#id }) }
  reload(): void { this.#shell.post({ op: 'reload', guest: this.#id }) }
  reloadIgnoringCache(): void { this.reload() }
  stop(): void { this.#shell.post({ op: 'stop', guest: this.#id }) }
  /** A phone web view has no DevTools the reader can open; the pane does not offer it. */
  openDevTools(): void {}
  /** The phone zooms with a pinch; the pane does not offer zoom steps. */
  setZoomFactor(): void {}
  getWebContentsId(): number { return this.#id }

  async executeJavaScript(code: string): Promise<unknown> {
    const reply = await this.#page.run(executeBody(code)) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } }
    if (reply.exceptionDetails !== undefined) throw new Error(reply.exceptionDetails.text ?? 'the page script failed')
    return reply.result?.value
  }
}

/**
 * Create a placeholder guest that opens at an address.
 * @param url - the first address.
 * @returns the element, which opens its native view once connected.
 */
export function createMobileGuest(url: string): BrowserGuest {
  if (customElements.get(TAG) === undefined) customElements.define(TAG, MobileBrowserGuest)
  const guest = document.createElement(TAG) as MobileBrowserGuest
  guest.setAttribute('src', url)
  return guest
}

/** Automation requests the engine is running, by request id, so a cancel can stop one. */
const running = new Map<DesktopBrowserRequestId, AbortController>()

/** The bridge, made on first use. */
let bridge: DesktopBrowserBridge | undefined

/** The phone has none of the computer's Chromes. */
const NO_CHROME = 'the phone app has no Chrome to open tabs in; use the sidebar browser'

/**
 * The phone app's side of the shell browser operations the pane and the agent use, in the desktop bridge's terms:
 * page actions run the engine here against the native view, completions come through the app, and everything
 * that names a Chrome or the extension is refused.
 * @returns the bridge, or undefined outside the phone app.
 */
export function mobileBrowser(): DesktopBrowserBridge | undefined {
  if (bridge !== undefined) return bridge
  const shell = mobileShell()
  if (shell === undefined) return undefined
  bridge = {
    openExternal: (url) => {
      window.open(url, '_blank', 'noopener')
      return Promise.resolve()
    },
    setColorScheme: () => Promise.resolve(),
    clearData: () => Promise.resolve(),
    capture: async (webContentsId) => {
      const guest = guests.get(webContentsId)
      if (guest === undefined) throw new Error('the browser has closed')
      await guest.capture()
    },
    suggest: async url => String(await request(shell, (id) => { shell.post({ op: 'fetch', id, url }) })),
    async automate(webContentsId, operation, input, requestId, timeoutMs) {
      const guest = guests.get(webContentsId)
      if (guest === undefined) throw new Error('the browser has closed; open it from the right sidebar')
      const controller = new AbortController()
      if (requestId !== undefined) running.set(requestId, controller)
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => { controller.abort(new Error('the browser action timed out')) }, timeoutMs)
      try {
        const { automate } = await loadEngine()
        return await automate(await guest.target(), operation, input, controller.signal, {})
      } finally {
        clearTimeout(timer)
        if (requestId !== undefined) running.delete(requestId)
      }
    },
    cancelAutomation: (_webContentsId, requestId) => { running.get(requestId)?.abort(new Error('the browser action was cancelled')) },
    chromeTabs: () => Promise.resolve([]),
    chromeOpen: (_kind: ChromeKind) => Promise.reject(new Error(NO_CHROME)),
    chromeClose: () => Promise.reject(new Error(NO_CHROME)),
    extensionRead: () => Promise.reject(new Error('the phone app cannot read a browser history')),
    extensionStatus: () => Promise.resolve([]),
    chromeAutomate: () => Promise.reject(new Error(NO_CHROME)),
    cursorArrived: () => {},
    // The engine draws page steps in the native page itself; no step reaches the pane.
    onCursor: (_listener: (cursor: BrowserCursor) => void) => () => {},
  }
  return bridge
}

/**
 * Drop the native views a previous load of this page left in the app, once per page.
 */
export function resetMobileBrowsers(): void {
  mobileShell()?.post({ op: 'reset' })
}
