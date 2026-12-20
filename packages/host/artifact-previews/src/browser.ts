/**
 * One headless browser shared by every page preview: started on the first such preview, reused while
 * previews keep coming, and closed once it has been idle for the configured time.
 * @module @aeven/host-artifact-previews/browser
 */
import { existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { Browser, Page } from 'puppeteer-core'
import type { PhonePicture } from '@aeven/host-app-preview'
import { serveFolder, type FolderServer } from './folder-server.ts'

/** Where the browser comes from. */
export interface BrowserSource {
  /** Chromium executable; omitted, an installed Chrome, Chromium, Edge or Brave. */
  readonly browserPath?: string | undefined
  /** Directory a headless shell is downloaded into when no browser is installed; omitted, nothing is downloaded. */
  readonly browserCacheDir?: string | undefined
}

/** What one screenshot loads. */
export type ScreenshotSource =
  | { readonly kind: 'file'; readonly path: string }
  /** A page a local server answers, such as an app's dev server. */
  | { readonly kind: 'url'; readonly url: string }
  /** A document to set; `still` marks one that loads and runs nothing, shot as soon as it is laid out. */
  | { readonly kind: 'html'; readonly html: string; readonly still?: true }

/** One screenshot of a page. */
export interface Screenshot {
  /** The WebP picture. */
  readonly image: Uint8Array
  /**
   * Whether the page showed text, a form control, an image, a canvas, a video or a frame inside the shot when it was
   * taken, so a sparse page, such as one button on a white page, is told apart from a page that drew nothing.
   */
  readonly shows: boolean
  /**
   * For a phone app, the WebP picture of the phone with the app on its screen, at twice the card's size, since it also
   * shows large; `image` is the screen alone.
   */
  readonly framed?: Uint8Array
}

/**
 * A script that evaluates in the page to whether it shows text, a form control, an image, a canvas, a video or a
 * frame inside the viewport. It is a string so the page runs it as written: a compiled function can call helpers,
 * such as a transpiler's function-naming one, that exist only in Node.
 */
const SHOWS_ANYTHING = `(() => {
  if (document.body === null) return false
  const inView = element => {
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight &&
      box.left < innerWidth && getComputedStyle(element).visibility !== 'hidden'
  }
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
    if (node.parentElement !== null && node.textContent.trim() !== '' && inView(node.parentElement)) return true
  }
  return [...document.body.querySelectorAll('img, svg, canvas, video, iframe, input, button, select, textarea')].some(inView)
})()`

/** No browser could be started: a fact about this machine, not about the page being previewed. */
export class BrowserUnavailableError extends Error {
  override readonly name = 'BrowserUnavailableError'
}

/** Shared headless browser for previews. */
export class PreviewBrowser {
  private browser: Promise<Browser> | undefined
  private idle: ReturnType<typeof setTimeout> | undefined
  private open = 0
  private disposed = false
  /** Aborted by {@link dispose}, which ends the browser at once, also one that is still starting or no longer answers. */
  private readonly stopped = new AbortController()
  /** Each page folder's server, kept running while the browser is, so a later picture from that folder starts at once. */
  private readonly servers = new Map<string, Promise<FolderServer>>()

  /** The running server of a folder, started on first use; a failed start is tried again on the next. */
  private async serverOf(folder: string): Promise<FolderServer> {
    // A screenshot may go on for a moment after the stop closed the servers.
    this.stopped.signal.throwIfAborted()
    let server = this.servers.get(folder)
    if (server === undefined) {
      server = serveFolder(folder)
      this.servers.set(folder, server)
      server.catch(() => { this.servers.delete(folder) })
    }
    return await server
  }

  /**
   * @param source - where the browser comes from.
   * @param idleMs - how long an unused browser stays open.
   * @param waits - the longest wait for the page's network to go quiet after it loaded, and how long it is then
   * given to finish drawing before the screenshot, in milliseconds.
   */
  constructor(
    private readonly source: BrowserSource,
    private readonly idleMs: number,
    private readonly waits: { readonly networkIdleMs: number; readonly settleMs: number },
  ) {}

  /**
   * Screenshot a page at card shape.
   * @param page - a local file to open, or a document to set.
   * @param picture - the card's size and WebP quality; the page lays out at twice that size.
   * @param timeoutMs - the budget for loading and drawing.
   * @param signal - aborts the screenshot.
   * @param phone - for a phone app, the phone it runs in: the app is drawn at its screen's size, and the picture shows
   * the phone with the app on its screen.
   * @returns the WebP picture and whether the page showed anything inside it.
   * @throws Error when the page's own address answers an HTTP error, or the Host stops meanwhile.
   */
  async screenshot(
    page: ScreenshotSource,
    picture: { readonly width: number; readonly height: number; readonly quality: number },
    timeoutMs: number,
    signal: AbortSignal,
    phone?: PhonePicture,
  ): Promise<Screenshot> {
    this.open += 1
    if (this.idle !== undefined) clearTimeout(this.idle)
    try {
      const { untilEnded } = await import('@aeven/motion-hyperframes/browser')
      return await untilEnded(this.draw(page, picture, timeoutMs, signal, phone), this.stopped.signal)
    } finally {
      this.open -= 1
      // A screenshot that ends while the Host stops leaves no timer behind, which would keep its process running.
      if (this.open === 0 && !this.disposed) this.idle = setTimeout(() => { void this.close() }, this.idleMs)
    }
  }

  private async draw(
    page: ScreenshotSource,
    picture: { readonly width: number; readonly height: number; readonly quality: number },
    timeoutMs: number,
    signal: AbortSignal,
    phone?: PhonePicture,
  ): Promise<Screenshot> {
    const browser = await this.launch()
    const { openTab } = await import('@aeven/motion-hyperframes/browser')
    const tab = await openTab<Page>(browser, this.stopped.signal)
    const close = (): void => { void tab.close().catch(() => {}) }
    signal.addEventListener('abort', close, { once: true })
    try {
      // The page is shot where it opened: a refresh or script that sends it on, as a redirect stub in front of a
      // served app does, is refused, so the card shows the page itself rather than wherever it would go.
      // A set document has no navigation of its own, so any navigation it starts is sending it on.
      let opened = page.kind !== 'file' && page.kind !== 'url'
      await tab.setRequestInterception(true)
      tab.on('request', (request) => {
        if (!request.isNavigationRequest() || request.frame() !== tab.mainFrame()) {
          void request.continue().catch(() => {})
          return
        }
        if (opened) void request.abort('aborted').catch(() => {})
        else {
          opened = true
          void request.continue().catch(() => {})
        }
      })
      // A page whose own address answers an error has no picture.
      let failed: number | undefined
      tab.on('response', (response) => {
        const navigation = response.request().isNavigationRequest() && response.frame() === tab.mainFrame()
        if (navigation && response.status() >= 400) failed = response.status()
      })
      await tab.setViewport(phone === undefined
        ? { width: picture.width * 2, height: picture.height * 2, deviceScaleFactor: 0.5 }
        : { ...phone.screen, deviceScaleFactor: 2 })
      tab.setDefaultTimeout(timeoutMs)
      if (page.kind === 'file') {
        // Served over loopback rather than opened as a file, so the page's JavaScript modules run. An `index.html` is
        // opened at its folder's address, the one an app's own router knows as its home page.
        const folder = await this.serverOf(dirname(page.path))
        const name = basename(page.path)
        await tab.goto(`${folder.origin}/${name === 'index.html' ? '' : encodeURIComponent(name)}`, { waitUntil: 'load', timeout: timeoutMs })
      } else if (page.kind === 'url') {
        await tab.goto(page.url, { waitUntil: 'load', timeout: timeoutMs })
      } else {
        await tab.setContent(page.html, { waitUntil: 'load', timeout: timeoutMs })
      }
      if (phone !== undefined) await tab.addStyleTag({ content: phone.style })
      const still = page.kind === 'html' && page.still === true
      // A page that keeps fetching, such as one polling or streaming, is shot once the wait runs out instead.
      if (!still) await tab.waitForNetworkIdle({ idleTime: 300, timeout: this.waits.networkIdleMs }).catch(() => {})
      await tab.evaluate(async (settleMs: number) => {
        await document.fonts.ready
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        await new Promise(resolve => setTimeout(resolve, settleMs))
      }, still ? 0 : this.waits.settleMs)
      if (failed !== undefined) throw new Error(`artifact-previews: page answered HTTP ${String(failed)}`)
      const shows = await tab.evaluate(SHOWS_ANYTHING) === true
      const image = new Uint8Array(await tab.screenshot({ type: 'webp', quality: picture.quality, optimizeForSpeed: true }))
      if (phone === undefined) return { image, shows }
      // A shot's page is twice its picture's size, and the phone's picture is twice the card's.
      const window = { width: picture.width * 2, height: picture.height * 2 }
      const html = phone.page(`data:image/webp;base64,${Buffer.from(image).toString('base64')}`, { width: window.width * 2, height: window.height * 2 })
      const framed = await this.screenshot({ kind: 'html', html, still: true }, { ...window, quality: picture.quality }, timeoutMs, signal)
      // Whether the app drew anything is read off its screen, since the phone around it always shows.
      return { image, shows, framed: framed.image }
    } finally {
      signal.removeEventListener('abort', close)
      close()
    }
  }

  /** End the browser and close the folder servers for good; a screenshot under way or asked for afterwards fails. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.stopped.abort(new Error('artifact-previews: the Host is stopping'))
    await this.close()
  }

  /** Close the browser and the folder servers now; the next screenshot starts them again. */
  async close(): Promise<void> {
    if (this.idle !== undefined) clearTimeout(this.idle)
    this.idle = undefined
    const servers = [...this.servers.values()]
    this.servers.clear()
    await Promise.all(servers.map(async (server) => { await (await server.catch(() => undefined))?.close() }))
    const running = this.browser
    this.browser = undefined
    if (running !== undefined) await (await running.catch(() => undefined))?.close().catch(() => {})
  }

  private launch(): Promise<Browser> {
    if (this.disposed) return Promise.reject(new Error('artifact-previews: the Host is stopping'))
    this.browser ??= (async () => {
      try {
        const { launch } = await import('puppeteer-core')
        const executablePath = await this.executable()
        // WebGL draws on the machine's GPU where it has one, several times faster for a 3D page, and in software
        // where it has none, such as a server.
        const { untilEnded } = await import('@aeven/motion-hyperframes/browser')
        const browser = await untilEnded(launch({
          executablePath, headless: true, args: ['--hide-scrollbars', '--mute-audio', '--enable-unsafe-swiftshader'],
          // The Host ends on these signals by disposing its plugins, which closes the browser. Puppeteer's own handlers
          // would kill the browser at once, and end the Host itself on SIGINT.
          handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
          signal: this.stopped.signal,
        }), this.stopped.signal)
        // Chrome starts Google's updater after a while. It outlives Chrome with Chrome's output pipes, and an open pipe
        // keeps the Host's process running, so the Host lets go of them once Chrome has ended.
        const chrome = browser.process()
        chrome?.once('exit', () => { for (const pipe of chrome.stdio) pipe?.destroy() })
        return browser
      } catch (error) {
        throw new BrowserUnavailableError(error instanceof Error ? error.message : String(error), { cause: error })
      }
    })()
    // A failed start is tried again on the next preview.
    this.browser.catch(() => { this.browser = undefined })
    return this.browser
  }

  private async executable(): Promise<string> {
    if (this.source.browserPath !== undefined) {
      if (!existsSync(this.source.browserPath)) throw new Error(`artifact-previews: browser not found at ${this.source.browserPath}`)
      return this.source.browserPath
    }
    const { headlessShellBuildId, resolveBrowser } = await import('@aeven/motion-hyperframes/browser')
    if (this.source.browserCacheDir === undefined) {
      return await resolveBrowser({ cacheDir: '', headlessShellBuildId: '', allowDownload: false }, AbortSignal.any([this.stopped.signal, AbortSignal.timeout(1000)]))
    }
    const request = { cacheDir: this.source.browserCacheDir, headlessShellBuildId: await headlessShellBuildId() }
    return await resolveBrowser(request, this.stopped.signal)
  }
}
