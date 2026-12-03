/**
 * The agent pointer drawn inside the page it acts on, through that page's CDP
 * session: the Aeven extension's tabs, Chrome over its debugging connection, and
 * the desktop's sidebar guests all draw it this way, so the pointer animates in
 * the page's own renderer and stays where it is when the page scrolls.
 * @module
 */

import type { BrowserTarget, CursorStep } from './engine.ts'

/** A point in the page's viewport CSS pixels. */
export interface PagePoint {
  readonly x: number
  readonly y: number
}

/** How a step is drawn in the page. */
export interface PageCursorOptions {
  /** Wait for the pointer to arrive before resolving. */
  readonly wait: boolean
  /** The most the arrival wait takes, in ms. */
  readonly timeoutMs: number
  /** Cancels the wait. */
  readonly signal: AbortSignal
  /**
   * Where the pointer enters from when the page shows none, such as the browser toolbar control another pointer
   * last pressed; it may lie outside the viewport. Absent, a hidden pointer appears at its target.
   */
  readonly from?: PagePoint | undefined
}

/**
 * The overlay call one step makes.
 * @param step - the step.
 * @returns the call's source, or undefined for a step the page does not draw.
 */
function callOf(step: CursorStep): string | undefined {
  const point = JSON.stringify({ x: step.x, y: step.y })
  switch (step.action) {
    case 'move': return `moveTo(${point})`
    case 'click': return `click(${point})`
    case 'type': return `type(${point})`
    case 'scroll': return `scroll(${point})`
    case 'cancel': return 'hide({ immediate: true })'
    case 'control': return undefined
    default: {
      const unknown: never = step.action
      throw new Error(`unknown pointer action ${String(unknown)}`)
    }
  }
}

/**
 * Draw one pointer step in a page, installing the overlay into the document when it has none.
 *
 * A page nobody can see draws nothing and is not waited for, as ChatGPT's agent does: a background
 * page barely animates, so every wait would run to its cap.
 * @param debugger_ - the page's CDP session.
 * @param overlayScript - the agent pointer as a classic page script (the overlay package's IIFE bundle).
 * @param step - the step; a `control` step is not drawn in the page.
 * @param options - the wait, its cap and cancellation, and where a hidden pointer enters from.
 * @returns once the step is drawn, and once the pointer arrived when asked to wait.
 * @throws the signal's reason when it aborts during the wait.
 */
export async function presentCursorInPage(
  debugger_: BrowserTarget['debugger'],
  overlayScript: string,
  step: CursorStep,
  options: PageCursorOptions,
): Promise<void> {
  const call = callOf(step)
  if (call === undefined) return
  const entry = options.from === undefined || step.action === 'cancel' ? '' : `if (!overlay.showing) overlay.moveTo(${JSON.stringify(options.from)});`
  const draw = `(() => {
    if (document.visibilityState !== "visible") return "hidden";
    const overlay = window.__aevenOverlay;
    if (!overlay) return "missing";
    overlay.attach({ decorations: false });
    ${entry}
    overlay.${call};
    return "drawn";
  })()`
  const evaluate = async (expression: string): Promise<unknown> => {
    const reply = await debugger_.sendCommand('Runtime.evaluate', { expression, returnByValue: true }) as { result?: { value?: unknown } }
    return reply.result?.value
  }
  let drawn = await evaluate(draw)
  if (drawn === 'missing') {
    // Nothing to hide in a document that never showed the pointer.
    if (step.action === 'cancel') return
    await evaluate(`if (!window.__aevenOverlay) { ${overlayScript} } true`)
    drawn = await evaluate(draw)
  }
  if (!options.wait || drawn !== 'drawn') return
  const { signal } = options
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    await Promise.race([
      debugger_.sendCommand('Runtime.evaluate', { expression: 'window.__aevenOverlay?.arrived()', awaitPromise: true, returnByValue: true }),
      new Promise((resolve) => { timer = setTimeout(resolve, options.timeoutMs) }),
      new Promise((_resolve, reject) => {
        abort = (): void => { reject(signal.reason as Error) }
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    clearTimeout(timer)
    if (abort !== undefined) signal.removeEventListener('abort', abort)
  }
}
