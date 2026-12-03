/**
 * The sidebar browser's guests as engine targets, and what the engine may do on
 * this computer. A guest's page steps draw the pointer inside its page, as the
 * Aeven extension draws it in its tabs, once the window that shows the guest
 * answered whether the guest is on screen and where its own pointer stood. A
 * `control` step goes to that window, which draws the pointer over its toolbar
 * and reports the pointer arrived (`acknowledgeBrowserCursor`).
 */

import { app, clipboard, type WebContents } from 'electron'
import { access, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { presentCursorInPage, type BrowserTarget, type CursorStep, type EngineHost } from '@aeven/browser-engine'
import { overlayScript } from './browser-chrome.ts'
import { DESKTOP_IPC, type DesktopBrowserCursor, type DesktopBrowserCursorReply } from './ipc.ts'

/**
 * How long a page step waits for the window's answer before drawing anyway, in ms. The window answers on
 * receipt, so the cap only matters for a window that is busy or gone.
 */
const PAGE_STEP_REPLY_MS = 250

/** Number of the next pointer step. */
let nextCursorSequence = 1
/** Waiters for the window's acknowledgement, keyed by step; each belongs to the guest and app renderer that announced it. */
const cursorArrivals = new Map<number, { guest: WebContents; finish: (reply?: DesktopBrowserCursorReply) => void }>()
/** One target per guest, so the engine's per-target state follows the guest. */
const targets = new WeakMap<WebContents, BrowserTarget>()

/**
 * Acknowledge an owned cursor step from its app renderer.
 * @param sender - renderer reporting arrival.
 * @param guestId - guest receiving the action.
 * @param sequence - step that settled or became invisible.
 * @param reply - a page step's answer.
 */
export function acknowledgeBrowserCursor(sender: WebContents, guestId: number, sequence: number, reply?: DesktopBrowserCursorReply): void {
  const pending = cursorArrivals.get(sequence)
  if (pending?.guest.id === guestId && pending.guest.hostWebContents === sender) pending.finish(reply)
}

/**
 * Send a step to the window that shows a guest and wait for its acknowledgement.
 * @param guest - the guest acted on.
 * @param cursor - the step.
 * @param timeoutMs - the most the wait takes; it then resolves with no reply.
 * @param signal - cancels the wait; for a `control` step it also withdraws the window's pointer.
 * @returns the window's reply, or undefined when it sent none in time.
 */
function askWindow(
  guest: WebContents, cursor: CursorStep, timeoutMs: number, signal: AbortSignal,
): Promise<DesktopBrowserCursorReply | undefined> {
  const sequence = nextCursorSequence++
  const host = guest.hostWebContents
  if (host == null || host.isDestroyed()) return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    const finish = (reply?: DesktopBrowserCursorReply): void => {
      clearTimeout(timer)
      cursorArrivals.delete(sequence)
      signal.removeEventListener('abort', abort)
      resolve(reply)
    }
    const abort = (): void => {
      if (cursor.action === 'control' && !host.isDestroyed()) {
        host.send(DESKTOP_IPC.browserCursor, { webContentsId: guest.id, sequence, action: 'cancel', x: 0, y: 0 } satisfies DesktopBrowserCursor)
      }
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the aborting caller's own reason is propagated intact.
      reject(signal.reason)
      finish()
    }
    const timer = setTimeout(() => { finish() }, timeoutMs)
    cursorArrivals.set(sequence, { guest, finish })
    signal.addEventListener('abort', abort, { once: true })
    host.send(DESKTOP_IPC.browserCursor, { webContentsId: guest.id, sequence, ...cursor } satisfies DesktopBrowserCursor)
  })
}

/**
 * Present one pointer step for a guest: a `control` step through the window's toolbar pointer, any other in the page.
 * @param guest - the guest acted on.
 * @param cursor - the step.
 * @param wait - whether to wait for the pointer to arrive.
 * @param timeoutMs - the most the arrival wait takes.
 * @param signal - cancels the wait and withdraws the pointer.
 * @returns once the step is drawn, and once the pointer arrived when asked to wait.
 */
async function presentCursor(guest: WebContents, cursor: CursorStep, wait: boolean, timeoutMs: number, signal: AbortSignal): Promise<void> {
  if (cursor.action === 'control') {
    if (wait) await askWindow(guest, cursor, timeoutMs, signal)
    else void askWindow(guest, cursor, timeoutMs, signal).catch(() => undefined)
    return
  }
  const page = guest.debugger as unknown as BrowserTarget['debugger']
  try {
    // The window hides its own pointer on a page step, and says where it stood so the page's pointer takes over there.
    const reply = await askWindow(guest, cursor, PAGE_STEP_REPLY_MS, signal)
    // A withdrawal applies whether or not the guest is on screen.
    if ((cursor.action !== 'cancel' && reply?.draw === false) || guest.isDestroyed() || !guest.debugger.isAttached()) return
    await presentCursorInPage(page, overlayScript(), cursor, { wait, timeoutMs, signal, from: reply?.from })
  } catch (error) {
    // A cancelled action withdraws the pointer it was showing.
    if (signal.aborted && !guest.isDestroyed() && guest.debugger.isAttached()) {
      void presentCursorInPage(page, overlayScript(), { action: 'cancel', x: 0, y: 0 }, { wait: false, timeoutMs: 0, signal: new AbortController().signal }).catch(() => undefined)
    }
    throw error
  }
}

/**
 * A sidebar guest as an engine target.
 * @param guest - the guest's web contents.
 * @returns the same target for the same guest.
 */
export function guestTarget(guest: WebContents): BrowserTarget {
  let target = targets.get(guest)
  if (target === undefined) {
    target = {
      id: guest.id,
      debugger: guest.debugger as unknown as BrowserTarget['debugger'],
      getURL: () => guest.getURL(),
      getTitle: () => guest.getTitle(),
      insertText: text => guest.insertText(text),
      sendInputEvent: (event) => { guest.sendInputEvent(event) },
      session: { fetch: (input, init) => guest.session.fetch(input, init) },
      emit: event => guest.emit(event),
      presentCursor: (cursor, wait, timeoutMs, signal) => presentCursor(guest, cursor, wait, timeoutMs, signal),
    }
    targets.set(guest, target)
  }
  return target
}

/**
 * A path in the user's Downloads folder that no file holds yet.
 * @param name - the preferred file name.
 * @returns the absolute path.
 */
async function freeDownloadPath(name: string): Promise<string> {
  const folder = app.getPath('downloads')
  const extension = extname(name)
  const stem = name.slice(0, name.length - extension.length)
  for (let attempt = 0; ; attempt++) {
    const candidate = join(folder, attempt === 0 ? name : `${stem} (${String(attempt)})${extension}`)
    try {
      await access(candidate)
    } catch {
      // No file at this path, so the export takes it.
      return candidate
    }
  }
}

/** What the engine may do on this computer: attach local files, save to Downloads, and use the clipboard. */
export const DESKTOP_ENGINE_HOST: EngineHost = {
  async resolveFiles(paths) {
    return await Promise.all(paths.map(async (path) => {
      const canonical = await realpath(path)
      if (!(await stat(canonical)).isFile()) throw new Error(`not a regular file: ${basename(canonical)}`)
      return canonical
    }))
  },
  async saveDownload(name, bytes) {
    const path = await freeDownloadPath(name)
    await writeFile(path, bytes)
    return path
  },
  clipboard: {
    readText: () => clipboard.readText(),
    writeText: (text) => { void clipboard.writeText(text) },
  },
}
