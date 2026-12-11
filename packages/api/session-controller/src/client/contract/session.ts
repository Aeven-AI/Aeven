/**
 * The outward session face. Feature packages never see the concrete Session
 * class: components read lifecycle state through `useSession` (the
 * ObservableSnapshot half), and orchestration code calls the behavior verbs
 * below — nothing else. Widening this interface is the explicit act of
 * widening what features may do to a session (and what every test fixture
 * must stub); implementation-internal entry points (history staging, wire-frame
 * dispatch) stay on the class, invisible out here.
 */
import type { AttachmentIdType, ImageAttachmentRef } from '@aeven/attachment'
import type { MessageId } from '@aeven/llm/brand'
import type { SessionId, SessionSeq } from '@aeven/session/types'
import type { RemoteResult } from '@aeven/typert-protocol'
import type { ObservableSnapshot } from '@aeven/client-store'
import type { PromptContentPart, QueueAction, SessionRequestId } from '../../types.ts'
import type { PendingSubmissionFile, PendingSubmissionImage, SessionSnapshot } from './snapshot.ts'

/**
 * Why a local submission echo left the snapshot: `observed` when its durable
 * `user/message` event or host queue occurrence arrived, or when a turn ended
 * without logging an admitted transcript echo (with the admitted image
 * references in prompt order), `failed` when the prompt was rejected, threw,
 * or was aborted before acceptance.
 */
export type PendingSubmissionRetirement =
  | { readonly reason: 'observed'; readonly attachments: readonly ImageAttachmentRef[] }
  | { readonly reason: 'failed' }

/** Input registering one local submission echo ahead of its prompt call. */
export interface BeginSubmissionInput {
  /** Delivery mode used with the upcoming prompt. */
  readonly mode: 'queue' | 'steer'
  /** Prompt text exactly as the upcoming prompt will send it. */
  readonly text: string
  /** Ordered image previews matching the upcoming prompt's image parts. */
  readonly images: readonly PendingSubmissionImage[]
  /** Ordered files matching the upcoming prompt's file parts. */
  readonly files: readonly PendingSubmissionFile[]
  /** Settlement callback fired exactly once when the echo retires. */
  readonly onRetire?: (retirement: PendingSubmissionRetirement) => void
}

/** One registered submission echo: the identity its prompt must carry, and the pre-prompt escape hatch. */
export interface SubmissionHandle {
  /** The prompt RPC identity; pass it to {@link ISession.prompt}. */
  readonly requestId: SessionRequestId
  /** Retire the echo as failed when the caller cannot reach prompt() (serialization failure); no-op after any other settlement. */
  abandon(): void
}

/** Key-addressed projection read face (the useProjection resolution path; see ProjectionValueStore). */
export interface ProjectionsFace {
  /**
   * The identity-stable bare observable for one projection key (absence is
   * an `undefined` snapshot, never a missing face).
   * @param key - projection key.
   * @returns the key's value face.
   */
  faceOf(key: string): ObservableSnapshot<unknown>
}

/** Identity plus the behavior verbs features may invoke on a session. */
export interface ISession {
  /** The session's host identity (agent id — same axis). */
  readonly sessionId: SessionId
  /** Host-computed projection values by key (the useProjection seat). */
  readonly projections: ProjectionsFace
  /**
   * Register one local submission echo in `snapshot.pendingSubmissions`,
   * synchronously, before the caller serializes and sends the prompt. The
   * echo retires when a durable `user/message` event carrying the returned
   * identity arrives, or when the identified prompt call fails. A queue
   * occurrence retires a `queued` or `steering` echo; a `transcript` echo
   * stays until its `user/message`, or until a turn ends after the Host
   * admitted the prompt and no longer queues it.
   * @param input - echo content and the optional settlement callback.
   * @returns the minted identity for {@link prompt} plus the pre-prompt abandon path.
   */
  beginSubmission(input: BeginSubmissionInput): SubmissionHandle
  /**
   * Send a prompt into the session.
   * @param content - text plus browser-owned temporary image uploads.
   * @param mode - 'queue' appends a turn; 'steer' interrupts the running one.
   * @param signal - optional caller cancellation for the complete admission round-trip.
   * @param requestId - identity from {@link beginSubmission}; a failed identified prompt retires its echo.
   * @returns acceptance, or the business error (also mirrored into snapshot.promptError).
   */
  prompt(
    content: PromptContentPart[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: SessionRequestId,
  ): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Resolve one durable image referenced by this session.
   * @param attachmentId - opaque id found in the folded session log.
   * @returns the authenticated reference and decoded bytes.
   */
  readAttachment(
    attachmentId: AttachmentIdType,
  ): Promise<RemoteResult<{ attachment: ImageAttachmentRef; data: Uint8Array }>>
  /**
   * Apply one edit, remove, or strict steer action to a still-pending queue occurrence.
   * @param itemId - agent-owned inbox occurrence identity.
   * @param action - requested queue operation.
   * @returns acceptance, or a business/transport error.
   */
  updateQueue(itemId: MessageId, action: QueueAction): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Replace one user prompt's text: the Host stops the running turn, drops
   * queued work, discards the prompt (with its turn when it opened one) and
   * everything after from the transcript and model history, and runs the
   * edited prompt as the next turn.
   * @param messageSeq - event seq of the user-authored `user/message`.
   * @param text - replacement text; the prompt's attachments are kept.
   * @returns acceptance, or the business error (also mirrored into snapshot.promptError).
   */
  edit(messageSeq: SessionSeq, text: string): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Remove another person's message from a shared project's chat, as the project's owner or an admin: the message
   * leaves every member's transcript, and later model requests carry a notice in its place.
   * @param messageSeq - event seq of the person's `user/message`.
   * @returns acceptance, or the business error.
   */
  removeMessage(messageSeq: SessionSeq): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Read what the signed-in caller may do with this Session.
   * @returns `read`, `write`, or `manage`, or the business error.
   */
  access(): Promise<RemoteResult<'read' | 'write' | 'manage'>>
  /**
   * Continue after the latest turn ended in a failure: the Host keeps that
   * turn's transcript, model history, and work, and starts the next turn with
   * a continuation notice instead of re-running the prompt.
   * @returns acceptance, or the business error (also mirrored into snapshot.promptError).
   */
  retry(): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Cancel the running turn. Pending queued work remains and resumes in FIFO
   * order after the Host reaches cancellation quiescence.
   * @returns acceptance, or the business error.
   */
  cancel(): Promise<RemoteResult<{ accepted: true }>>
  /**
   * Rename this session (explicit user title; pins it against automatic
   * regeneration).
   * @param title - raw title text (the host normalizes acceptance).
   * @returns the normalized accepted title and its event seq, or the business error.
   */
  rename(title: string): Promise<RemoteResult<{ title: string; seq: SessionSeq }>>
  /**
   * Extend the history window backwards (older messages pagination).
   * @returns completion; failures land in snapshot.openState/loadingOlder.
   */
  loadOlder(): Promise<void>
  /**
   * Install one history window anchored on `seq` — the turn-jump loader. One
   * round trip whatever the distance; `snapshot.loadingOlder` is its busy
   * signal.
   *
   * A window anchored short of the live tail is detached: `snapshot.detached`
   * is set, live events are withheld and counted in `snapshot.pendingLive`,
   * and {@link ISession.returnToLive} reattaches.
   * @param seq - durable event seq to anchor on (a turn's `turn/start` seq).
   * @returns completion once installed, superseded, or failed soft.
   */
  loadThrough(seq: SessionSeq): Promise<void>
  /**
   * Extend a detached window forward by one page (newer messages pagination).
   * A no-op on a window already reaching the live tail.
   * @returns completion; failures land in snapshot.loadingOlder.
   */
  loadNewer(): Promise<void>
  /**
   * Reattach a detached window to the live tail and deliver the events
   * withheld while it was away. A no-op on an attached window.
   * @returns completion once the tail window is installed.
   */
  returnToLive(): Promise<void>
  /**
   * Execute one slash-command line against this session's agent — pure
   * admission semantics (the host executor durably logs the lifecycle).
   * @param line - the full command line, leading slash included.
   * @returns the admission result, or the Remote face's error branch.
   */
  command(line: string): Promise<RemoteResult<{ matched: boolean }>>
}

/**
 * The full outward face: behavior verbs plus the Session lifecycle read side
 * (the `useSession` hook source). This is the type carried by
 * `SessionBinding.session` and the provide channel.
 */
export type SessionFace = ISession & ObservableSnapshot<SessionSnapshot>
