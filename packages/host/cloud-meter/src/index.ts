/**
 * Meters an account's Aeven Cloud work on a hosted Host and reports it to the Aeven API, which prices it from its
 * `cloud` configuration and charges it to the account's credit, plan allowance first.
 *
 * Three kinds of work are metered, each under the session owner whose Aeven credential pays for it:
 *
 * - **sandbox**: CPU seconds of the account's confined commands, from `sandbox-jail/usage`.
 * - **storage**: the bytes of the account's folder under `accountsRoot`, measured once a day. Directories the Host
 *   cannot read, such as the private temporary folders a confined command creates, are left out of the figure.
 * - **turn**: each turn on a provider outside `billedProviders`, whose inference the Aeven API never sees.
 *
 * Reports are queued per owner and sent every `flushIntervalMs`; each keeps the id it was queued with, so a report
 * resent after a failed request is charged once. With `queueFile`, unsent reports survive a Host restart. An owner the
 * API reports as unfunded, or as signed out, starts no confined command (`sandbox-jail/admit`) and no turn on an
 * unbilled provider until a later quote says otherwise.
 *
 * The same quote carries the owner's folder limit, the storage its plan includes or the larger limit of a grace period
 * after a downgrade, which this plugin answers to `sandbox-jail/disk-limit` so the jail's quota step applies it.
 *
 * Each request presents the owner's credentials in `credentialRefs` order and moves to the next one when the API answers
 * 401, so a stored refresh token keeps reports flowing after the browser's two-hour access token has expired. Reports
 * of a signed-out owner wait, across Host restarts too, until the owner's credentials or usage change or the API accepts
 * a quote of the owner; reports refused for another reason go out again after `refusedRetryMs`.
 *
 * @module @aeven/cloud-meter
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { writeFileAtomic } from '@aeven/atomic-write'
import { mapConcurrent } from '@aeven/concurrency'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@aeven/credentials'
import { PROVIDER as AEVEN_PROVIDER } from '@aeven/llm-aeven'
import type {} from '@aeven/agent'
import type { DiskLimit } from '@aeven/sandbox-jail'

export const name = 'cloud-meter'
export const inject = ['credentials']

/** Where reports go, how often, and which turns are already billed through inference. */
export interface Config {
  /** Aeven API origin, e.g. `https://aeven.io`. */
  apiUrl: string
  /**
   * Credentials holding each owner's Aeven session, presented in order until the API accepts one; defaults to
   * `['AEVEN_TOKEN']`. A deployment that stores each account's refresh token names it here as well, so reports and quotes
   * keep working while no browser of the account renews its access token.
   */
  credentialRefs?: string[]
  /** Milliseconds between sends of the queued reports. */
  flushIntervalMs?: number
  /** Milliseconds a quote of an owner's funding stays fresh. */
  quoteTtlMs?: number
  /** Directory whose direct children are account folders named by owner; omitted, storage is not metered. */
  accountsRoot?: string
  /** Milliseconds between storage measurements of every account folder. */
  storageIntervalMs?: number
  /**
   * Providers whose turns the Aeven API already bills as inference; a turn on any other provider is metered. Defaults to
   * the provider `@aeven/llm-aeven` registers, read from its own constant so a rename there cannot bill Aeven turns.
   */
  billedProviders?: string[]
  /** Most reports kept per owner while the API is unreachable; older reports are dropped first. */
  maxQueuedPerOwner?: number
  /**
   * File that keeps the unsent reports across Host restarts, written whenever they change and read at start. Omitted,
   * they live in memory, and a restart loses those the API has not taken.
   */
  queueFile?: string
  /**
   * Milliseconds before reports go out again under credentials the API refused without calling the account signed out;
   * changed credentials send at once.
   */
  refusedRetryMs?: number
  /** Most owners whose reports are sent, or whose folders are measured, at once. */
  accountConcurrency?: number
}

/** Schemastery validation for {@link Config}. */
export const Config: z<Config> = z.object({
  apiUrl: z.string().required(),
  credentialRefs: z.array(z.string()).min(1).default(['AEVEN_TOKEN']),
  flushIntervalMs: z.natural().min(1000).default(60_000),
  quoteTtlMs: z.natural().min(1000).default(60_000),
  accountsRoot: z.string(),
  storageIntervalMs: z.natural().min(60_000).default(86_400_000),
  billedProviders: z.array(z.string()).default([AEVEN_PROVIDER]),
  maxQueuedPerOwner: z.natural().min(1).default(10_000),
  queueFile: z.string(),
  refusedRetryMs: z.natural().min(1000).default(3_600_000),
  accountConcurrency: z.natural().min(1).default(8),
})

/** One metered report, as the Aeven API's `POST /api/cloud/meter/charges` accepts it. */
type Charge =
  | { id: string; kind: 'sandbox' | 'turn'; quantity: number }
  | { id: string; kind: 'storage'; day: string; quantity: number }

/** An owner folder name, as `working-directory` creates them. */
const OWNER_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/u

/** Most reports the API accepts in one request. */
const BATCH_LIMIT = 100

/** Milliseconds one API request may take. */
const REQUEST_TIMEOUT_MS = 10_000

/** Milliseconds after start before the first storage measurement, so it does not compete with Host startup. */
const FIRST_STORAGE_DELAY_MS = 60_000

/** Version of the `queueFile` document; a file stating another is set aside unread. */
const QUEUE_VERSION = 1

/** The `reason` field of an API refusal that says the account has no signed-in session left. */
const SIGNED_OUT = 'signed_out'

/** What a signed-out owner's bot or scheduled run reads, as the confined command's or the turn's failure. */
const SIGNED_OUT_MESSAGE = 'This account is signed out of Æven, so Æven Cloud cannot run this. Sign in again to continue.'

/** What an unfunded owner reads, as the confined command's or the turn's failure. */
const UNFUNDED_MESSAGE = 'This account\'s Æven credit is used up, so Æven Cloud cannot run this. Add credit or upgrade the plan in Settings, Account, to continue.'

const run = promisify(execFile)

/**
 * Measure one folder with `du -sk`.
 *
 * `du` exits 1 when it cannot read a directory below the folder, yet still prints the total of everything it could
 * read. That total is taken: a confined command creates private directories (mode 0700, such as `mkdtemp` folders and
 * office-suite caches) that the Host user cannot enter, and refusing the whole measurement for them bills no storage at all.
 * @param folder - the folder to measure.
 * @returns the KiB `du` reports.
 * @throws when `du` cannot run or prints no total.
 */
async function folderKiB(folder: string): Promise<number> {
  let stdout: string
  try {
    ({ stdout } = await run('du', ['-sk', folder], { timeout: 300_000 }))
  } catch (error) {
    const partial = (error as { code?: unknown; stdout?: unknown }).code === 1 ? (error as { stdout?: unknown }).stdout : undefined
    if (typeof partial !== 'string' || partial.length === 0) throw error
    stdout = partial
  }
  const kib = Number(stdout.split('\t')[0])
  if (!Number.isFinite(kib)) throw new Error(`du printed no total for ${folder}`)
  return kib
}

/**
 * The folder limit in a `/api/cloud/meter` answer's `storage` field.
 * @param storage - the field, from the API's JSON.
 * @returns the KiB and files to apply, or undefined when the field is absent or malformed.
 */
function diskLimitOf(storage: unknown): DiskLimit | undefined {
  if (storage === null || typeof storage !== 'object') return undefined
  const { bytes, files } = storage as { bytes?: unknown; files?: unknown }
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1024) return undefined
  if (typeof files !== 'number' || !Number.isSafeInteger(files) || files < 1) return undefined
  return { kib: Math.floor(bytes / 1024), files }
}

/**
 * Check one report read from `queueFile`.
 * @param value - an entry of the file's JSON.
 * @returns whether it is a report this plugin can send.
 */
function isCharge(value: unknown): value is Charge {
  if (value === null || typeof value !== 'object') return false
  const { id, kind, quantity, day } = value as Record<string, unknown>
  if (typeof id !== 'string' || typeof quantity !== 'number' || !(quantity > 0)) return false
  return kind === 'sandbox' || kind === 'turn' || (kind === 'storage' && typeof day === 'string')
}

/**
 * Identify what a signed-out answer was given to: the credentials presented and the usage reported under them.
 *
 * A storage report counts by its size alone. The folder of an account nobody uses is measured again every day at the
 * same size, and only its day differs.
 * @param bearers - the owner's credential values, in the order presented.
 * @param list - the owner's waiting reports.
 * @returns a SHA-256 digest, so `queueFile` holds no credential.
 */
function attemptOf(bearers: readonly string[], list: readonly Charge[]): string {
  const usage = list.map(charge => charge.kind === 'storage' ? `storage of ${charge.quantity} bytes` : charge.id).sort()
  return createHash('sha256').update(JSON.stringify([bearers, usage])).digest('hex')
}

/** What `queueFile` holds: the unsent reports per owner, and the {@link attemptOf} each signed-out owner was refused. */
interface Queue { readonly owners: Map<string, Charge[]>; readonly signedOut: Map<string, string> }

/**
 * Read what a previous Host left in `queueFile`.
 * @param filename - the file.
 * @returns the file's content, empty when there is no file.
 * @throws when the file cannot be read or is not a document of {@link QUEUE_VERSION}.
 */
async function readQueue(filename: string): Promise<Queue> {
  let text: string
  try {
    text = await readFile(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { owners: new Map(), signedOut: new Map() }
    throw error
  }
  const document = JSON.parse(text) as { version?: unknown; owners?: unknown; signedOut?: unknown } | null
  if (document?.version !== QUEUE_VERSION || document.owners === null || typeof document.owners !== 'object') {
    throw new Error(`not a version ${QUEUE_VERSION} report queue`)
  }
  const entries = Object.entries(document.owners as Record<string, unknown>)
  const signedOut = Object.entries((document.signedOut ?? {}) as Record<string, unknown>)
  return {
    owners: new Map(entries.map(([owner, list]) => [owner, (Array.isArray(list) ? list : []).filter(isCharge)])),
    signedOut: new Map(signedOut.filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  }
}

/**
 * The `reason` of an API refusal.
 * @param response - a response that is not ok; its body is consumed.
 * @returns the reason, or undefined when the body states none.
 */
async function reasonOf(response: Response): Promise<string | undefined> {
  const body = await response.json().catch(() => undefined) as { reason?: unknown } | null | undefined
  return typeof body?.reason === 'string' ? body.reason : undefined
}

/**
 * The text of a caught failure.
 * @param error - what was thrown.
 * @returns its message, or its string form when it is not an `Error`.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Meter cloud work and gate new work on the owner's funding.
 * @param ctx - the plugin context.
 * @param config - validated {@link Config}.
 * @returns settles once the reports a previous Host left in `queueFile` are queued again.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const logger = ctx.logger('cloud-meter')
  const apiUrl = config.apiUrl.replace(/\/+$/u, '')
  const refs = (config.credentialRefs as string[]).map(ref => credentialRef(ref))
  const billed = new Set(config.billedProviders)
  const maxQueued = config.maxQueuedPerOwner as number
  const accounts = config.accountConcurrency as number
  /** Sandbox seconds per owner since the last send, not yet given an id. */
  const sandboxSeconds = new Map<string, number>()
  /** Reports per owner awaiting a successful send, each with its final id. */
  const queued = new Map<string, Charge[]>()
  /** The latest answer per owner: why new work is refused, if it is, and the folder limit when the API stated one. */
  const quotes = new Map<string, { refusal?: string; at: number; disk?: DiskLimit }>()
  const quoting = new Map<string, Promise<string | undefined>>()
  /** Owners whose every credential the API refused, without calling them signed out: those credentials, and when. */
  const refused = new Map<string, { bearers: string; at: number }>()
  /** Owners the API called signed out: the {@link attemptOf} it answered, which is not sent again. */
  const signedOut = new Map<string, string>()
  let flushing: Promise<void> | undefined

  const queueFile = config.queueFile
  /** The text `queueFile` holds, so an unchanged queue writes nothing. */
  let saved = ''
  let saving = Promise.resolve()
  let stopped = false
  /** Write the waiting reports to `queueFile`, after any write in progress. */
  const save = (): Promise<void> => {
    if (queueFile === undefined || stopped) return Promise.resolve()
    saving = saving.then(async () => {
      const waiting = [...queued].filter(([, list]) => list.length > 0)
      const held = waiting.flatMap(([owner]) => {
        const attempt = signedOut.get(owner)
        return attempt === undefined ? [] : [[owner, attempt] as const]
      })
      const text = JSON.stringify({
        version: QUEUE_VERSION, owners: Object.fromEntries(waiting), ...held.length === 0 ? {} : { signedOut: Object.fromEntries(held) },
      })
      if (text === saved) return
      try {
        await writeFileAtomic(queueFile, text, { mode: 0o600, dirMode: 0o700 })
        saved = text
      } catch (error) {
        logger.error(`cannot keep the unsent cloud usage reports in ${queueFile}: ${messageOf(error)}`)
      }
    })
    return saving
  }

  const enqueue = (owner: string, charge: Charge) => {
    const list = queued.get(owner) ?? []
    list.push(charge)
    if (list.length > maxQueued) {
      list.splice(0, list.length - maxQueued)
      logger.warn(`dropped the oldest cloud usage reports of ${owner}: more than ${maxQueued} are waiting`)
    }
    queued.set(owner, list)
  }

  // Read once while the plugin is active: the final send runs from the disposer, when `ctx.credentials` throws.
  const credentials = ctx.credentials
  /** The owner's distinct credential values, in `credentialRefs` order. */
  const tokens = async (owner: string): Promise<string[]> => {
    const values: string[] = []
    for (const ref of refs) {
      let value: string | undefined
      try {
        value = (await credentials.resolve(ref, owner))?.value
      } catch {
        // A locked or already stopped credential store: the owner's reports wait for a send that can read a token.
        return values
      }
      if (value !== undefined && !values.includes(value)) values.push(value)
    }
    return values
  }

  /**
   * Make one API request with each of the owner's credentials in turn until the API stops answering 401.
   * @param bearers - the owner's credential values, from {@link tokens}; at least one.
   * @param path - the API path to request.
   * @param init - the method, body, and headers, without the authorization header.
   * @returns the first response that is not 401; otherwise a 401, one that says the account is signed out if any does.
   */
  const callApi = async (bearers: string[], path: string, init: Pick<RequestInit, 'method' | 'body'> & { headers?: Record<string, string> }): Promise<Response> => {
    let refusal: Response | undefined
    let ended = false
    for (const bearer of bearers) {
      const response = await fetch(`${apiUrl}${path}`, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${bearer}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (response.status !== 401) return response
      ended ||= await reasonOf(response) === SIGNED_OUT
      refusal = response
    }
    // `tokens` returned at least one value, so the loop ran. Each refusal's body was read above, so restate the reason.
    return Response.json(ended ? { reason: SIGNED_OUT } : {}, { status: (refusal as Response).status })
  }

  /** Remember an answer of the API, keeping the folder limit of the last one that stated it. */
  const answer = (owner: string, refusal: string | undefined, disk = quotes.get(owner)?.disk) => {
    quotes.set(owner, { at: Date.now(), ...refusal === undefined ? {} : { refusal }, ...disk === undefined ? {} : { disk } })
  }

  /** Ask the API why an owner may not start cloud work; undefined admits it, as an unreachable API does. */
  const quote = (owner: string): Promise<string | undefined> => {
    const cached = quotes.get(owner)
    if (cached !== undefined && Date.now() - cached.at < (config.quoteTtlMs as number)) return Promise.resolve(cached.refusal)
    const pending = quoting.get(owner)
    if (pending !== undefined) return pending
    const request = (async () => {
      try {
        const bearers = await tokens(owner)
        if (bearers.length === 0) return undefined
        const response = await callApi(bearers, '/api/cloud/meter', {})
        if (!response.ok) {
          if (await reasonOf(response) !== SIGNED_OUT) return cached?.refusal
          answer(owner, SIGNED_OUT_MESSAGE)
          return SIGNED_OUT_MESSAGE
        }
        // Signed in again, perhaps on another device: the waiting reports go out under the same credentials.
        signedOut.delete(owner)
        const body = await response.json() as { funded?: unknown; storage?: unknown }
        const refusal = body.funded === false ? UNFUNDED_MESSAGE : undefined
        answer(owner, refusal, diskLimitOf(body.storage))
        return refusal
      } catch (error) {
        logger.warn(`cannot quote cloud funding for ${owner}: ${messageOf(error)}`)
        return cached?.refusal
      } finally {
        quoting.delete(owner)
      }
    })()
    quoting.set(owner, request)
    return request
  }

  /**
   * Remove a batch from an owner's queue by identity: while it was sent, `enqueue` may have dropped the queue's oldest
   * reports, so the batch no longer starts the queue.
   * @param list - the owner's queue.
   * @param batch - the reports the API took or refused.
   */
  const settle = (list: Charge[], batch: readonly Charge[]) => {
    const done = new Set(batch)
    const left = list.filter(charge => !done.has(charge))
    list.splice(0, list.length, ...left)
  }

  /** Send one owner's queued reports, keeping those the API does not take. */
  const send = async (owner: string, list: Charge[]) => {
    const bearers = await tokens(owner)
    if (bearers.length === 0) return
    const presented = bearers.join('\n')
    const refusal = refused.get(owner)
    if (signedOut.get(owner) === attemptOf(bearers, list)) return
    if (refusal?.bearers === presented && Date.now() - refusal.at < (config.refusedRetryMs as number)) return
    while (list.length > 0) {
      const batch = list.slice(0, BATCH_LIMIT)
      // Before the request, so usage queued while it runs is reported at the next send.
      const attempt = attemptOf(bearers, list)
      let response: Response
      try {
        response = await callApi(bearers, '/api/cloud/meter/charges', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ charges: batch }),
        })
      } catch (error) {
        logger.warn(`cannot report cloud usage of ${owner}: ${messageOf(error)}`)
        return
      }
      if (response.status === 400) {
        // The API refused the batch itself, so resending it cannot succeed.
        logger.error(`the Aeven API refused cloud usage reports of ${owner}: ${await response.text()}`)
        settle(list, batch)
        continue
      }
      if (response.status === 401 && await reasonOf(response) === SIGNED_OUT) {
        if (!signedOut.has(owner)) logger.info(`cloud usage reports of ${owner} wait: the account is signed out`)
        signedOut.set(owner, attempt)
        refused.delete(owner)
        return
      }
      if (response.status === 401 || response.status === 403) {
        // The same credentials are refused again every time, so the reports wait for others: `refused` is keyed on them.
        if (refusal?.bearers !== presented) logger.warn(`cloud usage reports of ${owner} wait for other credentials: the Aeven API answered ${response.status}`)
        refused.set(owner, { bearers: presented, at: Date.now() })
        return
      }
      if (!response.ok) {
        logger.warn(`cloud usage reports of ${owner} wait: the Aeven API answered ${response.status}`)
        return
      }
      refused.delete(owner)
      signedOut.delete(owner)
      const body = await response.json() as { funded?: unknown; charges?: unknown }
      answer(owner, body.funded === false ? UNFUNDED_MESSAGE : undefined)
      // One result per report, in order. A `failed` one was not charged, so it stays queued under its id.
      const results = Array.isArray(body.charges) ? body.charges as ({ outcome?: unknown } | null)[] : []
      const failed = new Set(batch.filter((_, index) => results[index]?.outcome === 'failed'))
      settle(list, batch.filter(charge => !failed.has(charge)))
      if (failed.size > 0) {
        logger.warn(`${failed.size} cloud usage reports of ${owner} wait: the Aeven API could not charge them`)
        return
      }
    }
    // Reports queued while this send ran were pushed onto `list` and sent by the loop above.
    queued.delete(owner)
  }

  /** Queue the CPU seconds used so far; the jail answers the event synchronously with those it has not reported. */
  const collect = () => {
    ctx.emit('sandbox-jail/report-usage')
    for (const [owner, seconds] of sandboxSeconds) enqueue(owner, { id: `sandbox:${randomUUID()}`, kind: 'sandbox', quantity: seconds })
    sandboxSeconds.clear()
  }

  const flush = (): Promise<void> => {
    flushing ??= (async () => {
      collect()
      // Before sending, so a Host stopped meanwhile resends them; the API charges each id once.
      await save()
      await mapConcurrent([...queued], accounts, async ([owner, list]) => {
        try {
          await send(owner, list)
        } catch (error) {
          // A send that throws must not reject the flush: the disposer's flush has no caller to receive it.
          logger.warn(`cannot report cloud usage of ${owner}: ${messageOf(error)}`)
        }
      })
      await save()
    })().finally(() => { flushing = undefined })
    return flushing
  }

  /** Measure every account folder once and queue its day's storage report. */
  const measureStorage = async (root: string) => {
    const day = new Date().toISOString().slice(0, 10)
    let owners: string[]
    try {
      owners = (await readdir(root)).filter(entry => OWNER_SEGMENT.test(entry))
    } catch (error) {
      logger.warn(`cannot list account folders in ${root}: ${messageOf(error)}`)
      return
    }
    await mapConcurrent(owners, accounts, async (owner) => {
      try {
        // POSIX `-k`: the disk space the folder takes, in KiB.
        const bytes = await folderKiB(join(root, owner)) * 1024
        const waiting = queued.get(owner) ?? []
        // One report per day: the API bills the first it receives, so a later measurement adds nothing.
        if (!(bytes > 0) || waiting.some(charge => charge.id === `storage:${day}`)) return
        // The API reads only an account's latest measurement, so a signed-out account keeps one, not one per day.
        settle(waiting, waiting.filter(charge => charge.kind === 'storage'))
        enqueue(owner, { id: `storage:${day}`, kind: 'storage', day, quantity: bytes })
      } catch (error) {
        logger.warn(`cannot measure the folder of ${owner}: ${messageOf(error)}`)
      }
    })
  }

  ctx.on('sandbox-jail/usage', ({ account, cpuSeconds }) => {
    sandboxSeconds.set(account, (sandboxSeconds.get(account) ?? 0) + cpuSeconds)
  })

  ctx.on('sandbox-jail/admit', (account) => {
    // Confinement is synchronous, so this answers from the last quote and refreshes a stale one for the next command.
    void quote(account)
    return quotes.get(account)?.refusal
  })

  ctx.on('credentials/session-updated', (_ref, account) => {
    // A sign-in or a renewed session: ask again rather than answer from what the previous credentials were told.
    refused.delete(account)
    signedOut.delete(account)
    if (quotes.get(account)?.refusal === SIGNED_OUT_MESSAGE) quotes.delete(account)
  })

  ctx.on('sandbox-jail/disk-limit', (account) => {
    // Answered from the last quote, like `sandbox-jail/admit`; until one arrives the jail keeps the folder's limit.
    void quote(account)
    return quotes.get(account)?.disk
  })

  ctx.on('agent/request', async ({ agent, turn, step }, next) => {
    const config = await next()
    // The member who started the turn pays for it, in a shared project's chat as in one's own.
    const owner = agent.session.actor()
    // Once per turn, on its first request, and only for an owned session on a provider the API does not bill.
    if (step !== 1 || owner === undefined || billed.has(config.provider)) return config
    const refusal = await quote(owner)
    if (refusal !== undefined) throw new Error(refusal)
    enqueue(owner, { id: `turn:${agent.session.id}:${turn}`, kind: 'turn', quantity: 1 })
    return config
  })

  if (queueFile !== undefined) {
    try {
      const kept = await readQueue(queueFile)
      for (const [owner, list] of kept.owners) queued.set(owner, [...list, ...queued.get(owner) ?? []])
      for (const [owner, attempt] of kept.signedOut) signedOut.set(owner, attempt)
    } catch (error) {
      const aside = `${queueFile}.unreadable-${Date.now()}`
      logger.error(`cannot read the unsent cloud usage reports in ${queueFile}; keeping the file as ${aside}: ${messageOf(error)}`)
      await rename(queueFile, aside)
    }
  }

  ctx.effect(() => {
    const timer = setInterval(() => { void flush() }, config.flushIntervalMs as number)
    timer.unref()
    return async () => {
      clearInterval(timer)
      // Before the first await: the jail and this plugin's own listener stop in the same turn of the event loop.
      collect()
      if (queueFile !== undefined) {
        // The next start sends them, so stopping never waits on the API. A send still running must not write the file
        // again: by then it may be the next instance's. What that send delivered is resent and charged once.
        await save()
        stopped = true
        return
      }
      // A running send may already have passed the owners `collect` added to, so another follows it.
      await flushing
      await flush()
    }
  }, 'cloud-meter reports')

  const accountsRoot = config.accountsRoot
  if (accountsRoot !== undefined) {
    ctx.effect(() => {
      let interval: ReturnType<typeof setInterval> | undefined
      const first = setTimeout(() => {
        void measureStorage(accountsRoot)
        interval = setInterval(() => { void measureStorage(accountsRoot) }, config.storageIntervalMs as number)
        interval.unref()
      }, FIRST_STORAGE_DELAY_MS)
      first.unref()
      return () => {
        clearTimeout(first)
        if (interval !== undefined) clearInterval(interval)
      }
    }, 'cloud-meter storage measurements')
  }
}
