/**
 * The account's time on this device. A computer's clock can be minutes or days off, and a change it stamps would then
 * win or lose against other devices' changes by that error, so a provider states what its server's clock read and every
 * time that travels to another device is taken from {@link accountNow}.
 */

/** How far this computer's clock is ahead of the server's, in milliseconds; negative when it is behind. */
let ahead = 0

/**
 * State what the sync server's clock reads now. One process has one clock, so the last statement holds for every account.
 * @param serverTime - the server's time, in milliseconds since the Unix epoch.
 * @param toleranceMs - the difference up to which this computer's clock counts as right, which covers how long the
 * statement travelled and how coarse it is.
 */
export function stateServerTime(serverTime: number, toleranceMs: number): void {
  const difference = Date.now() - serverTime
  ahead = Math.abs(difference) > toleranceMs ? difference : 0
}

/**
 * The time to stamp on what other devices compare with their own, and to compare such a stamp with.
 * @returns milliseconds since the Unix epoch by the server's clock once a provider stated it, else by this computer's.
 */
export function accountNow(): number {
  return Date.now() - ahead
}
