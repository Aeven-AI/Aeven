/** The agent's browser engine and pointer script for the phone browser, loaded on first use. */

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
export function loadEngine(): Promise<Engine> {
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
export function overlayScript(): Promise<string> {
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
