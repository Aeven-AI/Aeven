/**
 * Keeps each account's automation definitions the same on all of its devices through the account's synced
 * `automations` document, while `ctx.sync` serves the account. Each definition is one map entry; a removed
 * automation leaves a tombstone, and the entry changed last wins. Opening the document publishes every local
 * definition it does not name yet or holds an earlier write of, and the removals made while it could not open.
 * The same document's `hosts` map holds the profile of every Host that opened it, keyed by the Host's runner id, so
 * each Host can tell where the account's definitions can run. A Host that stops serving the account stays listed.
 * Manual cloud requests and their execution snapshots share this document; only the addressed cloud Host admits a
 * request, independently of the requesting client. A cloud Host also enters every run it admits on its own, such as a
 * scheduled or event run, as a request addressed to itself with its snapshot, so the account's other devices list it,
 * stop it, and remove it like a requested run. Boards and handoffs are entries of their own maps, each written by the
 * Host that changed it last, so a handoff any Host stores reaches the Host that may run its receiving bot.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { keepLaterEntries, keepLaterWrites, opensDocuments, WaitingKeys, type SyncDocument } from '@aeven/sync'
import { boardSchema, handoffSchema, runSchema } from './domain.ts'
import type { AutomationBoard, AutomationDefinition, AutomationId, AutomationRun, AutomationRunId, AutomationRunnerId, Handoff, HostProfile } from './types.ts'

const DOCUMENT = 'automations'

/** One automation as the document holds it. */
export interface SyncedDefinition {
  /** The stored definition, or absent once the automation was removed. */
  definition?: AutomationDefinition
  /** When the definition or its removal was written, in milliseconds since the Unix epoch. */
  changedAt: number
}

/** Applies another device's definition or removal locally. */
export type DefinitionApply = (id: AutomationId, entry: SyncedDefinition) => void

/**
 * Publishes the account's definitions, boards, and handoffs on this device that the document lacks, and on a cloud Host
 * its retained runs. `lacks` tells whether the document names no write of one as late as the given time; `runs` holds
 * every run id the document names, removed ones included.
 */
export type DefinitionSeed = (
  owner: string,
  present: { lacks: (kind: 'definitions' | keyof RecordKinds, id: string, changedAt: number) => boolean; runs: ReadonlySet<string> },
) => Promise<void>

/** One board or handoff as the document holds it; `value` is absent once it was removed. */
export interface SyncedRecord<T> {
  value?: T
  /** When it was written, in milliseconds since the Unix epoch. */
  changedAt: number
}

/** The record maps beside the definitions, by name, and their element types. */
export interface RecordKinds {
  boards: AutomationBoard
  handoffs: Handoff
}

/** Applies another device's board or handoff, or its removal, locally. */
export type RecordApply = <K extends keyof RecordKinds>(kind: K, id: string, entry: SyncedRecord<RecordKinds[K]>) => void

/** This Host's runner id and its profile for one account, read once its definition domain is open. */
export type HostSelf = (owner: string) => Promise<{ id: AutomationRunnerId; profile: HostProfile }>

/**
 * A manual admission addressed to one cloud Host, with the approved failed run for a retry. `stop` is the
 * owner's request to stop the run; the addressed Host cancels it, or records it as cancelled before it starts.
 * `shared` marks a run the Host admitted on its own and entered for the account's other devices; the Host never
 * admits from it.
 */
export interface CloudRunRequest {
  readonly run: AutomationRun
  readonly original?: AutomationRun
  readonly stop?: true
  readonly shared?: true
}

/** Mirror between the definition table and each account's synced document. */
export class DefinitionSync {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  private readonly unobserve = new WeakMap<SyncDocument, () => void>()
  private readonly documents = new Map<string, SyncDocument>()
  /** The `hosts` map of each account whose document is open. */
  private readonly registered = new Map<string, YMap<HostProfile>>()
  /** Definitions, boards, and handoffs removed while the document could not open, each as its map's name, `/`, and its id. */
  private readonly waiting: WaitingKeys

  /**
   * @param ctx - the service context; `sync` is read optionally.
   * @param apply - stores another device's definition or removal.
   * @param warn - receives failures to open or seed the document.
   * @param seed - publishes local definitions the document does not hold yet.
   * @param self - reads this Host's runner id and profile.
   * @param hostsChanged - called when another device changes the account's registered Hosts.
   * @param receiveRun - admits or removes a cloud request on its addressed Host.
   * @param receiveResult - retains remote execution snapshots across client restarts.
   * @param applyRecord - stores another device's board or handoff, or its removal.
   */
  constructor(
    private readonly ctx: Context,
    private readonly apply: DefinitionApply,
    private readonly warn: (message: string) => void,
    private readonly seed: DefinitionSeed,
    private readonly self: HostSelf,
    private readonly hostsChanged: (owner: string) => void,
    private readonly receiveRun: (owner: string, id: AutomationRunId, request: CloudRunRequest | undefined) => void,
    private readonly receiveResult: (owner: string, run: AutomationRun) => void,
    private readonly applyRecord: RecordApply,
  ) {
    this.waiting = new WaitingKeys(ctx, DOCUMENT)
  }

  /**
   * The Hosts of an account that registered a profile, this one included once the document is open.
   * @param owner - the account.
   * @returns the registered profiles; empty while sync does not serve the account here.
   */
  hosts(owner: string): HostProfile[] {
    return [...this.registered.get(owner)?.values() ?? []]
  }

  /**
   * Open the account's document once this device syncs it and apply what other devices wrote.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  /* jscpd:ignore-start -- parallel to the other account-document attachers; this capability owns its map name and element type. */
  attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    if (sync === undefined || !opensDocuments(sync.status(owner))) return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, DOCUMENT).then(async (handle) => {
      const hosts = handle.doc.getMap<HostProfile>('hosts')
      const { id, profile } = await this.self(owner)
      if (this.open.get(owner) !== opening) return handle
      if (JSON.stringify(hosts.get(id)) !== JSON.stringify(profile)) hosts.set(id, profile)
      this.registered.set(owner, hosts)
      this.documents.set(owner, handle)
      const onHosts = (_event: YMapEvent<HostProfile>, transaction: Transaction): void => {
        if (!transaction.local) this.hostsChanged(owner)
      }
      hosts.observe(onHosts)
      const map = handle.doc.getMap<SyncedDefinition>('definitions')
      const timed = (kind: string): YMap<{ changedAt: number }> => handle.doc.getMap<{ changedAt: number }>(kind)
      for (const kind of ['definitions', 'boards', 'handoffs']) keepLaterEntries(timed(kind), entry => entry.changedAt)
      const removedIn = (key: string): [YMap<{ changedAt: number }>, string] => {
        const at = key.indexOf('/')
        return [timed(key.slice(0, at)), key.slice(at + 1)]
      }
      handle.doc.transact(() => this.waiting.publish(owner, (key) => {
        const [entries, id] = removedIn(key)
        return entries.get(id)?.changedAt
      }, (key, changedAt) => {
        const [entries, id] = removedIn(key)
        entries.set(id, { changedAt })
      }))
      this.take(map, map.keys())
      const records = (['boards', 'handoffs'] as const).map((kind) => {
        const records = handle.doc.getMap<SyncedRecord<RecordKinds[typeof kind]>>(kind)
        const takeRecords = (keys: Iterable<string>): void => {
          for (const key of keys) {
            const entry = records.get(key)
            if (entry === undefined) continue
            const parsed = entry.value === undefined ? undefined : (kind === 'boards' ? boardSchema : handoffSchema).safeParse(entry.value)
            if (parsed?.success === false || (parsed !== undefined && (parsed.data.id !== key || parsed.data.owner !== owner))) { this.warn(`automations: invalid synced ${kind} entry`); continue }
            const value = parsed?.data
            this.applyRecord(kind, key, value === undefined ? { changedAt: entry.changedAt } : { value, changedAt: entry.changedAt })
          }
        }
        takeRecords(records.keys())
        const onRecords = (event: YMapEvent<SyncedRecord<RecordKinds[typeof kind]>>, transaction: Transaction): void => {
          if (transaction.local) return
          keepLaterWrites(event, entry => entry.changedAt)
          takeRecords(event.keysChanged)
        }
        records.observe(onRecords)
        return { records, onRecords }
      })
      // Definitions, boards, and handoffs written before this device synced, or while the account's documents started over.
      void this.seed(owner, {
        lacks: (kind, id, changedAt) => (timed(kind).get(id)?.changedAt ?? -Infinity) < changedAt,
        runs: new Set(handle.doc.getMap('run-requests').keys()),
      }).catch((error: unknown) => {
        this.warn(`automations: publishing this device's definitions failed: ${String(error)}`)
      })
      const onDefinitions = (event: YMapEvent<SyncedDefinition>, transaction: Transaction): void => {
        if (transaction.local) return
        keepLaterWrites(event, entry => entry.changedAt)
        this.take(map, event.keysChanged)
      }
      map.observe(onDefinitions)
      const requests = handle.doc.getMap<CloudRunRequest | null>('run-requests')
      const takeRequests = (keys: Iterable<string>): void => {
        for (const key of keys) {
          const value = requests.get(key)
          if (value == null) { this.receiveRun(owner, key as AutomationRunId, undefined); continue }
          const parsed = runSchema.safeParse(value.run)
          const parsedOriginal = value.original === undefined ? undefined : runSchema.safeParse(value.original)
          if (!parsed.success || parsedOriginal?.success === false) { this.warn('automations: invalid cloud request'); continue }
          const run = parsed.data
          const original = parsedOriginal?.data
          if (run.id !== key || run.definition.owner !== owner || (original !== undefined && original.definition.owner !== owner)) { this.warn('automations: cloud request belongs to another account or run'); continue }
          const stop = value.stop === true ? { stop: true as const } : {}
          const shared = value.shared === true ? { shared: true as const } : {}
          this.receiveRun(owner, run.id, { run, ...original === undefined ? {} : { original }, ...stop, ...shared })
        }
      }
      takeRequests(requests.keys())
      const onRequests = (event: YMapEvent<CloudRunRequest | null>, transaction: Transaction): void => {
        if (!transaction.local) takeRequests(event.keysChanged)
      }
      requests.observe(onRequests)
      const results = handle.doc.getMap<AutomationRun>('run-results')
      const takeResults = (keys: Iterable<string>): void => {
        for (const key of keys) {
          const value = results.get(key)
          if (value === undefined) continue
          // Another device wrote it, so one result this build cannot read, or one naming another account, is left out
          // and the rest of the account's results still arrive.
          const parsed = runSchema.safeParse(value)
          if (!parsed.success) { this.warn('automations: invalid cloud result'); continue }
          const run = parsed.data
          if (run.id !== key || run.definition.owner !== owner) { this.warn('automations: cloud result belongs to another account or run'); continue }
          this.receiveResult(owner, run)
        }
      }
      takeResults(results.keys())
      const onResults = (event: YMapEvent<AutomationRun>, transaction: Transaction): void => {
        if (!transaction.local) takeResults(event.keysChanged)
      }
      results.observe(onResults)
      this.unobserve.set(handle, () => {
        hosts.unobserve(onHosts); map.unobserve(onDefinitions); requests.unobserve(onRequests); results.unobserve(onResults)
        for (const { records: observed, onRecords } of records) observed.unobserve(onRecords)
      })
      return handle
    }).catch((error: unknown) => {
      this.open.delete(owner)
      this.warn(`automations: opening the synced document failed: ${String(error)}`)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }
  /* jscpd:ignore-end */

  private take(map: YMap<SyncedDefinition>, keys: Iterable<string>): void {
    for (const key of keys) {
      const entry = map.get(key)
      if (entry === undefined) continue
      this.apply(key as AutomationId, entry)
    }
  }

  /**
   * Write this Host's profile for an account again, such as once account sync names this device.
   * @param owner - the account; nothing happens while its document is not open here.
   */
  async reregister(owner: string): Promise<void> {
    const hosts = this.registered.get(owner)
    if (hosts === undefined) return
    const { id, profile } = await this.self(owner)
    if (JSON.stringify(hosts.get(id)) !== JSON.stringify(profile)) hosts.set(id, profile)
  }

  /**
   * Publish one definition after a local change.
   * @param owner - the account the automation belongs to.
   * @param definition - the stored definition.
   */
  async publish(owner: string, definition: AutomationDefinition): Promise<void> {
    const handle = await this.attach(owner)
    handle?.doc.getMap<SyncedDefinition>('definitions').set(definition.id, { definition, changedAt: Date.parse(definition.updatedAt) })
  }

  /**
   * Publish the removal of one automation.
   * @param owner - the account the automation belonged to.
   * @param id - the removed automation.
   * @param changedAt - when the removal was stored, in milliseconds since the Unix epoch.
   */
  async forget(owner: string, id: AutomationId, changedAt: number): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) this.waiting.add(owner, `definitions/${id}`, changedAt)
    else handle.doc.getMap<SyncedDefinition>('definitions').set(id, { changedAt })
  }

  /**
   * Publish one board or handoff after a local change, or its removal.
   * @param owner - the account it belongs to.
   * @param kind - `boards` or `handoffs`.
   * @param id - its id.
   * @param value - the stored value, or undefined for a removal.
   * @param changedAt - when it was stored, in milliseconds since the Unix epoch.
   */
  async publishRecord<K extends keyof RecordKinds>(
    owner: string, kind: K, id: string, value: RecordKinds[K] | undefined, changedAt: number,
  ): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined && value === undefined) this.waiting.add(owner, `${kind}/${id}`, changedAt)
    handle?.doc.getMap<SyncedRecord<RecordKinds[K]>>(kind).set(id, value === undefined ? { changedAt } : { value, changedAt })
  }

  /**
   * Select one registered cloud Host deterministically.
   * @param owner - account whose Hosts are registered.
   * @returns its cloud runner, or undefined while none is registered.
   */
  cloudRunner(owner: string): AutomationRunnerId | undefined {
    return [...this.registered.get(owner)?.entries() ?? []].filter(([, profile]) => profile.kind === 'cloud')
      .map(([id]) => id as AutomationRunnerId).sort()[0]
  }

  /**
   * Queue a manual run for its addressed Host and flush the account outbox before acknowledging it.
   * @param owner - requesting account.
   * @param request - approved task and optional failed original.
   * @returns when the relay has acknowledged the request.
   */
  async requestRun(owner: string, request: CloudRunRequest): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) throw new Error('Account sync must be connected to run this bot in the cloud.')
    handle.doc.getMap<CloudRunRequest | null>('run-requests').set(request.run.id, request)
    const sync = this.ctx.get('sync')
    if (sync === undefined) throw new Error('Account sync is unavailable.')
    await sync.synchronize(owner)
  }

  /**
   * Ask the addressed cloud Host to stop a requested run and flush the account outbox before acknowledging it.
   * @param run - a queued or running cloud run of this account.
   * @returns when the relay has acknowledged the stop.
   */
  async stopRun(run: AutomationRun): Promise<void> {
    const owner = run.definition.owner
    const handle = owner === undefined ? undefined : await this.attach(owner)
    const requests = handle?.doc.getMap<CloudRunRequest | null>('run-requests')
    const request = requests?.get(run.id)
    if (owner === undefined || requests === undefined || request == null) throw new Error('Account sync must be connected to stop this run.')
    requests.set(run.id, { ...request, stop: true })
    const sync = this.ctx.get('sync')
    if (sync === undefined) throw new Error('Account sync is unavailable.')
    await sync.synchronize(owner)
  }

  /**
   * Read cloud requests with their latest execution snapshots.
   * @returns queued and admitted runs visible to the accounts served here.
   */
  runs(): AutomationRun[] {
    const runs: AutomationRun[] = []
    for (const [owner, handle] of this.documents) {
      const results = handle.doc.getMap<AutomationRun>('run-results')
      for (const [id, request] of handle.doc.getMap<CloudRunRequest | null>('run-requests')) {
        if (request === null) continue
        // The documents of every account served here are read together, so one entry this build cannot read, or one
        // naming another account, is left out instead of failing the list for every account; intake warned of it.
        const parsed = runSchema.safeParse(results.get(id) ?? request.run)
        if (!parsed.success || parsed.data.id !== id || parsed.data.definition.owner !== owner) continue
        runs.push(parsed.data)
      }
    }
    return runs
  }

  /**
   * Publish an addressed run's durable execution state; ordinary local runs stay local.
   * @param run - execution snapshot committed by its Host.
   */
  publishRun(run: AutomationRun): void {
    const owner = run.definition.owner
    const handle = owner === undefined ? undefined : this.documents.get(owner)
    if (handle !== undefined && handle.doc.getMap<CloudRunRequest | null>('run-requests').get(run.id) != null) handle.doc.getMap<AutomationRun>('run-results').set(run.id, run)
  }

  /**
   * Publish a cloud Host's own run with its latest snapshot: a run no device requested is entered as a request
   * addressed to its Host, so every device of the account lists it. A run whose shared entry was removed stays out.
   * @param run - execution snapshot committed by this cloud Host.
   */
  shareRun(run: AutomationRun): void {
    const owner = run.definition.owner
    const handle = owner === undefined ? undefined : this.documents.get(owner)
    if (handle === undefined) return
    const requests = handle.doc.getMap<CloudRunRequest | null>('run-requests')
    const request = requests.get(run.id)
    if (request === null) return
    handle.doc.transact(() => {
      if (request === undefined) requests.set(run.id, { run, shared: true })
      handle.doc.getMap<AutomationRun>('run-results').set(run.id, run)
    })
  }

  /**
   * Remove a finished cloud run's request and result from shared history.
   * @param run - the owned finished run.
   */
  forgetRun(run: AutomationRun): void {
    const owner = run.definition.owner
    const handle = owner === undefined ? undefined : this.documents.get(owner)
    if (handle === undefined || !handle.doc.getMap<CloudRunRequest | null>('run-requests').has(run.id)) return
    handle.doc.transact(() => {
      handle.doc.getMap<CloudRunRequest | null>('run-requests').set(run.id, null)
      handle.doc.getMap<AutomationRun>('run-results').delete(run.id)
    })
  }

  /* jscpd:ignore-start -- identical in every account-document mirror; each owns its own open map and document. */
  /**
   * Close the account's document because its documents started over under a new key; the next attach opens it anew.
   * @param owner - the account.
   * @returns when the document is closed.
   */
  async reset(owner: string): Promise<void> {
    const opening = this.open.get(owner)
    this.open.delete(owner)
    this.registered.delete(owner)
    this.documents.delete(owner)
    const handle = await opening
    if (handle !== undefined) {
      this.unobserve.get(handle)?.()
      this.unobserve.delete(handle)
      handle.close()
    }
  }

  /** Close every open document. */
  async dispose(): Promise<void> {
    for (const [owner] of this.open) await this.reset(owner)
    this.open.clear()
    this.registered.clear()
    this.documents.clear()
  }
  /* jscpd:ignore-end */
}
