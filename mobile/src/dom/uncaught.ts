/** An error nobody caught costs the work it came from, as in a browser: it is written down, and the rest goes on. */
export function uncaught(error: unknown): void { console.error('[app] uncaught', error) }
