/**
 * Phone apps on the simulators and emulators beside a conversation. An Expo project's one dev server answers the
 * preview and the devices, so an app opened on a device is the app the preview shows, and an edit reaches both at
 * once. The dev server itself opens the app: it puts Expo Go on the device when it is missing or too old for the
 * project, and links the device to its own port.
 * @module
 */
import type { DeviceService, DeviceSession } from '@aeven/device'
import type { DevProject, DevServerLoan, DevServers } from './dev-server.ts'

/** Why an app is not running on a device. */
export type PhoneOpenRefusal =
  /** The folder holds no Expo project. */
  | 'not-phone-app'
  /** This Host runs no dev servers, or has no device support. */
  | 'unavailable'
  /** The packages the project's folder lacks could not be installed, which was reported. */
  | 'not-installed'
  /** The project's dev server did not start, which was reported. */
  | 'not-started'

/** An app opened on a device, or why it was not: a refusal, or what the dev server said went wrong. */
export type PhoneOpenResult =
  | { readonly kind: 'opened' }
  | { readonly kind: 'refused'; readonly reason: PhoneOpenRefusal }
  | { readonly kind: 'failed'; readonly detail: string }

/** What {@link PhoneDevices} needs from its plugin. */
export interface PhoneDevicesOptions {
  /** The device service, when this Host has one. */
  readonly devices: () => DeviceService | undefined
  /** The dev servers, on a Host that runs them. */
  readonly servers: DevServers | undefined
  /** How long a dev server may take to open its app on a device, in milliseconds; the first time downloads Expo Go. */
  readonly openTimeoutMs: number
}

/** An app a device shows: its dev server on loan until the conversation closes the device. */
interface Shown {
  readonly loan: DevServerLoan
  readonly stop: AbortController
}

/** Opens phone apps on devices and keeps their dev servers running while the devices stay open. */
export class PhoneDevices {
  /** By conversation and device: a device shows one app at a time. */
  private readonly shown = new Map<string, Shown>()

  /** @param options - the device service, the dev servers and the time an app may take to open. */
  constructor(private readonly options: PhoneDevicesOptions) {}

  /**
   * Whether phone apps can run on devices here.
   * @returns true on a Host with device support and dev servers.
   */
  available(): boolean {
    return this.options.servers !== undefined && this.options.devices() !== undefined
  }

  /**
   * Make a phone app ready to open on a device, installing the packages its folder lacks, such as those of an app made
   * in the cloud.
   * @param project - the app's project, or undefined for a folder that holds none.
   * @returns undefined once it can open, or why it cannot.
   */
  async prepare(project: DevProject | undefined): Promise<PhoneOpenRefusal | undefined> {
    if (project?.kind !== 'expo') return 'not-phone-app'
    if (this.options.devices() === undefined || this.options.servers === undefined) return 'unavailable'
    return await this.options.servers.install(project) ? undefined : 'not-installed'
  }

  /**
   * Have an app's dev server compile what a platform loads, while the device to show it starts: the device then finds
   * its code ready. Each platform has code of its own, so the preview's is no help. Nothing depends on it; the device
   * asks for the code itself.
   * @param project - the app's project, or undefined for a folder that holds none.
   * @param platform - the device's platform.
   * @param signal - ends the work, such as when the device did not open.
   */
  async compile(project: DevProject | undefined, platform: DeviceSession['platform'], signal: AbortSignal): Promise<void> {
    const { servers } = this.options
    if (project?.kind !== 'expo' || servers === undefined || !await servers.install(project) || signal.aborted) return
    const loan = await servers.lend(project, 'person')
    if (loan === undefined) return
    try {
      const manifest = await fetch(`${loan.origin}/`, {
        headers: { 'Expo-Platform': platform, Accept: 'application/expo+json,application/json' }, signal,
      })
      const { launchAsset } = await manifest.json() as { launchAsset?: { url?: unknown } }
      if (typeof launchAsset?.url !== 'string') return
      const { pathname, search } = new URL(launchAsset.url)
      const code = await fetch(`${loan.origin}${pathname}${search}`, { signal })
      // The answer ends once all of it is compiled; the device asks for the bytes itself.
      await code.body?.pipeTo(new WritableStream())
    } catch {
      // The device did not open, or the app does not compile, which the device shows as it loads the app.
    } finally {
      loan.release()
    }
  }

  /**
   * Open a phone app on a device the conversation holds, starting the app's dev server when none runs. The dev server
   * keeps running until the conversation closes the device or opens another app on it.
   * @param device - the conversation's open device.
   * @param project - the app's project, or undefined for a folder that holds none.
   * @param signal - stops waiting for the app to open.
   * @returns whether the app opened; it then loads its code, which takes a few seconds the first time.
   */
  async open(device: DeviceSession, project: DevProject | undefined, signal: AbortSignal): Promise<PhoneOpenResult> {
    if (project?.kind !== 'expo') return { kind: 'refused', reason: 'not-phone-app' }
    const devices = this.options.devices()
    if (devices === undefined || this.options.servers === undefined) return { kind: 'refused', reason: 'unavailable' }
    if (!await this.options.servers.install(project)) return { kind: 'refused', reason: 'not-installed' }
    signal.throwIfAborted()
    const loan = await this.options.servers.lend(project, 'person')
    if (loan === undefined) return { kind: 'refused', reason: 'not-started' }
    let kept = false
    try {
      const response = await fetch(`${loan.origin}/_expo/open?platform=${device.platform}`, {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.openTimeoutMs)]),
      })
      const answer = (await response.json().catch((error: unknown) => {
        if (!(error instanceof SyntaxError)) throw error
        // An answer that is not JSON says nothing but its status.
        return null
      }) ?? {}) as { url?: unknown; details?: unknown; error?: unknown }
      const reason = [answer.details, answer.error].find(text => typeof text === 'string')
      if (!response.ok || typeof answer.url !== 'string') {
        return { kind: 'failed', detail: reason ?? `the dev server answered ${String(response.status)}` }
      }
      await this.openOnOwn(devices, device, answer.url)
      this.keep(devices, device, loan)
      kept = true
      return { kind: 'opened' }
    } catch (error: unknown) {
      signal.throwIfAborted()
      return { kind: 'failed', detail: error instanceof Error ? error.message : String(error) }
    } finally {
      if (!kept) loan.release()
    }
  }

  /** Give every dev server back. */
  stopAll(): void {
    for (const { stop, loan } of this.shown.values()) {
      stop.abort()
      loan.release()
    }
    this.shown.clear()
  }

  /**
   * Open the app's link on the conversation's own device when more than one of its platform runs: the dev server opens
   * the first one it finds, which may be another.
   */
  private async openOnOwn(devices: DeviceService, device: DeviceSession, url: string): Promise<void> {
    const running = devices.snapshot().devices
      .filter(entry => entry.hostId === device.hostId && entry.platform === device.platform && entry.booted)
    if (running.length < 2) return
    if (device.platform === 'android') {
      const port = `tcp:${new URL(url).port}`
      const { run } = await devices.readiness(device.hostId)
      await run('adb', ['-s', device.deviceId, 'reverse', port, port])
    }
    await devices.action({ hostId: device.hostId, deviceId: device.deviceId, type: 'openUrl', url })
  }

  /** Hold the dev server until the conversation no longer holds the device. */
  private keep(devices: DeviceService, device: DeviceSession, loan: DevServerLoan): void {
    const key = JSON.stringify([device.sessionId, device.hostId, device.deviceId])
    const stop = new AbortController()
    const previous = this.shown.get(key)
    const shown: Shown = { loan, stop }
    this.shown.set(key, shown)
    previous?.stop.abort()
    previous?.loan.release()
    const follow = async (): Promise<void> => {
      for await (const { sessions } of devices.watch(stop.signal)) {
        const open = sessions.some(entry => entry.sessionId === device.sessionId
          && entry.hostId === device.hostId && entry.deviceId === device.deviceId)
        if (!open) break
      }
    }
    void follow().finally(() => {
      loan.release()
      if (this.shown.get(key) === shown) this.shown.delete(key)
    })
  }
}
