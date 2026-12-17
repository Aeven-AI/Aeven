/**
 * Which iOS Simulators run on a host, and since when.
 *
 * The hub keeps one capture and touch connection per simulator for its own
 * lifetime and does not notice a simulator that Xcode or `simctl` shut down and
 * started again: the picture freezes and touches go nowhere. The start time
 * read here is what tells the device service that a connection is out of date.
 *
 * @module @aeven/device/simulators
 */
import type { DeviceHostReady } from './host.ts'

/**
 * Read the running simulators' start times.
 * @param host - the host the simulators run on.
 * @returns start time by simulator id, or undefined when the host could not list its simulators.
 */
export async function readSimulatorStarts(host: Pick<DeviceHostReady, 'run'>): Promise<ReadonlyMap<string, string> | undefined> {
  const listed = await host.run('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'])
  if (listed.code !== 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(listed.stdout)
  } catch {
    // simctl replaced its JSON with a diagnostic; nothing is known about the simulators.
    return undefined
  }
  const runtimes = (parsed as { devices?: unknown } | null)?.devices
  if (typeof runtimes !== 'object' || runtimes === null) return undefined
  const starts = new Map<string, string>()
  for (const simulators of Object.values(runtimes)) {
    if (!Array.isArray(simulators)) continue
    for (const simulator of simulators as { udid?: unknown; state?: unknown; lastUsedAt?: unknown }[]) {
      if (simulator.state !== 'Booted' || typeof simulator.udid !== 'string') continue
      // simctl sets lastUsedAt when a simulator starts and leaves it alone while it runs.
      starts.set(simulator.udid, typeof simulator.lastUsedAt === 'string' ? simulator.lastUsedAt : '')
    }
  }
  return starts
}
