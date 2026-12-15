/**
 * The background jobs the account's other devices share for a session, as this Host lists and follows them. A shared
 * job's id is `<id on its device>@<device id>`, so jobs of two devices never collide and a request finds its device.
 * @module @aeven/api-job-controller/remote
 */

import type { Context } from '@deepseek-ai/cordis'
import type { JobId } from '@aeven/jobs/brand'
import type { JobChunk, JobStatus, JobView } from '@aeven/jobs/view'
import type { SessionId } from '@aeven/session/types'
import type { JobFollowFrame, SharedJobOutput, SharedJobRequest } from './types.ts'
import { outputFrames } from './observe.ts'
import { OutputWaiter, sleep } from './wake.ts'

/** Separates a shared job's own id from its device's id. */
const DEVICE_SEPARATOR = '@'

/** One other device's jobs of a session, with the ids this Host lists them under. */
export interface DeviceJobs {
  readonly device: string
  readonly jobs: readonly JobView[]
  /** Per listed id, the output the device shares while this Host watches it. */
  readonly output: ReadonlyMap<string, SharedJobOutput>
}

/**
 * Split a listed id into its device's job id and the device, when it names a shared job.
 * @param id - an id as the job list carries it.
 * @returns the parts, or undefined for a job of this Host.
 */
export function sharedJobTarget(id: string): { readonly jobId: string; readonly device: string } | undefined {
  const at = id.lastIndexOf(DEVICE_SEPARATOR)
  if (at <= 0 || at === id.length - 1) return undefined
  return { jobId: id.slice(0, at), device: id.slice(at + 1) }
}

const STATUSES: ReadonlySet<string> = new Set<JobStatus>(['running', 'stopping', 'completed', 'killed', 'failed'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Read one shared job view; it crossed a device boundary, so its fields are checked. */
function jobView(value: unknown): JobView | undefined {
  if (!isRecord(value) || !isRecord(value.output)) return undefined
  const { id, kind, label, status, startedAt } = value
  const { total, earliest } = value.output
  if (typeof id !== 'string' || typeof kind !== 'string' || typeof label !== 'string') return undefined
  if (typeof status !== 'string' || !STATUSES.has(status) || typeof startedAt !== 'number') return undefined
  if (typeof total !== 'number' || typeof earliest !== 'number') return undefined
  return value as unknown as JobView
}

/** Read one shared output tail; it crossed a device boundary, so its fields are checked. */
function jobOutput(value: unknown): SharedJobOutput | undefined {
  if (!isRecord(value) || typeof value.next !== 'number' || !Array.isArray(value.chunks)) return undefined
  const chunks: JobChunk[] = []
  for (const chunk of value.chunks as unknown[]) {
    if (!isRecord(chunk) || typeof chunk.at !== 'number' || typeof chunk.text !== 'string') return undefined
    chunks.push(chunk as unknown as JobChunk)
  }
  return { chunks, next: value.next }
}

/**
 * The jobs the account's other devices share for a session, under the ids this Host lists them by. Entries that do
 * not read as jobs are left out.
 * @param ctx - Host context; without session handoff no device shares anything.
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 * @returns one entry per sharing device.
 */
export function deviceJobs(ctx: Context, owner: string | undefined, sessionId: SessionId): readonly DeviceJobs[] {
  const handoff = ctx.get('sessionHandoff')
  if (handoff === undefined || owner === undefined) return []
  return handoff.jobsOf(owner, sessionId).map(({ runner, jobs }) => {
    const shared = isRecord(jobs) ? jobs : {}
    const views = Array.isArray(shared.jobs)
      ? (shared.jobs as unknown[]).flatMap((value) => {
        const view = jobView(value)
        return view === undefined
          ? []
          : [{ ...view, id: `${view.id}${DEVICE_SEPARATOR}${runner.device}` as JobId, owner: sessionId }]
      })
      : []
    const output = new Map<string, SharedJobOutput>()
    if (isRecord(shared.output)) {
      for (const [id, value] of Object.entries(shared.output)) {
        const tail = jobOutput(value)
        if (tail !== undefined) output.set(`${id}${DEVICE_SEPARATOR}${runner.device}`, tail)
      }
    }
    return { device: runner.device, jobs: views, output }
  })
}

/**
 * Send a request for a shared job to the device that runs it.
 * @param ctx - Host context carrying session handoff.
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 * @param id - the job's id as this Host lists it.
 * @param type - what to ask.
 * @returns whether the job is shared by a device the request went to.
 */
export function requestSharedJob(
  ctx: Context, owner: string | undefined, sessionId: SessionId, id: string, type: SharedJobRequest['type'],
): boolean {
  const target = sharedJobTarget(id)
  const handoff = ctx.get('sessionHandoff')
  if (target === undefined || handoff === undefined || owner === undefined) return false
  const request: SharedJobRequest = { type, jobId: target.jobId }
  handoff.requestJob(owner, sessionId, target.device, request)
  return true
}

/** Cadence bounds for following a shared job. */
export interface FollowSharedOptions {
  /** Coalescing window after a change before reading, in milliseconds. */
  readonly flushMs: number
  /** Soft byte budget per `output` frame. */
  readonly maxFrameBytes: number
  /** How often the watch request is renewed while the stream stays open, in milliseconds. */
  readonly renewMs: number
}

function isTerminal(status: JobStatus): boolean {
  return status !== 'running' && status !== 'stopping'
}

/** The part of a shared output tail at or after an offset, and whether bytes before it are missing. */
function after(output: SharedJobOutput, cursor: number): { readonly chunks: readonly JobChunk[]; readonly lossy: boolean } {
  const chunks: JobChunk[] = []
  for (const chunk of output.chunks) {
    const bytes = Buffer.from(chunk.text, 'utf8')
    const end = chunk.at + bytes.length
    if (end <= cursor) continue
    chunks.push(chunk.at >= cursor ? chunk : { ...chunk, at: cursor, text: bytes.subarray(cursor - chunk.at).toString('utf8') })
  }
  const first = chunks[0]
  return { chunks, lossy: first !== undefined && first.at > cursor }
}

/**
 * Follow a job another device shares: the device shares the job's recent output while this stream keeps renewing its
 * watch, and the stream ends with the job's settled view once its output is read, or with its last view once the
 * device stops sharing it. Output older than the shared tail reads as a gap.
 * @param ctx - Host context carrying session handoff.
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 * @param id - the job's id as this Host lists it.
 * @param from - absolute offset to resume from; the oldest shared byte when absent.
 * @param options - cadence and framing bounds.
 * @param signal - stream cancellation owned by the Remote carrier.
 * @returns the observation frames.
 */
export async function* followSharedJob(
  ctx: Context, owner: string | undefined, sessionId: SessionId, id: string, from: number | undefined,
  options: FollowSharedOptions, signal: AbortSignal,
): AsyncIterable<JobFollowFrame> {
  const read = (): { readonly job: JobView | undefined; readonly output: SharedJobOutput | undefined } => {
    for (const device of deviceJobs(ctx, owner, sessionId)) {
      const job = device.jobs.find(view => view.id === id)
      if (job !== undefined) return { job, output: device.output.get(id) }
    }
    return { job: undefined, output: undefined }
  }
  const first = read()
  if (first.job === undefined) throw new Error(`unknown job ${id}`)
  let job: JobView = first.job
  let output = first.output
  const waiter = new OutputWaiter()
  const off = ctx.on('session-handoff/jobs', (_owner, changed) => { if (changed === sessionId) waiter.wake() })
  const watch = (): void => { requestSharedJob(ctx, owner, sessionId, id, 'watch') }
  watch()
  const renew = setInterval(watch, options.renewMs)
  try {
    let cursor = from ?? output?.chunks[0]?.at ?? job.output.earliest
    yield { type: 'opened', job, from: cursor }
    while (!signal.aborted) {
      if (output !== undefined) {
        const tail = after(output, cursor)
        if (tail.chunks.length > 0 || tail.lossy) {
          yield* outputFrames(tail.chunks, Math.max(cursor, output.next), tail.lossy, options.maxFrameBytes)
        }
        cursor = Math.max(cursor, output.next)
      }
      if (isTerminal(job.status) && cursor >= job.output.total) {
        yield { type: 'status', job }
        return
      }
      await waiter.wait(signal)
      await sleep(options.flushMs, signal)
      const next = read()
      if (next.job === undefined) {
        // The device stopped sharing it: removed there, or the device went away.
        yield { type: 'status', job }
        return
      }
      job = next.job
      output = next.output
    }
  } finally {
    clearInterval(renew)
    off()
  }
}
