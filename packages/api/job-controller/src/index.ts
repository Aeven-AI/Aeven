/**
 * Host job Remote owner: streams the background-job roster one session can
 * see and one job's retained output to browsers over the generated `job`
 * namespace, and stops a job on a human's behalf. The streams are
 * projections of `ctx.jobs`; the model's consuming cursor and notice state
 * never observe them, and a human kill is not the model's own, so the
 * completion notice still reaches the owning agent. When the account syncs,
 * this Host shares its sessions' jobs with the account's other devices and
 * lists, follows, stops, and clears the jobs they share, so a background job
 * shows on every device whichever one runs it.
 * @module @aeven/api-job-controller
 */

import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/identity-user'
import type {} from '@aeven/jobs'
import type { JobView } from '@aeven/jobs/view'
import type { SessionId } from '@aeven/session'
import type {} from '@aeven/session-handoff'
import { Remote, RemoteError, TypertRemoteService } from '@aeven/typert-protocol'
import { observeJobOutput } from './observe.ts'
import { deviceJobs, followSharedJob, requestSharedJob, sharedJobTarget } from './remote.ts'
import { streamJobRows } from './rows.ts'
import { JobShare } from './share.ts'
import type {
  JobKillRequest, JobKillValue, JobFollowFrame, JobFollowRequest, JobListFrame, JobListRequest, JobDismissRequest,
  JobDismissValue,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host job Remote namespace owner. */
    jobController: JobController
  }
}

/** Default coalescing window between reads, in milliseconds. */
const DEFAULT_OBSERVE_FLUSH_MS = 100

/** Default soft byte budget per output frame. */
const DEFAULT_OBSERVE_MAX_FRAME_BYTES = 64 * 1024

/** Default most jobs shared per session with the account's other devices. */
const DEFAULT_SHARE_MAX_JOBS = 50

/** Default longest shared job label, in characters. */
const DEFAULT_SHARE_LABEL_CHARS = 2000

/** Default output tail shared per watched job, in bytes. */
const DEFAULT_SHARE_OUTPUT_BYTES = 16 * 1024

/** Default shortest interval between two publications of watched output, in milliseconds. */
const DEFAULT_SHARE_OUTPUT_MS = 1000

/** Default length of one watch of another device's job output, in milliseconds. */
const DEFAULT_SHARE_WATCH_MS = 30_000

/** Job Controller deployment policy. */
export interface Config {
  /** Coalescing window after a registry commit before the next rows or output read, in milliseconds (default 100). */
  readonly observeFlushMs?: number
  /** Soft byte budget per observation output frame (default 65536); one larger chunk ships whole. */
  readonly observeMaxFrameBytes?: number
  /** Most jobs per session shared with the account's other devices, newest first (default 50). */
  readonly shareMaxJobs?: number
  /** Longest job label shared with the account's other devices, in characters (default 2000); a longer one is cut. */
  readonly shareLabelChars?: number
  /** Output tail shared per job another device watches, in bytes (default 16384). */
  readonly shareOutputBytes?: number
  /** Shortest interval between two publications of watched output, in milliseconds (default 1000). */
  readonly shareOutputMs?: number
  /**
   * How long one watch keeps a job's output shared, in milliseconds (default 30000); a device following the job
   * renews its watch three times per period.
   */
  readonly shareWatchMs?: number
}

/** Host service backing the generated `ctx.remote.job` namespace. */
export class JobController extends TypertRemoteService {
  static inject = ['jobs', 'typert']

  static Config: z<Config> = z.object({
    observeFlushMs: z.natural().min(1).default(DEFAULT_OBSERVE_FLUSH_MS),
    observeMaxFrameBytes: z.natural().min(1).default(DEFAULT_OBSERVE_MAX_FRAME_BYTES),
    shareMaxJobs: z.natural().min(1).default(DEFAULT_SHARE_MAX_JOBS),
    shareLabelChars: z.natural().min(1).default(DEFAULT_SHARE_LABEL_CHARS),
    shareOutputBytes: z.natural().min(1).default(DEFAULT_SHARE_OUTPUT_BYTES),
    shareOutputMs: z.natural().min(1).default(DEFAULT_SHARE_OUTPUT_MS),
    shareWatchMs: z.natural().min(3).default(DEFAULT_SHARE_WATCH_MS),
  })

  private readonly observeFlushMs: number
  private readonly observeMaxFrameBytes: number
  private readonly shareWatchMs: number

  /**
   * @param ctx - Host context carrying the live Agent registry and the job registry.
   * @param config - observation cadence and framing policy.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'jobController', { namespace: 'job' })
    // schemastery (the exported Config schema) has already filled the defaulted
    // fields; the assertion records that resolution, not a hidden fallback.
    const resolved = config as Required<Config>
    this.observeFlushMs = resolved.observeFlushMs
    this.observeMaxFrameBytes = resolved.observeMaxFrameBytes
    this.shareWatchMs = resolved.shareWatchMs
    new JobShare(ctx, {
      flushMs: resolved.observeFlushMs,
      maxJobs: resolved.shareMaxJobs,
      labelChars: resolved.shareLabelChars,
      outputBytes: resolved.shareOutputBytes,
      outputMs: resolved.shareOutputMs,
      watchMs: resolved.shareWatchMs,
    })
  }

  /**
   * The jobs one session can see on every device of its account: this Host's, then the ones the account's other
   * devices share, whose ids carry `@<device id>`.
   * @param sessionId - the session.
   * @returns the jobs.
   */
  visible(sessionId: SessionId): JobView[] {
    return [...this.ctx.jobs.list(sessionId), ...this.sharedRows(sessionId)]
  }

  /** The jobs the account's other devices share for a session. */
  private sharedRows(sessionId: SessionId): JobView[] {
    return deviceJobs(this.ctx, this.accountOf(sessionId), sessionId).flatMap(device => device.jobs)
  }

  /** The account a session belongs to: its header's owner, else the user acting on this request. */
  private accountOf(sessionId: SessionId): string | undefined {
    return this.ctx.get('sessions')?.get(sessionId)?.header.owner ?? this.ctx.get('identityUsers')?.actingUser()?.id
  }

  /**
   * Stream the jobs one session can see — its own plus every unowned job —
   * as whole-set frames: one on open, then one after each coalesced burst of
   * lifecycle commits. The stream has no natural end; the carrier closes it.
   * @param request - the session whose visible set to mirror.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns the roster frames.
   */
  @Remote({ mode: 'stream' })
  list(request: JobListRequest, signal: AbortSignal): AsyncIterable<JobListFrame> {
    this.requireCallerSession(request.sessionId)
    return streamJobRows(this.ctx.jobs, request, { flushMs: this.observeFlushMs }, signal, {
      rows: () => this.sharedRows(request.sessionId),
      subscribe: wake => this.ctx.on('session-handoff/jobs', (_owner, sessionId) => {
        if (sessionId === request.sessionId) wake()
      }),
    })
  }

  /**
   * Stream one job's retained output from an absolute byte offset, then its
   * terminal projection once settled and drained. Non-consuming: the
   * model-facing cursor and notice state never observe these reads. The
   * request's session is the fenced read's caller; the registry rejects a
   * job the session cannot see and an unknown job.
   * @param request - target job, owning session, and optional resume offset.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns anchor, coalesced output frames, and the terminal status.
   */
  @Remote({ mode: 'stream' })
  follow(request: JobFollowRequest, signal: AbortSignal): AsyncIterable<JobFollowFrame> {
    if (request.sessionId !== undefined) this.requireCallerSession(request.sessionId)
    if (request.sessionId !== undefined && sharedJobTarget(String(request.jobId)) !== undefined) {
      return followSharedJob(this.ctx, this.accountOf(request.sessionId), request.sessionId, String(request.jobId), request.from, {
        flushMs: this.observeFlushMs,
        maxFrameBytes: this.observeMaxFrameBytes,
        renewMs: Math.floor(this.shareWatchMs / 3),
      }, signal)
    }
    return observeJobOutput(this.ctx.jobs, request, {
      flushMs: this.observeFlushMs,
      maxFrameBytes: this.observeMaxFrameBytes,
    }, signal)
  }

  /**
   * Kill one background job on a human's behalf. The request's session is
   * the fenced read's caller, so the job must be one that session can see:
   * the registry's owner fence is the only access rule, and a child session's
   * own jobs are killable from its list like any other. The kill records
   * `cancelled by the user` as its reason; it is not one the model requested,
   * so the owning agent still receives the completion notice, and a shell
   * tool waiting on that job reads the reason in its own result.
   * @param request - Session whose job list carries the job, and the job id.
   * @returns the registry's admission of the kill request.
   */
  @Remote('kill')
  kill(request: JobKillRequest): JobKillValue {
    this.requireCallerSession(request.sessionId)
    const shared = this.requireSharedJob(request)
    if (shared !== undefined) {
      requestSharedJob(this.ctx, this.accountOf(request.sessionId), request.sessionId, String(request.jobId), 'kill')
      const live = shared.status === 'running' || shared.status === 'stopping'
      return { outcome: live ? 'requested' : 'already-finished' }
    }
    const jobs = this.requireJob(request)
    // Same synchronous span as the lookup, so nothing can remove the job in
    // between — and a producer-cancel throw propagates per the registry
    // contract (job state unchanged) instead of masquerading as job-not-found.
    const outcome = jobs.kill(request.jobId, request.sessionId, 'cancelled by the user')
    return { outcome }
  }

  /**
   * Dismiss one finished job from a session's list on a human's behalf (the
   * list's Clear). The registry drops the record and announces `removed`, so
   * every roster stream loses the row and a reload does not bring it back;
   * its retained output goes with it. The owner fence is the access rule, as
   * for {@link kill}; a job that is still live is refused by the registry.
   * @param request - Session whose job list carries the job, and the job id.
   * @returns the removal receipt.
   */
  @Remote('dismiss')
  dismiss(request: JobDismissRequest): JobDismissValue {
    this.requireCallerSession(request.sessionId)
    if (this.requireSharedJob(request) !== undefined) {
      requestSharedJob(this.ctx, this.accountOf(request.sessionId), request.sessionId, String(request.jobId), 'dismiss')
      return { outcome: 'dismissed' }
    }
    const jobs = this.requireJob(request)
    jobs.remove(request.jobId, request.sessionId)
    return { outcome: 'dismissed' }
  }

  /**
   * Resolve a job another device shares for the requesting session.
   * @returns its view, or undefined when the id names a job of this Host.
   * @throws `job/not-found` when the id names a shared job no device shares now.
   */
  private requireSharedJob(request: JobKillRequest | JobDismissRequest): JobView | undefined {
    if (sharedJobTarget(String(request.jobId)) === undefined) return undefined
    const job = this.sharedRows(request.sessionId).find(view => view.id === request.jobId)
    if (job === undefined) {
      throw new RemoteError('job/not-found', `job ${String(request.jobId)} is not shared by any device`, {
        sessionId: request.sessionId,
        jobId: request.jobId,
      })
    }
    return job
  }

  /** Resolve a job through its requesting session's visibility fence. */
  private requireJob(request: JobKillRequest | JobDismissRequest): Context['jobs'] {
    const jobs = this.ctx.jobs
    try {
      jobs.get(request.jobId, request.sessionId)
    } catch (error) {
      // `unknown job` and `belongs to another session` both mean this session's
      // list no longer carries a killable row; the client renders one story.
      throw new RemoteError('job/not-found', String(error), {
        sessionId: request.sessionId,
        jobId: request.jobId,
      })
    }
    return jobs
  }

  /* jscpd:ignore-start -- mirrors @aeven/device's caller-session fence for its own requests */
  /**
   * Refuse a request that names a Session the caller does not own; it reads as absent.
   * @param sessionId - the Session the request acts as.
   */
  private requireCallerSession(sessionId: SessionId): void {
    const header = this.ctx.get('sessions')?.get(sessionId)?.header
    const users = this.ctx.get('identityUsers')
    const allowed = header === undefined ? users?.mayAccess(undefined) : users?.mayReach(header)
    if (allowed === false) {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
  }
  /* jscpd:ignore-end */
}

export default JobController
