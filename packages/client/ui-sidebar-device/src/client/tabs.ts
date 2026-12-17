/**
 * Which device each Device pill shows.
 *
 * A pill shows the device list until a device is chosen in it, and from then on
 * only that device, so every simulator and emulator a chat has open sits in a
 * pill of its own. A device the model opens goes to the pill that already shows
 * it, else to a pill still on its list, else to a new one. The choices are kept
 * per pill in browser storage, so a reload restores them.
 */
import type { DevicePlatform } from '@aeven/device/types'

/** A device's address within the device state. */
export interface DeviceKey {
  readonly hostId: string
  readonly deviceId: string
}

/** A device as a pill asks the Host to open it. */
export interface DeviceRequest extends DeviceKey {
  readonly platform: DevicePlatform
  readonly name: string
}

/** Key prefix for a pill's record: the device it shows, or `null` while it shows the list. */
const STORAGE_PREFIX = 'avn.sidebar-device.pill'

const sameDevice = (a: DeviceKey, b: DeviceKey): boolean => a.hostId === b.hostId && a.deviceId === b.deviceId

function readPills(sessionId: string): Map<string, DeviceKey | null> {
  const pills = new Map<string, DeviceKey | null>()
  const prefix = `${STORAGE_PREFIX}.${sessionId}.`
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      const parsed = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<DeviceKey> | null
      pills.set(key.slice(prefix.length), typeof parsed?.hostId === 'string' && typeof parsed.deviceId === 'string'
        ? { hostId: parsed.hostId, deviceId: parsed.deviceId }
        : null)
    }
  } catch {
    // Storage unavailable or a record unparsable: the remaining pills open on their list.
  }
  return pills
}

function writePill(sessionId: string, surfaceId: string, device: DeviceKey | null | undefined): void {
  try {
    const key = `${STORAGE_PREFIX}.${sessionId}.${surfaceId}`
    if (device === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(device))
  } catch {
    // Same unavailable storage as readPills: the choice holds until the page reloads.
  }
}

/** The Device pills of every chat and the device each one shows. */
export class DeviceTabs {
  private readonly sessions = new Map<string, Map<string, DeviceKey | null>>()
  /** Devices waiting for the new pill that was requested for them, oldest first. */
  private readonly waiting = new Map<string, DeviceKey[]>()
  /** Devices a pill asked the Host to open; a booting Android device changes its id, so the request is kept whole. */
  private readonly opening = new Map<string, { readonly sessionId: string; readonly surfaceId: string; readonly device: DeviceRequest }>()
  private readonly listeners = new Set<() => void>()

  /** @param openPill - shows a chat's pill with this id, or opens a new Device pill without one. */
  constructor(private readonly openPill: (sessionId: string, surfaceId: string | undefined) => void) {}

  /**
   * Observe changes to what the pills show.
   * @param listener - called after each change.
   * @returns disposer removing the listener.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * The device one pill shows.
   * @param sessionId - the pill's chat.
   * @param surfaceId - the pill.
   * @returns the device, null while the pill shows the list, or undefined before the pill joined.
   */
  shown(sessionId: string, surfaceId: string): DeviceKey | null | undefined {
    return this.pills(sessionId).get(surfaceId)
  }

  /**
   * Add a pill that has just been opened; it takes the device waiting for it, else starts on the list.
   * @param sessionId - the pill's chat.
   * @param surfaceId - the pill.
   */
  join(sessionId: string, surfaceId: string): void {
    if (this.pills(sessionId).has(surfaceId)) return
    const waiting = this.waiting.get(sessionId) ?? []
    const device = waiting.shift()
    this.write(sessionId, surfaceId, device ?? null)
    // The column holds one pending request per chat, so each further device asks once the one before it is placed.
    if (waiting.length > 0) this.openPill(sessionId, undefined)
    else this.waiting.delete(sessionId)
  }

  /**
   * Forget a pill the user closed.
   * @param sessionId - the pill's chat.
   * @param surfaceId - the pill.
   */
  leave(sessionId: string, surfaceId: string): void {
    this.write(sessionId, surfaceId, undefined)
  }

  /**
   * Change what an open pill shows; a pill closed in the meantime stays closed.
   * @param sessionId - the pill's chat.
   * @param surfaceId - the pill.
   * @param device - the device, or null for the list.
   */
  show(sessionId: string, surfaceId: string, device: DeviceKey | null): void {
    if (this.pills(sessionId).has(surfaceId)) this.write(sessionId, surfaceId, device)
  }

  /**
   * The other pill of a chat that already shows a device.
   * @param sessionId - the chat.
   * @param device - the device.
   * @param except - the pill that is asking.
   * @returns the pill's id, or undefined when no other pill shows the device.
   */
  holder(sessionId: string, device: DeviceKey, except?: string): string | undefined {
    for (const [surfaceId, shown] of this.pills(sessionId)) {
      if (surfaceId !== except && shown !== null && sameDevice(shown, device)) return surfaceId
    }
    return undefined
  }

  /**
   * Note that a pill is asking the Host to open a device, so the session the Host reports belongs to that pill.
   * @param sessionId - the pill's chat.
   * @param surfaceId - the pill.
   * @param device - the requested device.
   * @returns disposer to call once the Host answered.
   */
  request(sessionId: string, surfaceId: string, device: DeviceRequest): () => void {
    const key = `${sessionId}\u0000${surfaceId}`
    const entry = { sessionId, surfaceId, device }
    this.opening.set(key, entry)
    return () => {
      if (this.opening.get(key) === entry) this.opening.delete(key)
    }
  }

  /**
   * Show one open pill.
   * @param sessionId - the pill's chat.
   * @param surfaceId - the pill.
   */
  reveal(sessionId: string, surfaceId: string): void {
    this.openPill(sessionId, surfaceId)
  }

  /**
   * Show the device list: the pill already on it, else a new one.
   * @param sessionId - the chat.
   */
  showList(sessionId: string): void {
    this.openPill(sessionId, this.listPill(sessionId))
  }

  /**
   * Show a device the Host reports as newly open for a chat.
   * @param sessionId - the chat.
   * @param device - the opened device, as the Host names it.
   */
  opened(sessionId: string, device: DeviceRequest): void {
    for (const entry of this.opening.values()) {
      if (entry.sessionId !== sessionId || entry.device.hostId !== device.hostId) continue
      const renamed = entry.device.platform === 'android' && device.platform === 'android' && entry.device.name === device.name
      if (entry.device.deviceId !== device.deviceId && !renamed) continue
      this.show(sessionId, entry.surfaceId, { hostId: device.hostId, deviceId: device.deviceId })
      return
    }
    const key = { hostId: device.hostId, deviceId: device.deviceId }
    const waiting = this.waiting.get(sessionId) ?? []
    if (waiting.some(entry => sameDevice(entry, key))) return
    const pill = this.holder(sessionId, key) ?? this.listPill(sessionId)
    if (pill === undefined) {
      this.waiting.set(sessionId, [...waiting, key])
      this.openPill(sessionId, undefined)
      return
    }
    this.show(sessionId, pill, key)
    // Replacing a pending request for a new pill would leave the device waiting for it without one.
    if (waiting.length === 0) this.openPill(sessionId, pill)
  }

  private listPill(sessionId: string): string | undefined {
    for (const [surfaceId, shown] of this.pills(sessionId)) {
      if (shown === null && !this.opening.has(`${sessionId}\u0000${surfaceId}`)) return surfaceId
    }
    return undefined
  }

  private pills(sessionId: string): Map<string, DeviceKey | null> {
    let pills = this.sessions.get(sessionId)
    if (pills === undefined) {
      pills = readPills(sessionId)
      this.sessions.set(sessionId, pills)
    }
    return pills
  }

  private write(sessionId: string, surfaceId: string, device: DeviceKey | null | undefined): void {
    const pills = this.pills(sessionId)
    if (device === undefined) pills.delete(surfaceId)
    else pills.set(surfaceId, device)
    writePill(sessionId, surfaceId, device)
    for (const listener of this.listeners) listener()
  }
}
