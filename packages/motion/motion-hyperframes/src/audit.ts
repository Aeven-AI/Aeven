/**
 * Measure a bundled composition in a headless page: load the document, seek its player to each audit time, and
 * return what the audit script measured. The browser is the Puppeteer that HyperFrames itself captures with.
 * @module
 */
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { withMotionAuditScript, type MotionAuditSamples } from '@aeven/motion'
import { openTab, untilEnded, type TabBrowser } from './browser.ts'

/** The part of Puppeteer's page this module calls. */
interface AuditPage {
  setViewport(viewport: { width: number; height: number }): Promise<void>
  goto(url: string, options: { waitUntil: 'load'; timeout: number }): Promise<unknown>
  waitForFunction(expression: string, options: { timeout: number }): Promise<unknown>
  evaluate<T>(expression: string): Promise<T>
}

/** The part of Puppeteer's browser this module calls. */
interface AuditBrowser extends TabBrowser<AuditPage> {
  close(): Promise<void>
  process(): ChildProcess | null
}

/** The part of Puppeteer this module calls. */
interface AuditPuppeteer {
  launch(options: {
    executablePath: string
    headless: boolean | 'shell'
    args: string[]
    handleSIGINT: boolean
    handleSIGTERM: boolean
    handleSIGHUP: boolean
    signal: AbortSignal
  }): Promise<AuditBrowser>
}

/**
 * Load the Puppeteer that HyperFrames' producer depends on, so the audit drives the browser build the capture does.
 * @returns the Puppeteer entry.
 */
async function producerPuppeteer(): Promise<AuditPuppeteer> {
  const producer = fileURLToPath(import.meta.resolve('@hyperframes/producer'))
  const entry = createRequire(producer).resolve('puppeteer-core')
  const loaded = await import(pathToFileURL(entry).href) as { default: AuditPuppeteer }
  return loaded.default
}

/**
 * Measure a bundled composition at the given film times.
 * @param html - the bundled document, as the live player plays it.
 * @param chromePath - Chromium executable.
 * @param times - film times in seconds.
 * @param readyMs - how long the composition's player may take to report ready, in milliseconds.
 * @param signal - cancellation; it ends the browser, also one that is still starting.
 * @returns the page's samples, or undefined when the page carries no HyperFrames player to seek.
 * @throws When the browser cannot start, the page fails to load, or the player does not report ready in time.
 */
export async function auditComposition(
  html: string, chromePath: string, times: readonly number[], readyMs: number, signal: AbortSignal,
): Promise<MotionAuditSamples | undefined> {
  const puppeteer = await producerPuppeteer()
  const scratch = await mkdtemp(join(tmpdir(), 'avn-motion-audit-'))
  try {
    const pagePath = join(scratch, 'page.html')
    await writeFile(pagePath, await withMotionAuditScript(html))
    signal.throwIfAborted()
    const browser = await untilEnded(puppeteer.launch({
      executablePath: chromePath,
      headless: basename(chromePath).includes('headless-shell') ? 'shell' : true,
      args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none'],
      // The Host ends on these signals by disposing its plugins, which aborts the audit and ends the browser.
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
      signal,
    }), signal)
    // A program Chrome started, such as Google's updater, may outlive it and hold its output pipes.
    const chrome = browser.process()
    chrome?.once('exit', () => { for (const pipe of chrome.stdio) pipe?.destroy() })
    const measure = async (): Promise<MotionAuditSamples | undefined> => {
      const page = await openTab(browser, signal)
      await page.goto(pathToFileURL(pagePath).href, { waitUntil: 'load', timeout: readyMs })
      await page.waitForFunction('globalThis.__playerReady === true && globalThis.__player !== undefined', { timeout: readyMs })
      const frame = await page.evaluate<{ width: number; height: number }>(`(() => {
        const root = document.querySelector('[data-composition-id][data-width][data-height]')
        return { width: Number(root?.getAttribute('data-width')) || 1920, height: Number(root?.getAttribute('data-height')) || 1080 }
      })()`)
      await page.setViewport(frame)
      const samples = await page.evaluate<MotionAuditSamples | null>(`globalThis.__avnMotionAudit(${JSON.stringify(times)})`)
      return samples ?? undefined
    }
    try {
      return await untilEnded(measure(), signal)
    } finally {
      await browser.close()
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
