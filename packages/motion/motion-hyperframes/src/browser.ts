/**
 * Choose the Chromium executable HyperFrames captures frames with. Other Host plugins that need a headless
 * browser, such as artifact previews, resolve the same one through `@aeven/motion-hyperframes/browser`, so one
 * downloaded headless shell serves them all.
 * @module @aeven/motion-hyperframes/browser
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Browser, detectBrowserPlatform, install } from '@puppeteer/browsers'

/**
 * Installed Chromium browsers this platform keeps at fixed locations, in preference order.
 * @returns absolute executable paths to test.
 */
function installedCandidates(): string[] {
  switch (process.platform) {
    case 'darwin': {
      const apps = ['/Applications', join(homedir(), 'Applications')]
      const bundles: readonly (readonly [bundle: string, binary: string])[] = [
        ['Google Chrome.app', 'Google Chrome'],
        ['Chromium.app', 'Chromium'],
        ['Microsoft Edge.app', 'Microsoft Edge'],
        ['Brave Browser.app', 'Brave Browser'],
      ]
      return apps.flatMap(root => bundles.map(([bundle, binary]) => join(root, bundle, 'Contents', 'MacOS', binary)))
    }
    case 'win32': {
      const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter((root): root is string => root !== undefined && root !== '')
      return [
        ...roots.map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
        ...roots.map(root => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
      ]
    }
    default:
      return [
        '/usr/bin/google-chrome-stable',
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
        '/usr/bin/microsoft-edge',
      ]
  }
}

/**
 * Resolve the browser: the configured path, else an installed Chromium browser, else Chrome for Testing's
 * headless shell downloaded once into `cacheDir` unless `allowDownload` is false.
 * @param options - configured path, download cache, the headless shell build to download, and whether to download it.
 * @param signal - cancellation for the download.
 * @returns absolute executable path.
 * @throws When the configured path is missing, or no browser is installed and none can be downloaded for this
 *   platform.
 */
export async function resolveBrowser(
  options: { browserPath?: string | undefined; cacheDir: string; headlessShellBuildId: string; allowDownload?: boolean },
  signal: AbortSignal,
): Promise<string> {
  if (options.browserPath !== undefined) {
    if (!existsSync(options.browserPath)) throw new Error(`motion-hyperframes: browser not found at ${options.browserPath}`)
    return options.browserPath
  }
  const installed = installedCandidates().find(path => existsSync(path))
  if (installed !== undefined) return installed
  if (options.allowDownload === false) throw new Error('No Google Chrome or Chromium is installed.')
  const platform = detectBrowserPlatform()
  if (platform === undefined) {
    throw new Error('Motion rendering needs Google Chrome or Chromium; install one and try again.')
  }
  signal.throwIfAborted()
  const browser = await install({
    browser: Browser.CHROMEHEADLESSSHELL,
    buildId: options.headlessShellBuildId,
    cacheDir: options.cacheDir,
    platform,
  })
  return browser.executablePath
}

/** The part of a Puppeteer browser {@link openTab} calls. */
export interface TabBrowser<Page> {
  target(): { createCDPSession(): Promise<{ send(method: 'Target.createTarget', params: { url: string }): Promise<unknown>; detach(): Promise<void> }> }
  waitForTarget(
    predicate: (target: { url(): string }) => boolean, options: { signal: AbortSignal },
  ): Promise<{ page(): Promise<Page | null> }>
}

/**
 * Wait for work on a browser until the browser is ended. Puppeteer leaves some of its promises, such as a start's,
 * open for good when the browser ends during them.
 * @param work - what is waited for; its failure after the signal is ignored.
 * @param signal - the signal the browser was started with, which ends it.
 * @returns what the work returns.
 * @throws The work's failure, or the signal's reason once it aborts.
 */
export async function untilEnded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let give: (() => void) | undefined
  const ended = new Promise<never>((_resolve, reject) => {
    give = () => { reject(signal.reason as Error) }
    if (signal.aborted) give()
    else signal.addEventListener('abort', give, { once: true })
  })
  try {
    return await Promise.race([work, ended])
  } finally {
    if (give !== undefined) signal.removeEventListener('abort', give)
  }
}

/**
 * Open a tab. Puppeteer's own `newPage` waits 30 seconds for the tab of a browser that ended meanwhile, and its timer
 * keeps the Host's process running for as long.
 * @param browser - a started browser.
 * @param signal - the signal the browser was started with, which ends it.
 * @returns the tab, on an empty page.
 * @throws When the browser ends first or opens no tab.
 */
export async function openTab<Page>(browser: TabBrowser<Page>, signal: AbortSignal): Promise<Page> {
  // The address names this tab among others opened at the same time.
  const url = `about:blank#${randomUUID()}`
  const session = await browser.target().createCDPSession()
  await session.send('Target.createTarget', { url })
  // Puppeteer does not notice a signal that aborted before its wait began.
  signal.throwIfAborted()
  const target = await browser.waitForTarget(candidate => candidate.url() === url, { signal })
  await session.detach()
  const page = await target.page()
  if (page === null) throw new Error('motion-hyperframes: the browser opened no tab')
  return page
}

/**
 * The headless shell build matching the Puppeteer that HyperFrames drives, read from that Puppeteer's revisions.
 * @returns a Chrome for Testing build id.
 */
export async function headlessShellBuildId(): Promise<string> {
  const producer = fileURLToPath(import.meta.resolve('@hyperframes/producer'))
  const revisions = createRequire(producer).resolve('puppeteer-core/internal/revisions.js')
  const loaded = await import(pathToFileURL(revisions).href) as { PUPPETEER_REVISIONS: Record<string, string> }
  const build = loaded.PUPPETEER_REVISIONS['chrome-headless-shell']
  if (build === undefined) throw new Error('motion-hyperframes: Puppeteer names no chrome-headless-shell build')
  return build
}
