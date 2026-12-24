/** The agent's browser engine, which this app holds itself, and the pointer script the web build serves. */

import { APP_ORIGIN } from '../config'

type Engine = typeof import('@aeven/browser-engine')

/** @returns the engine module. */
export function loadEngine(): Promise<Engine> { return import('@aeven/browser-engine') }

let overlay: Promise<string> | undefined
/** @returns the agent pointer's page script, or empty when the deployment serves none. */
export function overlayScript(): Promise<string> {
  overlay ??= (async () => {
    const page = await (await fetch(`${APP_ORIGIN}/`)).text()
    const address = /<meta name="avn-browser-overlay" content="([^"]+)"/u.exec(page)?.[1]
    if (address === undefined) return ''
    const response = await fetch(new URL(address, `${APP_ORIGIN}/`).href)
    return response.ok ? await response.text() : ''
  })().catch((error: unknown) => {
    console.warn('[browser] the agent pointer script did not load', error)
    overlay = undefined
    return ''
  })
  return overlay
}
