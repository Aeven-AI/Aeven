/**
 * Service Definition for session handoff (`ctx.sessionHandoff`): a session of a synced account has one device
 * writing it at a time, and every other device that holds a copy still takes the user's input for it. Such a
 * device forwards each input to the device writing the session, which applies it as if it were typed there, and
 * the session's events reach every device as they commit. The input vocabulary belongs to the Consumer that
 * forwards and applies it; the provider carries it unchanged.
 * @module @aeven/session-handoff
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { SessionHeader, SessionId } from '@aeven/session'

/** One input for a session another device writes, in the forwarding Consumer's own vocabulary. */
export interface SessionHandoffInput {
  /** What the input does, such as `prompt` or `cancel`. */
  readonly operation: string
  /** The operation's request, as JSON. */
  readonly request: unknown
  /**
   * The forwarding user's session credentials by reference, such as the Aeven access token: the device that applies
   * the input has no client of that user connected and makes the turn's model requests with them. It holds them in
   * memory only, as it would hold a connected client's; absent on input from older builds. In a shared project's chat
   * they travel in the sending member's own account scope, never with the input other members' devices read.
   */
  readonly credentials?: Readonly<Record<string, string>>
  /**
   * Set on an input that only the forwarding device can run, such as a shared project's turn for a route only that
   * desktop serves: it waits there until no other device runs the session, and no other device takes it.
   */
  readonly here?: true
  /** Set by the provider on an input being applied: who sent it. A forwarding Consumer leaves it absent. */
  readonly author?: SessionInputAuthor
  /**
   * Set on an input being applied that must not run twice, such as a command: the applying device calls it once the
   * input starts to run, after which it is never applied again. It never travels between devices.
   */
  readonly started?: () => void
}

/** The device that sent an input. */
export interface SessionInputAuthor {
  /** Its device id in the account's vault. */
  readonly device: string
  /** The name it gave itself; empty until it wrote one. */
  readonly name: string
}

/** A message some device sent that no device has applied yet. */
export interface SessionPendingInput {
  readonly sessionId: SessionId
  /** The client-minted identity of the message, which its `user/message` event also carries. */
  readonly requestId: string
  /** Its content blocks, as JSON. */
  readonly content: readonly unknown[]
  readonly author: SessionInputAuthor
  /** When it was sent, in milliseconds since the Unix epoch. */
  readonly at: number
  /** Set when the provider submits it a second time. */
  readonly resent?: true
  /** Set when it was sent as a steer of a turn the sending device showed running, which it joins while that turn runs. */
  readonly steer?: true
  /**
   * Set while another device applies it and still confirms that it does. That device lists the message in its own queue
   * when the message waits there behind a turn.
   */
  readonly taken?: true
}

/** Input the asking device sent elsewhere that was never applied, kept until its user has seen it. */
export interface SessionInputFailure {
  /** Identity to dismiss it by. */
  readonly id: string
  readonly sessionId: SessionId
  /** `edit` could not be applied, `command` was interrupted while running, `unsent` was taken by no device. */
  readonly reason: 'edit' | 'command' | 'unsent'
  /** What the user typed, so it can be sent again. */
  readonly text: string
}

/** The account's devices, as the asking device sees them. */
export interface HandoffDevices {
  /** The asking device's id in the account's vault. */
  readonly device: string
  /** The name the asking device gave itself; empty until it wrote one. */
  readonly name: string
  /** Whether the asking device keeps its relay connection without a client, such as Aeven Cloud. */
  readonly alwaysOnHere: boolean
  /** The account's desktops other than the asking device: present ones first, then most recently seen. */
  readonly desktops: readonly HandoffDesktop[]
}

/** Where a synced session runs, as the asking device sees it. */
export interface HandoffPlacement extends HandoffDevices {
  /**
   * The device that ran the session's latest turn, or the device it was moved to, when one is recorded and it is not
   * the asking device. `pinned` marks a desktop it was moved to, which keeps it while that desktop is present.
   */
  readonly home?: SessionRunner & { readonly alwaysOn: boolean; readonly pinned: boolean }
}

/** A desktop of the account, as the asking device sees it. */
export interface HandoffDesktop extends SessionRunner {
  /** Whether it stamped its open relay connection within the presence window, so it takes forwarded input now. */
  readonly present: boolean
  /** When it last stamped its open relay connection, in milliseconds since the Unix epoch; absent when it never did. */
  readonly seenAt?: number
  /**
   * The model routes it serves that it publishes for the account's other devices, such as Claude Code, which runs
   * only on a computer the person signed in on. A conversation on one of these models runs on that desktop.
   */
  readonly models?: readonly DesktopModelGroup[]
}

/** One model route a desktop publishes, with the models it offers there. */
export interface DesktopModelGroup {
  /** The route's provider id, as a model selection names it. */
  readonly id: string
  /** The route's name in model pickers. */
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
}

/** Conversation metadata available before this device downloads the log body. */
export interface SharedSession {
  readonly header: SessionHeader
  readonly next: number
  readonly title?: string
  readonly updatedAt: number
}

/** The outcome of claiming a session for this device. */
export type SessionClaim =
  /** This device writes the session now. */
  | { readonly claimed: true }
  /** Another device keeps writing it, such as while it runs a turn; input goes there. */
  | { readonly claimed: false }

/** The background jobs one other device of the account shares for a session. */
export interface SharedDeviceJobs {
  /** The device running the jobs. */
  readonly runner: SessionRunner
  /** The jobs, in the publishing Consumer's JSON. */
  readonly jobs: unknown
}

/** The device that writes a session right now. */
export interface SessionRunner {
  /** Its device id in the account's vault. */
  readonly device: string
  /** The name it gave itself, such as its host name; empty until it wrote one. */
  readonly name: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionHandoff: SessionHandoff
  }

  interface Events {
    /**
     * An input some device of the account submitted is to be applied on this device. Listeners apply it as the
     * session's owner and reject when this device cannot apply it, such as when it cannot serve the session's
     * model; a rejected input stays in the account's inbox for another device.
     * @mode parallel
     * @param owner - the account the session belongs to.
     * @param sessionId - the session.
     * @param input - the submitted input.
     */
    'session-handoff/input'(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void>
    /**
     * The live state another device publishes for a session it writes changed; read it with
     * {@link SessionHandoff.liveOf}.
     * @mode emit
     * @param owner - the account the session belongs to.
     * @param sessionId - the session.
     */
    'session-handoff/live'(owner: string, sessionId: SessionId): void
    /**
     * The account's conversation metadata changed, including histories not downloaded here.
     * @mode emit
     * @param owner - account whose catalog changed.
     */
    'session-handoff/catalog'(owner: string): void
    /**
     * Events another device published for a session were stored on this device; one import pass emits once.
     * @mode emit
     * @param owner - the account the session belongs to.
     * @param sessionId - the session whose stored log grew.
     */
    'session-handoff/imported'(owner: string, sessionId: SessionId): void

    /**
     * The messages waiting to be applied to a session changed; read them with {@link SessionHandoff.pendingInputs}.
     * @mode emit
     * @param owner - the account the session belongs to.
     * @param sessionId - the session.
     */
    'session-handoff/inputs'(owner: string, sessionId: SessionId): void

    /**
     * The background jobs another device shares for a session changed, or that device's share lapsed; read them with
     * {@link SessionHandoff.jobsOf}.
     * @mode emit
     * @param owner - the account the session belongs to.
     * @param sessionId - the session.
     */
    'session-handoff/jobs'(owner: string, sessionId: SessionId): void

    /**
     * Another device of the account asked this device to act on a background job of a session that runs here, such as
     * stopping it; the request is the asking Consumer's JSON, delivered once.
     * @mode emit
     * @param owner - the account the session belongs to.
     * @param sessionId - the session.
     * @param request - the request, as {@link SessionHandoff.requestJob} received it.
     */
    'session-handoff/job-request'(owner: string, sessionId: SessionId, request: unknown): void

    /**
     * Another device of the account took over writing a session this device wrote. Listeners stop running it
     * here; its new events arrive like any other device's.
     * @mode parallel
     * @param owner - the account the session belongs to.
     * @param sessionId - the session.
     */
    'session-handoff/released'(owner: string, sessionId: SessionId): void | Promise<void>
  }
}

/** Session handoff capability. */
export abstract class SessionHandoff extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionHandoff')
  }

  /**
   * List the account's conversation metadata without downloading bodies.
   * @param owner - account.
   * @returns shared metadata currently received by this device.
   */
  abstract catalog(owner: string): readonly SharedSession[]

  /**
   * Download a shared conversation before it is opened or continued locally.
   * @param owner - account.
   * @param sessionId - conversation to read.
   * @param signal - cancellation of the opening operation.
   * @param current - also wait while a copy already stored here imports what other devices published since, for an
   * operation that copies the whole log; without it such a copy returns at once and imports in the background.
   * @returns when its published event prefix is stored locally, or with `current` its whole published history.
   * @throws with `current`, when this device cannot hear what the account's other devices published, as while offline.
   */
  abstract fetch(owner: string, sessionId: SessionId, signal?: AbortSignal, current?: boolean): Promise<void>

  /**
   * Whether a session belongs to the account's device-independent conversation index.
   * @param owner - account.
   * @param sessionId - session.
   * @returns whether workspace membership is independent of the header's device-local path.
   */
  abstract shared(owner: string, sessionId: SessionId): boolean

  /**
   * The device writing a session when it is not this device.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns the writing device, or undefined when this device writes the session or it is not synced.
   */
  abstract runnerOf(owner: string, sessionId: SessionId): SessionRunner | undefined

  /**
   * The sessions {@link runnerOf} names a device for, for a caller that asks about many at once: few sessions run at a
   * time, so one call replaces a lookup per session.
   * @param owner - the account.
   * @returns their ids, as of this call.
   */
  abstract runElsewhere(owner: string): ReadonlySet<SessionId>

  /**
   * The device running a turn of a session when it is another device, for inputs that only a running turn can apply
   * (stop, queue edits). Besides {@link runnerOf}'s live runner it counts a session the shared index marks as running
   * on another writing device, because a device whose build publishes no live runner still runs turns. A stale mark
   * costs one forwarded input that expires unapplied.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns the running device, or undefined when no other device is known to run a turn of it.
   */
  turnElsewhere(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.runnerOf(owner, sessionId)
  }

  /**
   * Whether a device of the account erased a session or moved it to another workspace, so records other devices still
   * hold about it, such as the files they list, name nothing to show. The default records no erasures.
   * @param _owner - the account.
   * @param _sessionId - the session.
   * @returns whether the session was erased.
   */
  isErased(_owner: string, _sessionId: SessionId): boolean {
    return false
  }

  /**
   * The session that holds a moved session's log now, so an address, a notification or another device that still
   * names the moved session reaches the conversation. A session moved more than once answers with its latest
   * replacement. The default records no moves.
   * @param _owner - the account.
   * @param _sessionId - the session.
   * @returns the replacement, or undefined when no device of the account moved the session.
   */
  movedTo(_owner: string, _sessionId: SessionId): SessionId | undefined {
    return undefined
  }

  /**
   * Whether this device publishes a model route to the account's other devices, as a desktop does for a route only it
   * serves, such as a Claude subscription. A shared project's chat runs a member's turn on such a route on the
   * member's own desktop instead of on the always-on device that takes the chat's other turns. The default publishes
   * none.
   * @param _provider - the route's provider id, as a model selection names it.
   * @returns whether this device publishes the route.
   */
  publishesRoute(_provider: string): boolean {
    return false
  }

  /**
   * The always-on device, such as Aeven Cloud, that ran a session's latest turn, when it is another device.
   * A session stays on that device, where its files and background jobs live: this device forwards a turn-starting
   * input to it instead of claiming the session, and it gets the first chance to run the input.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns that device, or undefined when this device ran the latest turn, that device is not always on, or an
   *   older build published the session without recording it.
   */
  abstract homeOf(owner: string, sessionId: SessionId): SessionRunner | undefined

  /**
   * Forward one input to the device writing a session. Input reaches it in the order it was forwarded and waits
   * while that device is unreachable.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param input - the input.
   */
  abstract forward(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void>

  /**
   * Make this device the one writing a session another device writes, when no device runs a turn of it. This
   * device's copy must hold everything the writing device published; it becomes writable here, and the other
   * device stops writing it.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns whether this device writes the session now.
   */
  abstract claim(owner: string, sessionId: SessionId): Promise<SessionClaim>

  /**
   * Hold a session for this device while it runs a turn, so no other device claims it meanwhile.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param running - whether a turn runs; false lets other devices claim it again.
   */
  abstract holdRunner(owner: string, sessionId: SessionId, running: boolean): Promise<void>

  /**
   * Where a synced session runs, for offering the user to move it. On an always-on device a session not yet synced
   * has one too: its home is the desktop its first input would be forwarded to.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns the placement, or undefined when account sync has not started, or the session is not synced and this
   *   device is not always on.
   */
  abstract placementOf(owner: string, sessionId: SessionId): HandoffPlacement | undefined

  /**
   * The account's devices, for offering the user where work runs outside one session.
   * @param owner - the account.
   * @returns them, or undefined while account sync has not started.
   */
  abstract devicesOf(owner: string): HandoffDevices | undefined

  /**
   * Make a device of the account the session's home, so its next turn runs there: this device, or an always-on device
   * a later input is forwarded to. The session's log does not change. On an always-on device a session not yet
   * synced keeps the choice for its first input.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param device - the device id, this device's or an always-on device's.
   * @throws when another device runs a turn of the session now, or the device is neither.
   */
  abstract moveTo(owner: string, sessionId: SessionId, device: string): Promise<void>

  /**
   * The input sent from this device that was never applied and its user has not dismissed.
   * @param owner - the account.
   * @returns one entry per failure.
   */
  abstract inputFailures(owner: string): readonly SessionInputFailure[]

  /**
   * The messages any device of the account sent that wait to be applied, for showing them on every device.
   * @param _owner - the account.
   * @param _sessionId - one session, or every session when absent.
   * @returns them in the order they apply; a provider without a shared input log returns none.
   */
  pendingInputs(_owner: string, _sessionId?: SessionId): readonly SessionPendingInput[] {
    return []
  }

  /**
   * Forget a failure its user has seen.
   * @param owner - the account.
   * @param id - as {@link inputFailures} returned it.
   */
  abstract dismissInputFailure(owner: string, id: string): void

  /**
   * Give back the hold a claim for a change took, such as a rename or a model selection, once the change is applied
   * and no turn runs here; the session stays writable here, and another device may take its next turn at once.
   * @param owner - the account.
   * @param sessionId - the session.
   */
  abstract endChange(owner: string, sessionId: SessionId): Promise<void>

  /**
   * Download an attachment of one account, such as an image, video, or file a synced conversation cites, when this
   * device does not hold it yet. One no device has published is asked of the account's devices: a device that holds it
   * and stores a conversation or waiting input of the account citing it publishes it. Waits for that publication at
   * most the provider's configured wait in all, however many of the account's sync scopes it asks.
   * @param _attachmentId - the attachment's content address.
   * @param _owner - the account whose sync the attachment comes from.
   * @param _signal - ends the wait early; the fetch then reports false unless a scope already holds the attachment.
   * @returns whether this device holds the attachment now.
   */
  fetchAttachment(_attachmentId: string, _owner: string, _signal?: AbortSignal): Promise<boolean> {
    return Promise.resolve(false)
  }

  /**
   * Publish that another device took over a session this device wrote to `session-handoff/released` listeners.
   * @param owner - the account.
   * @param sessionId - the session.
   */
  protected async released(owner: string, sessionId: SessionId): Promise<void> {
    await this.ctx.parallel('session-handoff/released', owner, sessionId)
  }

  /**
   * Publish the live state of a session this device writes, such as whether a turn runs and what waits in its
   * queue, to the account's other devices. The state is the publishing Consumer's JSON; undefined clears it.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param live - the state, or undefined once nothing is live.
   */
  abstract publishLive(owner: string, sessionId: SessionId, live: unknown): void

  /**
   * The live state the device writing a session published for it.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns the state, or undefined when the writing device published none.
   */
  abstract liveOf(owner: string, sessionId: SessionId): unknown

  /**
   * The live state a device published for a session and stopped confirming without clearing it, such as a desktop
   * that fell asleep or lost its connection mid-turn. `session-handoff/live` fires once the confirmation lapses.
   * @param owner - the account.
   * @param sessionId - the session.
   * @returns that device and the state it last published, or undefined while it confirms the state or cleared it.
   */
  abstract lapsedLiveOf(owner: string, sessionId: SessionId): { readonly runner: SessionRunner; readonly live: unknown } | undefined

  /**
   * Share this device's background jobs of a session with the account's other devices, whichever device writes the
   * session: jobs outlive the turn that started them and stay on the device that runs them. The jobs are the
   * publishing Consumer's JSON; undefined withdraws this device's share. A share stops reading as current on the other
   * devices when this device shuts down, or when it stops confirming the share for the provider's runner lease, as a
   * sleeping desktop does. The default shares nothing.
   * @param _owner - the account.
   * @param _sessionId - the session.
   * @param _jobs - the jobs, or undefined once this device holds none of the session.
   */
  publishJobs(_owner: string, _sessionId: SessionId, _jobs: unknown): void {}

  /**
   * The background jobs the account's other devices currently share for a session, one entry per device.
   * @param _owner - the account.
   * @param _sessionId - the session.
   * @returns each sharing device with its jobs; the default returns none.
   */
  jobsOf(_owner: string, _sessionId: SessionId): readonly SharedDeviceJobs[] {
    return []
  }

  /**
   * Ask the device that shares a session's background job to act on it, such as to stop it. The request reaches that
   * device's `session-handoff/job-request` listeners once, while it is online; one it never reads expires after the
   * provider's runner lease. The default drops the request.
   * @param _owner - the account.
   * @param _sessionId - the session.
   * @param _device - the device id, as {@link jobsOf} names it.
   * @param _request - the request, in the asking Consumer's JSON.
   */
  requestJob(_owner: string, _sessionId: SessionId, _device: string, _request: unknown): void {}

  /**
   * Publish a change of another device's shared jobs to `session-handoff/jobs` listeners.
   * @param owner - the account.
   * @param sessionId - the session.
   */
  protected jobsChanged(owner: string, sessionId: SessionId): void {
    this.ctx.emit('session-handoff/jobs', owner, sessionId)
  }

  /**
   * Publish another device's request for a background job here to `session-handoff/job-request` listeners.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param request - the request.
   */
  protected jobRequested(owner: string, sessionId: SessionId, request: unknown): void {
    this.ctx.emit('session-handoff/job-request', owner, sessionId, request)
  }

  /**
   * Publish a change of another device's live state to `session-handoff/live` listeners.
   * @param owner - the account.
   * @param sessionId - the session.
   */
  protected liveChanged(owner: string, sessionId: SessionId): void {
    this.ctx.emit('session-handoff/live', owner, sessionId)
  }

  /**
   * Publish an input that arrived for a session this device writes to `session-handoff/input` listeners.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param input - the input.
   */
  protected async deliver(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void> {
    await this.ctx.parallel('session-handoff/input', owner, sessionId, input)
  }
}

export default SessionHandoff
