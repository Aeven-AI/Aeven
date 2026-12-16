/**
 * Sharing this Host's background jobs with the account's other devices: each session's own jobs are published through
 * session handoff after every lifecycle commit, and the output of a job another device watches follows while that
 * device keeps renewing its watch. Other devices' stop, clear, and watch requests apply here as a human's would.
 * @module @aeven/api-job-controller/share
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aeven/agent'
import type {} from '@aeven/session'
import type {} from '@aeven/session-handoff'
import type { JobId } from '@aeven/jobs/brand'
import type { JobView } from '@aeven/jobs/view'
import type { SessionId } from '@aeven/session/types'
import { assertNever } from '@aeven/util-values'
import type { SharedJobOutput, SharedJobRequest, SharedJobs } from './types.ts'

/** How much of this Host's jobs is shared, and how often. */
export interface JobShareOptions {
  /** Coalescing window after a lifecycle commit before a session's jobs are published, in milliseconds. */
  readonly flushMs: number
  /** Most jobs shared per session, newest first. */
  readonly maxJobs: number
  /** Longest shared job label, in characters; a longer one is cut. */
  readonly labelChars: number
  /** Most output bytes shared per watched job: the tail of its retained output. */
  readonly outputBytes: number
  /** Shortest interval between two publications of a watched job's output, in milliseconds. */
  readonly outputMs: number
  /** How long one watch request keeps a job's output shared, in milliseconds. */
  readonly watchMs: number
}

/**
 * Read one request another device sent; it crossed a device boundary, so its fields are checked.
 * @param value - the request as delivered.
 * @returns the request, or undefined when it is not one.
 */
export function sharedJobRequest(value: unknown): SharedJobRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { type, jobId } = value as { readonly type?: unknown; readonly jobId?: unknown }
  if (type !== 'kill' && type !== 'dismiss' && type !== 'watch') return undefined
  if (typeof jobId !== 'string' || jobId === '') return undefined
  return { type, jobId }
}

/** Publishes this Host's background jobs to the account's other devices and applies their requests. */
export class JobShare {
  /** Sessions whose jobs wait for their coalesced publication. */
  private readonly due = new Map<SessionId, ReturnType<typeof setTimeout>>()
  /** The account of each session whose jobs this Host shares, kept so a share can be withdrawn after the agent left. */
  private readonly owners = new Map<SessionId, string>()
  /** Per `<session>/<job>`, when another device's watch of the job's output ends. */
  private readonly watched = new Map<string, number>()
  /** When each session's output was last published. */
  private readonly outputAt = new Map<SessionId, number>()
  /** Per session, the publication that drops the output of watches that ended. */
  private readonly expiries = new Map<SessionId, ReturnType<typeof setTimeout>>()

  /**
   * @param ctx - Host context carrying the job registry and, when the account syncs, session handoff.
   * @param options - publication bounds and cadence.
   */
  constructor(private readonly ctx: Context, private readonly options: JobShareOptions) {
    ctx.effect(() => ctx.jobs.events.subscribe({ owners: 'all' }, (event) => {
      if (event.type === 'output') {
        const owner = event.owner
        if (owner !== undefined && this.watching(owner, event.id)) this.scheduleOutput(owner)
        return
      }
      const owner = event.job.owner
      if (owner !== undefined) this.schedule(owner, this.options.flushMs)
    }), 'job-controller.share')
    ctx.on('session-handoff/job-request', (_owner, sessionId, request) => { this.apply(sessionId, request) })
    ctx.effect(() => () => {
      for (const timer of [...this.due.values(), ...this.expiries.values()]) clearTimeout(timer)
      this.due.clear()
      this.expiries.clear()
    }, 'job-controller.share-timers')
  }

  private watching(sessionId: SessionId, jobId: string): boolean {
    const until = this.watched.get(`${sessionId}/${jobId}`)
    return until !== undefined && until > Date.now()
  }

  /** Publish a session's output no more often than the output interval allows. */
  private scheduleOutput(sessionId: SessionId): void {
    const since = Date.now() - (this.outputAt.get(sessionId) ?? 0)
    this.schedule(sessionId, Math.max(this.options.flushMs, this.options.outputMs - since))
  }

  private schedule(sessionId: SessionId, delayMs: number): void {
    if (this.due.has(sessionId)) return
    this.due.set(sessionId, setTimeout(() => {
      this.due.delete(sessionId)
      this.publish(sessionId)
    }, delayMs))
  }

  /** The account a session belongs to, from its live agent or its loaded session. */
  private ownerOf(sessionId: SessionId): string | undefined {
    const header = this.ctx.get('agents')?.get(sessionId)?.session.header ?? this.ctx.get('sessions')?.get(sessionId)?.header
    const owner = header?.owner
    if (owner !== undefined) this.owners.set(sessionId, owner)
    return owner ?? this.owners.get(sessionId)
  }

  /** Publish a session's own jobs, or withdraw them once it has none. */
  private publish(sessionId: SessionId): void {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ownerOf(sessionId)
    if (handoff === undefined || owner === undefined) return
    const own = this.ctx.jobs.list(sessionId).filter(job => job.owner === sessionId)
    if (own.length === 0) {
      handoff.publishJobs(owner, sessionId, undefined)
      this.owners.delete(sessionId)
      this.outputAt.delete(sessionId)
      return
    }
    const jobs = own.toSorted((a, b) => b.startedAt - a.startedAt).slice(0, this.options.maxJobs).map(job => this.bounded(job))
    const output: Record<string, SharedJobOutput> = {}
    const now = Date.now()
    for (const job of jobs) {
      const key = `${sessionId}/${job.id}`
      const until = this.watched.get(key)
      if (until === undefined) continue
      if (until <= now) {
        this.watched.delete(key)
        continue
      }
      output[job.id] = this.tail(sessionId, job)
    }
    const shared: SharedJobs = Object.keys(output).length === 0 ? { jobs } : { jobs, output }
    if (shared.output !== undefined) this.outputAt.set(sessionId, now)
    handoff.publishJobs(owner, sessionId, shared)
  }

  /** A job's view with its label cut to the shared bound. */
  private bounded(job: JobView): JobView {
    return job.label.length <= this.options.labelChars ? job : { ...job, label: `${job.label.slice(0, this.options.labelChars)}…` }
  }

  /** The newest retained output of a job, at most the shared byte bound, starting on a chunk boundary. */
  private tail(sessionId: SessionId, job: JobView): SharedJobOutput {
    const read = this.ctx.jobs.readAt(job.id, Math.max(job.output.earliest, job.output.total - this.options.outputBytes), sessionId)
    const chunks = [...read.chunks]
    let bytes = chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.text, 'utf8'), 0)
    // A read starts at the chunk holding the requested offset, so the first chunk may reach past the bound.
    while (bytes > this.options.outputBytes && chunks.length > 1) {
      const first = chunks.shift()
      /* v8 ignore next -- the loop runs only while chunks remain. */
      bytes -= first === undefined ? 0 : Buffer.byteLength(first.text, 'utf8')
    }
    return { chunks, next: read.next }
  }

  /** Publish a session again once its latest watch ends, so output nobody watches stops being shared. */
  private expireWatch(sessionId: SessionId): void {
    clearTimeout(this.expiries.get(sessionId))
    this.expiries.set(sessionId, setTimeout(() => {
      this.expiries.delete(sessionId)
      this.publish(sessionId)
    }, this.options.watchMs + 1))
  }

  /** Apply another device's request for a job of a session this Host runs. */
  private apply(sessionId: SessionId, value: unknown): void {
    const request = sharedJobRequest(value)
    if (request === undefined) {
      this.ctx.logger.warn(`job share: ignored a malformed request for session ${sessionId}`)
      return
    }
    const jobId = request.jobId as JobId
    try {
      switch (request.type) {
        case 'kill':
          this.ctx.jobs.kill(jobId, sessionId, 'cancelled by the user')
          return
        case 'dismiss':
          this.ctx.jobs.remove(jobId, sessionId)
          return
        case 'watch':
          this.ctx.jobs.get(jobId, sessionId)
          this.watched.set(`${sessionId}/${jobId}`, Date.now() + this.options.watchMs)
          this.schedule(sessionId, this.options.flushMs)
          this.expireWatch(sessionId)
          return
        default:
          assertNever(request.type)
      }
    } catch (error) {
      // The job ended and left the registry, or belongs to another session, before the request arrived.
      this.ctx.logger.debug(`job share: ${request.type} of ${jobId} in ${sessionId} did not apply: ${String(error)}`)
    }
  }
}
