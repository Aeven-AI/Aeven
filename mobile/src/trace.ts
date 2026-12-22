/**
 * Write one shell step to the Metro log in development builds; an inspected production bundle adds the time of each step; release builds log nothing.
 * @param parts - the step and its details.
 */
export function trace(...parts: readonly string[]): void {
  if (__DEV__) console.log('[aeven-mobile]', ...parts)
  else if (process.env['EXPO_PUBLIC_AEVEN_INSPECT'] === '1') console.log('[aeven-mobile]', String(Math.round(performance.now())), ...parts)
}
