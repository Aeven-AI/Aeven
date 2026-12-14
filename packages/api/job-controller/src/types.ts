/**
 * Wire types of the generated `job` Remote namespace: the per-session roster
 * stream, the per-job observation stream, and the human kill. Client-safe: no
 * Host imports.
 * @module @aeven/api-job-controller/types
 */

import type { JobId } from '@aeven/jobs/brand'
import type { JobChunk, JobView } from '@aeven/jobs/view'
import type { SessionId } from '@aeven/session/types'

export type { JobChunk, JobView } from '@aeven/jobs/view'

/** Target of one `job.list` stream: the session whose visible jobs the stream mirrors. */
export interface JobListRequest {
  readonly sessionId: SessionId
}

/**
 * One `job.list` frame: the complete set the session can see — its own jobs
 * plus every unowned job — after a lifecycle change. Whole-set replacement,
 * so a reconnect's first frame is already the truth.
 */
export interface JobListFrame {
  readonly type: 'rows'
  readonly jobs: readonly JobView[]
}

/** Human-initiated cancellation of one background job visible to a session. */
export interface JobKillRequest {
  /** Session whose job list carries the job; the fenced lookup reads as it. */
  readonly sessionId: SessionId
  readonly jobId: JobId
}

/** Receipt after the registry accepted the human kill request. */
export interface JobKillValue {
  readonly outcome: 'requested' | 'already-finished'
}

/** Human-initiated dismissal of one finished job from a session's job list. */
export interface JobDismissRequest {
  /** Session whose job list carries the job; the fenced lookup reads as it. */
  readonly sessionId: SessionId
  readonly jobId: JobId
}

/** Receipt after the registry dropped the finished job's record. */
export interface JobDismissValue {
  readonly outcome: 'dismissed'
}

declare module '@aeven/typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The session's job list no longer carries a killable row under that id. */
    'job/not-found': { readonly sessionId: SessionId; readonly jobId: JobId }
  }
}

/** Target of one `job.follow` stream: the job, its owning session, and an optional resume offset. */
export interface JobFollowRequest {
  /**
   * Owning session for the fenced read. Omitted for an unowned job, which any
   * caller may observe.
   */
  readonly sessionId?: SessionId
  readonly jobId: JobId
  /**
   * Absolute byte offset to resume from (a prior frame's `next`). Omitted, the
   * stream starts at the oldest retained byte.
   */
  readonly from?: number
}

/**
 * Job observation stream frames: one `opened` anchor carrying the job's
 * projection (its `output.earliest` and `output.total` at open time) and the
 * offset the first `output` frame continues from, then coalesced `output`
 * batches, then — once the job has settled and its ring is drained — one
 * terminal `status` carrying the settled projection, after which the stream
 * closes normally. Status rides the same stream as output so settlement can
 * never race a still-open output channel.
 */
export type JobFollowFrame =
  | {
    readonly type: 'opened'
    readonly job: JobView
    /** Offset the first `output` frame continues from. */
    readonly from: number
  }
  | {
    readonly type: 'output'
    readonly chunks: readonly JobChunk[]
    /** Offset to resume from after this frame. */
    readonly next: number
    /** Bytes between the requested offset and `chunks` were already evicted. */
    readonly lossy?: true
  }
  | {
    readonly type: 'status'
    readonly job: JobView
  }

/**
 * One device's background jobs of one session, as it shares them with the account's other devices through session
 * handoff: the session's own jobs, newest first and bounded, and the recent output of the jobs another device watches.
 */
export interface SharedJobs {
  readonly jobs: readonly JobView[]
  /** Per job id, the retained output tail a watching device reads; absent while no device watches one. */
  readonly output?: Readonly<Record<string, SharedJobOutput>>
}

/** The recent output of one shared job. */
export interface SharedJobOutput {
  readonly chunks: readonly JobChunk[]
  /** Offset the next chunk starts at. */
  readonly next: number
}

/** What another device asks of a shared job: stop it, drop its finished record, or share its output for a while. */
export interface SharedJobRequest {
  readonly type: 'kill' | 'dismiss' | 'watch'
  /** The job's id on the device that runs it. */
  readonly jobId: string
}
