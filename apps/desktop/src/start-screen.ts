/**
 * The screen the shell shows in its window while the backend boots, so a launch
 * paints something immediately instead of nothing at all.
 *
 * The window renders this page from the shell's own `avn-app://shell` origin
 * before the deployment is read, the login shell is queried, or a Host is
 * started, and it is replaced by the application's own address once the backend
 * is ready. It draws nothing but the shared loading face, on the colours the
 * client's preloader paints next, so the handover moves no pixel.
 * @module @aeven/desktop/start-screen
 */

import { readFile } from 'node:fs/promises'
import { load } from 'js-yaml'
import { brandDocumentHead, loadingFace, loadingFaceStyles, SPINNER_PX } from './brand-page.ts'
import type { DesktopReleaseStep } from './project-manager.ts'
import type { DesktopUpdateState } from './ipc.ts'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'

/**
 * Scheme the start screen paints in: the built-in theme preference the
 * client paints with next, where `system` follows the operating system.
 */
export type StartScreenScheme = 'light' | 'dark' | 'system'

/** Cover and ink of each scheme, the client preloader's own. */
const START_PALETTE = {
  light: '--avn-start-bg:rgb(242,242,242);--avn-start-ink:#000000',
  dark: '--avn-start-bg:#111111;--avn-start-ink:rgb(249,250,251)',
} as const

/**
 * Track under the progress bar in each scheme: one step darker than the cover in
 * light and one lighter in dark, since the Settings track colour is the cover itself.
 */
const START_TRACK = {
  light: '--avn-start-track:rgb(205,205,205)',
  dark: '--avn-start-track:rgb(51,51,51)',
} as const

/**
 * Share of the progress bar each release step fills. The project manager
 * reports steps, not bytes, so the bar moves to a fixed mark as each step starts.
 */
export const START_STEP_PERCENT: Readonly<Record<DesktopReleaseStep, number>> = {
  unpacking: 20,
  installing: 55,
  checking: 90,
}

/**
 * Read the theme preference from the Host's settings document. The start
 * screen shows before any Host runs, so the shell reads the file itself.
 * @param file - the settings document, `settings.yaml` under the Aeven home.
 * @returns its `ui-theme.preference`, or `system` when the document is absent,
 * unparsable, or holds no built-in preference — the Host's own default.
 */
export async function readStartScreenScheme(file: string): Promise<StartScreenScheme> {
  let text: string
  let document: unknown
  try {
    text = await readFile(file, 'utf8')
  } catch {
    // The document exists only once a setting has been changed.
    return 'system'
  }
  try {
    document = load(text)
  } catch {
    // The Host refuses an unparsable document at boot and reports it there.
    return 'system'
  }
  const theme = typeof document === 'object' && document !== null
    ? (document as Record<string, unknown>)['ui-theme']
    : undefined
  const preference = typeof theme === 'object' && theme !== null
    ? (theme as Record<string, unknown>)['preference']
    : undefined
  return preference === 'light' || preference === 'dark' ? preference : 'system'
}

/** Path of the start screen on the shell's own origin. */
export const START_PAGE_PATH = '/start.html'

/** Address the shell loads the start screen from. */
export function startPageUrl(): string {
  return `avn-app://shell${START_PAGE_PATH}`
}

/**
 * The macOS window's drag area: full width, because this page has no controls
 * and nothing but the window to move. It is an element in the document, since
 * Chromium reads `-webkit-app-region` from elements and ignores pseudo-elements.
 */
const DRAG_BAND = '<div class="avn-drag-band" aria-hidden="true"></div>'

/**
 * Styles the window's own scheme and ink: the colours the client's preloader
 * paints as soon as it replaces this page.
 * @param platform - host platform, which decides whether this page drags the window.
 * @param scheme - scheme the page paints in.
 */
function startPageStyles(platform: NodeJS.Platform, scheme: StartScreenScheme): string {
  return (scheme === 'system'
    ? `html{color-scheme:light dark}:root{${START_PALETTE.light}}`
      + `@media (prefers-color-scheme:dark){:root{${START_PALETTE.dark}}}`
      + `:root{${START_TRACK.light}}@media (prefers-color-scheme:dark){:root{${START_TRACK.dark}}}`
    : `html{color-scheme:${scheme}}:root{${START_PALETTE[scheme]}}:root{${START_TRACK[scheme]}}`)
    + 'html,body{margin:0;height:100%;background:var(--avn-start-bg);color:var(--avn-start-ink)}'
    + 'body{display:flex;align-items:center;justify-content:center}'
    + (platform === 'darwin'
      ? 'body{user-select:none;-webkit-app-region:drag}.avn-drag-band{position:fixed;top:0;left:0;right:0;height:calc(8px + var(--dsw-aeven-control-size,40px));z-index:2001;user-select:none;-webkit-app-region:drag}'
      : '')
    + loadingFaceStyles()
    + '.logo,.spinner{color:var(--avn-start-ink)}'
    // Positioned out of flow, so a line appearing never moves the mark and spinner the client's preloader repaints.
    + 'main{position:relative}'
    + '.avn-start-status{position:absolute;top:100%;left:50%;transform:translateX(-50%);width:min(80vw,260px);'
    + 'margin:14px 0 0;text-align:center;font:14px/1.4 \'Google Sans Flex\',\'Google Sans\',sans-serif;'
    + 'color:var(--avn-start-ink)}'
    // The bar takes the spinner's slot, the last row of the face, while the shell reports work; `data-avn-progress`
    // is `known` for a filled share and `unknown` for a sweep. Its shape is the Settings meter's, in the page ink.
    + `.avn-start-progress{position:absolute;left:50%;bottom:0;height:${String(SPINNER_PX)}px;transform:translateX(-50%);`
    + 'display:none;align-items:center}'
    + 'main[data-avn-progress] .spinner{visibility:hidden}main[data-avn-progress] .avn-start-progress{display:flex}'
    + '.avn-start-track{position:relative;display:block;width:240px;height:8px;overflow:hidden;border-radius:4px;'
    + 'background:var(--avn-start-track)}'
    + '.avn-start-fill{display:block;width:0;height:100%;border-radius:4px;background:var(--avn-start-ink);transition:width .3s}'
    + 'main[data-avn-progress=unknown] .avn-start-fill{position:absolute;inset:0 auto 0 0;width:30%;'
    + 'animation:avn-start-sweep 1.4s ease-in-out infinite}'
    + '@keyframes avn-start-sweep{from{transform:translateX(-100%)}to{transform:translateX(340%)}}'
    + '@media (prefers-reduced-motion:reduce){.avn-start-fill{transition:none}'
    + 'main[data-avn-progress=unknown] .avn-start-fill{animation:none;width:100%;opacity:.4}}'
}

/**
 * The line under the spinner the shell writes while a launch does visible work,
 * such as installing an update; empty otherwise.
 */
const STATUS_LINE = '<p class="avn-start-status" role="status" aria-live="polite"></p>'

/** The progress bar the shell shows in the spinner's place while it writes a status line. */
const PROGRESS_BAR = '<div class="avn-start-progress" aria-hidden="true"><span class="avn-start-track">'
  + '<span class="avn-start-fill"></span></span></div>'

/**
 * Script that writes one status line and the bar's share into the start screen.
 * @param text - the line, already localized.
 * @param percent - filled share from 0 to 100, `null` for work of unknown size,
 * or `undefined` for a line with no work in flight, which hides the bar and shows the spinner again.
 * @returns a statement for `webContents.executeJavaScript`.
 */
export function startStatusScript(text: string, percent: number | null | undefined): string {
  const head = '{const main=document.querySelector(\'main\');const line=document.querySelector(\'.avn-start-status\');'
    + `const fill=document.querySelector('.avn-start-fill');if(line)line.textContent=${JSON.stringify(text)};`
  if (percent === undefined) return `${head}if(main&&fill){delete main.dataset.avnProgress;fill.style.width=''}}`
  return head
    + `if(main&&fill){main.dataset.avnProgress=${JSON.stringify(percent === null ? 'unknown' : 'known')};`
    + `fill.style.width=${JSON.stringify(percent === null ? '' : `${String(percent)}%`)}}}`
}

/** Start-screen copy for the release stream's states. */
type StartScreenUpdateMessages = Pick<DesktopMessages,
  | 'updateCheckAfterStartup' | 'updateCheckCurrent' | 'updateCheckDownloading' | 'updateCheckPreparing'
  | 'updateCheckReady' | 'updateCheckInstalling' | 'updateCheckFailed' | 'updateCheckFailedWith'>

/**
 * The start screen's line and bar for one release-stream state: the update popup's sentences, with a bar while
 * work is in flight, so a check asked for during startup reads the same before and after the page takes over.
 * @param state - the state the update coordinator published.
 * @param messages - the shell's copy.
 * @returns the line, and the bar's share as {@link startStatusScript} takes it.
 */
export function startScreenUpdateStatus(
  state: DesktopUpdateState,
  messages: StartScreenUpdateMessages,
): { readonly text: string; readonly percent: number | null | undefined } {
  switch (state.phase) {
    case 'checking': return { text: messages.updateCheckAfterStartup, percent: null }
    case 'idle': return { text: messages.updateCheckCurrent, percent: undefined }
    case 'available':
    case 'downloading':
      return { text: messages.updateCheckDownloading, percent: state.percent ?? null }
    case 'preparing': return { text: messages.updateCheckPreparing, percent: null }
    case 'ready': return { text: messages.updateCheckReady, percent: undefined }
    case 'installing': return { text: messages.updateCheckInstalling, percent: null }
    case 'error':
      return {
        text: state.message === undefined
          ? messages.updateCheckFailed
          : formatDesktopMessage(messages.updateCheckFailedWith, { message: state.message }),
        percent: undefined,
      }
  }
}

/**
 * Build the start screen document.
 * @param platform - host platform, which decides whether this page drags the window.
 * @param scheme - scheme the page paints in; `system` follows the operating system.
 * @returns a complete HTML document for the start screen window.
 */
export function startPageDocument(platform: NodeJS.Platform, scheme: StartScreenScheme = 'system'): string {
  return brandDocumentHead(scheme === 'system' ? 'light dark' : scheme, `<style>${startPageStyles(platform, scheme)}</style>`)
    + `<body>${platform === 'darwin' ? DRAG_BAND : ''}${loadingFace(undefined, PROGRESS_BAR + STATUS_LINE)}</body></html>`
}
