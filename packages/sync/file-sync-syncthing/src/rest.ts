/** Typed client for the Syncthing REST API on its loopback address, authenticated by the API key the provider sets. */

import { z } from 'zod'

const statusSchema = z.object({ myID: z.string().min(1) })

/** Folder summary fields of `/rest/db/status` and of the `FolderSummary` event's `summary`. */
export const folderSummarySchema = z.object({
  state: z.string(),
  globalBytes: z.number(),
  globalFiles: z.number(),
  needBytes: z.number(),
  needFiles: z.number(),
  pullErrors: z.number().optional(),
  /** This device's own change count in the folder, and the count received from each other device. */
  sequence: z.number().optional(),
  remoteSequence: z.record(z.string(), z.number()).nullable().optional(),
  error: z.string().optional(),
})

/** One folder summary as Syncthing reports it. */
export type FolderSummary = z.infer<typeof folderSummarySchema>

const eventSchema = z.object({
  id: z.number(),
  type: z.string(),
  time: z.string().optional(),
  data: z.unknown(),
})

/** One entry of `/rest/events`. */
export type SyncthingEvent = z.infer<typeof eventSchema>

const eventsSchema = z.array(eventSchema)

/** Events of one kind Syncthing keeps for a reader that comes later. */
const KEPT_EVENTS = 1_000

/** `data` of a `LocalIndexUpdated` event: the files whose entries in this device's index changed. */
export const localChangesSchema = z.object({ folder: z.string(), filenames: z.array(z.string()) })

/** One side of a `/rest/db/file` answer; a version counter is `<device>:<value>`. */
const fileEntrySchema = z.object({ deleted: z.boolean().optional(), version: z.array(z.string()).nullable().optional() })
const fileSchema = z.object({ local: fileEntrySchema.nullable().optional(), global: fileEntrySchema.nullable().optional() })

/** What Syncthing knows of one file: this device's entry and the newest one of the folder's devices. */
export type FileEntries = z.infer<typeof fileSchema>

const folderConfigSchema = z.object({
  id: z.string(),
  label: z.string(),
  path: z.string(),
  paused: z.boolean().default(false),
  fsWatcherEnabled: z.boolean().default(false),
})
const deviceConfigSchema = z.object({ deviceID: z.string(), name: z.string() })

const connectionsSchema = z.object({ connections: z.record(z.string(), z.object({ connected: z.boolean() })) })

/** A configured folder as `/rest/config/folders` lists it, reduced to the fields the provider reads. */
export type FolderConfig = z.infer<typeof folderConfigSchema>

/** A configured device as `/rest/config/devices` lists it, reduced to the fields the provider reads. */
export type DeviceConfig = z.infer<typeof deviceConfigSchema>

/** Failure of one REST request: the endpoint answered with a non-success status or the request failed. */
export class SyncthingRequestError extends Error {
  /**
   * @param message - what failed, naming the method and path.
   * @param status - the HTTP status, absent when no response arrived.
   */
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'SyncthingRequestError'
  }
}

/** REST client bound to one running Syncthing process. */
export class SyncthingRest {
  /** The ids and times of the `LocalIndexUpdated` events read so far, oldest first, so a later call skips older ones. */
  private indexEvents: { id: number; at: number }[] = []

  /**
   * @param base - `http://127.0.0.1:<port>` of the process's GUI listener.
   * @param apiKey - the key the process was started with.
   * @param timeoutMs - longest one request may take; a long poll adds its own wait to it.
   */
  constructor(private readonly base: string, private readonly apiKey: string, private readonly timeoutMs: number) {}

  /**
   * Send one request and parse its JSON answer.
   * @param method - HTTP method.
   * @param path - path and query under the base.
   * @param body - JSON body, when the request carries one.
   * @param waitMs - extra time a long poll may hold the request open.
   * @returns the parsed answer, or undefined for an empty one.
   */
  async request(method: string, path: string, body?: unknown, waitMs = 0): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(`${this.base}${path}`, {
        method,
        headers: { 'X-API-Key': this.apiKey, ...body === undefined ? {} : { 'content-type': 'application/json' } },
        ...body === undefined ? {} : { body: JSON.stringify(body) },
        signal: AbortSignal.timeout(this.timeoutMs + waitMs),
      })
    } catch (error) {
      throw new SyncthingRequestError(`syncthing: ${method} ${path} failed: ${String(error)}`)
    }
    const text = await response.text()
    if (!response.ok) throw new SyncthingRequestError(`syncthing: ${method} ${path} returned ${String(response.status)}: ${text}`, response.status)
    return text === '' ? undefined : JSON.parse(text) as unknown
  }

  /**
   * Whether the process answers its health endpoint.
   * @returns true once it does.
   */
  async healthy(): Promise<boolean> {
    try {
      await this.request('GET', '/rest/noauth/health')
      return true
    } catch (error) {
      if (error instanceof SyncthingRequestError) return false
      throw error
    }
  }

  /**
   * This process's device id.
   * @returns the id.
   */
  async deviceId(): Promise<string> {
    return statusSchema.parse(await this.request('GET', '/rest/system/status')).myID
  }

  /**
   * List configured folders.
   * @returns their ids, labels, directories, and whether each is paused and watched.
   */
  async folders(): Promise<FolderConfig[]> {
    return z.array(folderConfigSchema).parse(await this.request('GET', '/rest/config/folders'))
  }

  /**
   * List configured devices.
   * @returns their ids and names.
   */
  async devices(): Promise<DeviceConfig[]> {
    return z.array(deviceConfigSchema).parse(await this.request('GET', '/rest/config/devices'))
  }

  /**
   * Read which configured devices hold a connection to this process.
   * @returns the device ids `/rest/system/connections` reports as connected.
   */
  async connectedDevices(): Promise<Set<string>> {
    const { connections } = connectionsSchema.parse(await this.request('GET', '/rest/system/connections'))
    return new Set(Object.entries(connections).filter(([, connection]) => connection.connected).map(([device]) => device))
  }

  /**
   * Read one folder's summary.
   * @param folder - the folder id.
   * @returns its summary.
   */
  async folderStatus(folder: string): Promise<FolderSummary> {
    return folderSummarySchema.parse(await this.request('GET', `/rest/db/status?folder=${encodeURIComponent(folder)}`))
  }

  /**
   * Read what the folder's devices know of one file.
   * @param folder - the folder id.
   * @param path - `/`-separated path relative to the folder.
   * @returns this device's entry and the newest one, or undefined for a file no device of the folder knows.
   */
  async file(folder: string, path: string): Promise<FileEntries | undefined> {
    try {
      return fileSchema.parse(await this.request('GET', `/rest/db/file?folder=${encodeURIComponent(folder)}&file=${encodeURIComponent(path)}`))
    } catch (error) {
      // Syncthing answers 404 for a file no device of the folder holds.
      if (error instanceof SyncthingRequestError && error.status === 404) return undefined
      throw error
    }
  }

  /**
   * The files of a folder whose entries changed on this device since a time. Syncthing buffers its last 1,000 changes
   * from the first call on, so one call after the start makes later ones complete.
   * @param folder - the folder id.
   * @param since - the time, in milliseconds since the epoch.
   * @returns their `/`-separated paths, or undefined when Syncthing has dropped changes since that time.
   */
  async changedFiles(folder: string, since: number): Promise<Set<string> | undefined> {
    const later = this.indexEvents.findIndex(event => event.at >= since)
    const after = (later === -1 ? this.indexEvents.at(-1) : this.indexEvents[later - 1])?.id ?? 0
    const events = eventsSchema.parse(await this.request('GET', `/rest/events?since=${String(after)}&timeout=0&events=LocalIndexUpdated`))
    const last = this.indexEvents.at(-1)?.id ?? 0
    for (const { id, time } of events) if (id > last && time !== undefined) this.indexEvents.push({ id, at: Date.parse(time) })
    this.indexEvents = this.indexEvents.slice(-KEPT_EVENTS)
    const [first] = events
    // Ids count up by one, so a later first id means dropped events; they matter unless the first one kept is older.
    if (first !== undefined && first.id > after + 1 && !(first.time !== undefined && Date.parse(first.time) < since)) return undefined
    const changed = new Set<string>()
    for (const event of events) {
      if (event.time === undefined || Date.parse(event.time) < since) continue
      const data = localChangesSchema.safeParse(event.data)
      if (data.success && data.data.folder === folder) for (const name of data.data.filenames) changed.add(name.replaceAll('\\', '/'))
    }
    return changed
  }

  /**
   * Wait for events after a known id.
   * @param since - the last event id already handled.
   * @param types - event types to receive.
   * @param waitS - longest the request waits for an event, in seconds.
   * @returns the events, possibly none.
   */
  async events(since: number, types: readonly string[], waitS: number): Promise<SyncthingEvent[]> {
    const query = `since=${String(since)}&timeout=${String(waitS)}&events=${types.join(',')}`
    return eventsSchema.parse(await this.request('GET', `/rest/events?${query}`, undefined, waitS * 1_000))
  }
}
