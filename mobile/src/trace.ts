/**
 * Write one shell step to the Metro log in development builds; release builds log nothing.
 * @param parts - the step and its details.
 */
export function trace(...parts: readonly string[]): void {
  if (__DEV__) console.log('[aeven-mobile]', ...parts)
}
