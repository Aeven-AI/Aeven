/** Live Session queue, jobs, and projection state with reconnect baselines. */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@aeven/agent'
import type {} from '@aeven/api-job-controller'
import { Deque } from '@aeven/deque'
import type { User } from '@aeven/identity-user'
import type { JobView, JobEvent } from '@aeven/jobs'
import type { MessageId } from '@aeven/llm/brand'
import { messageSender } from '@aeven/llm/message'
import type {
  Session, SessionEvent, SessionEventMap, SessionHeader, SessionId, UserMessage,
} from '@aeven/session'
import type {} from '@aeven/session-handoff'
import type { JsonValue } from '@aeven/util-values'
import type {
  SessionControlBaseline,
  SessionControlFrame,
  SessionInputNotice,
  SessionJob,
  SessionProjectionBaseline,
  SessionProjectionValues,
  SessionQueuedItem, SessionRequestId } from './types.ts'
import { callerMayAccessSession } from './agent.ts'
import { InteractionRelay, type SharedInteraction } from './interactions.ts'

/** What the device writing a session shares of it with the account's other devices. */
interface RemoteLive {
  /** Whether a turn runs there. */
  readonly running: boolean
  /** What waits in its queue. */
  readonly queue: readonly SessionQueuedItem[]
  /** Approvals and questions waiting for an answer. */
  readonly interactions: readonly SharedInteraction[]
  /** Messages taken off the queue and not logged yet. */
  readonly claimed: readonly MessageId[]
}

/**
 * Whether a device's published live state says a turn runs.
 * @param value - the state another device published, as received.
 * @returns whether that device runs a turn.
 */
export function remoteRunning(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as Record<string, unknown>).running === true
}

/**
 * The turn a device's published live state says runs there.
 * @param value - the state another device published, as received.
 * @returns the turn number, or undefined when none runs or the device's build publishes none.
 */
export function remoteTurn(value: unknown): number | undefined {
  if (!remoteRunning(value)) return undefined
  const turn = (value as Record<string, unknown>).turn
  return typeof turn === 'number' ? turn : undefined
}

/**
 * The queued messages a device's published live state lists.
 * @param value - the state another device published, as received.
 * @returns their ids.
 */
export function remoteQueued(value: unknown): string[] {
  return remoteLive(value).queue.map(item => item.id)
}

/** Whether the session's open turn has taken input off the queue. */
function turnHasClaimed(session: Session): boolean {
  const events = session.snapshotEvents()
  const boundary = events.findLastIndex(event => event.type === 'turn/start' || event.type === 'turn/end')
  return events[boundary]?.type === 'turn/start'
    && events.slice(boundary + 1).some(event => event.type === 'agent/inbox/spliced' && (event.data.removedCount ?? 0) > 0)
}

/**
 * The turn a session is on, as its log names it.
 * @param session - a session log.
 * @returns the number of the last turn it opened.
 */
export function currentTurn(session: Session): number | undefined {
  const opened = session.snapshotEvents().findLast(event => event.type === 'turn/start')
  return opened?.data.turn
}

/** Read another device's live state, which arrives over the wire. */
function remoteLive(value: unknown): RemoteLive {
  const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  return {
    running: remoteRunning(record),
    queue: Array.isArray(record.queue) ? record.queue as SessionQueuedItem[] : [],
    interactions: Array.isArray(record.interactions) ? record.interactions as SharedInteraction[] : [],
    claimed: Array.isArray(record.claimed) ? record.claimed.filter((id): id is MessageId => typeof id === 'string') : [],
  }
}

/** Owns the Host-wide Session control stream. */
export class SessionControlController {
  private readonly streams = new Set<ControlQueue>()
  /** Approvals and questions answered on whichever device of the account the user holds. */
  readonly interactions: InteractionRelay

  /**
   * @param ctx - Host context carrying live Agent, projection, and jobs services.
   * @param remoteAnswerMs - how long a request nobody answered here waits for another device's answer.
   * @param interactionRetryMs - pause before a request no client took is offered to the clients again.
   * @param remoteTurnEndMs - how long a turn another device finished keeps showing as running while its end has not
   * arrived in this Host's copy of the log.
   */
  /** Messages each Session's open turn took off the queue and has not logged yet. */
  private readonly pickedUp = new Map<SessionId, Set<MessageId>>()
  /** Sessions this Host showed running on another device since it started. */
  private readonly runningElsewhere = new Set<SessionId>()
  /** The latest turn another device published as running, by Session, while it runs. */
  private readonly turnsElsewhere = new Map<SessionId, number>()
  /**
   * Turns another device finished whose end this Host's copy of the log does not hold yet. The device clears its
   * running state at once and its events arrive later, so the turn would otherwise show as stopped in between.
   */
  private readonly endsAwaited = new Map<SessionId, { readonly turn: number; readonly timer: NodeJS.Timeout }>()

  constructor(
    private readonly ctx: Context, remoteAnswerMs: number, interactionRetryMs: number, private readonly remoteTurnEndMs: number,
  ) {
    this.interactions = new InteractionRelay(ctx, (agent) => { this.shareLive(agent) }, remoteAnswerMs, interactionRetryMs)
    ctx.on('session/event', (session, event) => { this.onSessionEvent(session, event) })
    // A turn running here, and what waits in its queue, show on the account's other devices too.
    ctx.on('agent/status', ({ agent }) => { this.shareLive(agent) })
    ctx.on('session-handoff/live', (owner, sessionId) => { this.onRemoteLive(owner, sessionId) })
    ctx.on('session-handoff/inputs', (owner, sessionId) => { this.onInputs(owner, sessionId) })
    ctx.on('session-handoff/imported', (_owner, sessionId) => { void this.settleEnd(sessionId) })
    ctx.on('session-handoff/jobs', (owner, sessionId) => { this.onSharedJobs(owner, sessionId) })
    ctx.sessionProjections.onChanged((session, key, value, seq) => {
      this.broadcast({
        type: 'projection',
        sessionId: session.id,
        key,
        value: value as JsonValue,
        seq,
      })
    })
    ctx.inject(['jobs'], (jobsCtx) => {
      jobsCtx.jobs.events.subscribe({ owners: 'all' }, (event) => { this.onJobsChanged(event) })
    })
    ctx.on('session/created', (session) => {
      const jobs = this.jobsFor(session.id)
      if (jobs.length > 0) this.broadcast({ type: 'jobs', sessionId: session.id, jobs })
    })
    ctx.effect(() => () => {
      for (const stream of this.streams) stream.end()
      this.streams.clear()
      for (const { timer } of this.endsAwaited.values()) clearTimeout(timer)
      this.endsAwaited.clear()
    }, 'session-controller.control')
  }

  /**
   * Open one generation of Host-wide live control state.
   * @param signal - Remote stream cancellation.
   * @returns one complete baseline followed by live replacement frames.
   */
  async *control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    signal.throwIfAborted()
    // Each stream carries only the Sessions its caller owns.
    const queue = new ControlQueue(this.ctx.get('identityUsers')?.actingUser())
    this.streams.add(queue)
    try {
      yield { type: 'baseline', value: this.baseline(queue.caller) }
      yield* queue.iterate(signal)
    } finally {
      this.streams.delete(queue)
      queue.end()
    }
  }

  private baseline(caller: User | undefined): SessionControlBaseline {
    const sessions = this.ctx.sessions.list().filter(session => callerMayAccessSession(this.ctx, session.header, caller))
    const queues = Object.create(null) as Record<SessionId, readonly SessionQueuedItem[]>
    const jobs = Object.create(null) as Record<SessionId, readonly SessionJob[]>
    for (const session of sessions) {
      const agent = this.ctx.agents.get(session.id)
      queues[session.id] = this.withPending(session.header.owner, session.id, agent?.session === session ? queueItems(agent) : [])
      jobs[session.id] = this.jobsFor(session.id)
    }
    // Messages waiting for a session this Host has not loaded show too.
    if (caller !== undefined) {
      for (const { sessionId } of this.ctx.get('sessionHandoff')?.pendingInputs(caller.id) ?? []) {
        queues[sessionId] ??= this.withPending(caller.id, sessionId, [])
      }
    }
    const failures = caller === undefined ? [] : this.ctx.get('sessionHandoff')?.inputFailures(caller.id) ?? []
    return {
      queues,
      jobs,
      projections: this.projectionBaseline(sessions),
      ...failures.length === 0 ? {} : { failures },
    }
  }

  private projectionBaseline(
    sessions: readonly Session[],
  ): Readonly<Record<SessionId, SessionProjectionBaseline>> {
    const blocks = Object.create(null) as Record<SessionId, SessionProjectionBaseline>
    for (const session of sessions) {
      const snapshot = this.ctx.sessionProjections.snapshot(session)
      blocks[session.id] = {
        asOfSeq: snapshot.asOfSeq,
        // Every projection definition validates its value before snapshot publication.
        values: snapshot.values as SessionProjectionValues,
      }
    }
    return blocks
  }

  private onSessionEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'turn/end') this.pickedUp.delete(session.id)
    if (event.type === 'user/message') this.pickedUp.get(session.id)?.delete(event.data.id)
    if (event.type !== 'agent/inbox/spliced' && event.type !== 'turn/start') return
    const agent = this.ctx.agents.get(session.id)
    if (agent?.session !== session) return
    // One driver runs queued turns back to back, so its status does not change between them.
    if (event.type === 'turn/start') {
      this.shareLive(agent)
      return
    }
    const claimed = claimedMessageIds(agent, event.data)
    const items = queueItems(agent, event.data)
    if (claimed.length > 0) this.pickedUp.set(session.id, new Set([...this.pickedUp.get(session.id) ?? [], ...claimed]))
    this.broadcast({
      type: 'queue',
      sessionId: session.id,
      items: this.withPending(session.header.owner, session.id, items),
      ...claimed.length === 0 ? {} : { claimed },
    })
    this.shareLive(agent, items)
  }

  /** Publish an Agent's running state and queue to the account's other devices, clearing it once nothing is live. */
  private shareLive(agent: Agent, spliced?: readonly SessionQueuedItem[]): void {
    const owner = agent.session.header.owner
    const handoff = this.ctx.get('sessionHandoff')
    if (owner === undefined || handoff === undefined) return
    const items = spliced ?? queueItems(agent)
    const running = agent.status === 'running'
    const interactions = this.interactions.pendingFor(agent.id)
    const turn = running ? currentTurn(agent.session) : undefined
    // A turn that already took its input holds the rest back; one still starting may be about to take any of it.
    const behind = running && turnHasClaimed(agent.session)
    const queue = behind
      ? items.map(item => item.placement === 'queued' ? { ...item, waiting: true as const } : item)
      : items
    // Another device keeps showing these until their messages reach it.
    const claimed = [...this.pickedUp.get(agent.id) ?? []]
    const live = running || items.length > 0 || interactions.length > 0
      ? { running, queue, interactions, ...turn === undefined ? {} : { turn }, ...claimed.length === 0 ? {} : { claimed } }
      : undefined
    handoff.publishLive(owner, agent.id, live)
  }

  /** A queue followed by the messages any device sent that none has applied yet. */
  private withPending(
    owner: string | undefined, sessionId: SessionId, items: readonly SessionQueuedItem[], running?: boolean,
  ): readonly SessionQueuedItem[] {
    const pending = owner === undefined ? [] : this.ctx.get('sessionHandoff')?.pendingInputs(owner, sessionId) ?? []
    if (pending.length === 0) return items
    // Behind a running turn a queued message will not start before that turn ends; a steer joins that turn. With no
    // turn running, a message no device applied yet starts the next turn as soon as one takes it, so it is not shown as
    // queued: its sender shows it as sent, and every device shows it once that turn logs it.
    const turnRuns = running ?? this.ctx.agents.get(sessionId)?.status === 'running'
    if (!turnRuns) return items
    const queued = new Set(items.map(item => item.rpcId))
    // A message the running device is applying is not waiting behind its turn as far as this device can tell: it may
    // be the message that turn started with, and that device's own queue lists it when it does wait.
    const waiting = pending.filter(input => input.taken !== true && !queued.has(input.requestId as SessionRequestId))
    return [...items, ...waiting.map((input) => {
      const steering = input.steer === true
      return {
        id: input.requestId as MessageId,
        placement: steering ? 'steering' as const : 'queued' as const,
        rpcId: input.requestId as SessionRequestId,
        pending: true as const,
        author: input.author,
        ...input.resent === true ? { resent: true as const } : {},
        ...steering ? {} : { waiting: true as const },
        message: { id: input.requestId as MessageId, content: input.content as JsonValue[] },
      }
    })]
  }

  /** Show the waiting messages of a session again, beside whatever queue its running device has. */
  private onInputs(owner: string, sessionId: SessionId): void {
    const shared = this.ctx.get('sessionHandoff')?.liveOf(owner, sessionId)
    const agent = this.ctx.agents.get(sessionId)
    const live = remoteLive(shared)
    const liveHeader = agent?.session.header ?? this.ctx.sessions.get(sessionId)?.header
    const local = agent !== undefined && (agent.session.header.owner === owner || agent.session.header.project !== undefined)
      ? queueItems(agent)
      : []
    const header = (liveHeader ?? { id: sessionId, owner }) as SessionHeader
    this.broadcastFor(header, {
      type: 'queue', sessionId,
      items: shared === undefined
        ? this.withPending(owner, sessionId, local)
        : this.withPending(owner, sessionId, live.queue, live.running),
    })
  }

  /** Show what another device shares of a session it writes: its running state and queue. */
  private onRemoteLive(owner: string, sessionId: SessionId): void {
    const live = remoteLive(this.ctx.get('sessionHandoff')?.liveOf(owner, sessionId))
    const liveHeader = this.ctx.sessions.get(sessionId)?.header
    const header = (liveHeader ?? { id: sessionId, owner }) as SessionHeader
    const turn = remoteTurn(this.ctx.get('sessionHandoff')?.liveOf(owner, sessionId))
    this.broadcastFor(header, {
      type: 'queue', sessionId, items: this.withPending(owner, sessionId, live.queue, live.running),
      ...live.claimed.length === 0 ? {} : { claimed: live.claimed, ...turn === undefined ? {} : { turn } },
    })
    this.followEnd(owner, sessionId, live.running, turn)
    this.ctx.emit('api-session/status', sessionId, live.running || this.endsAwaited.has(sessionId))
    this.interactions.present(owner, sessionId, live.interactions)
    this.noticeLapse(owner, sessionId, live.running)
  }

  /**
   * Whether a turn another device finished still shows as running here because its end has not arrived in this Host's
   * copy of the log.
   * @param sessionId - the session.
   * @returns whether such an end is awaited.
   */
  awaitsEnd(sessionId: SessionId): boolean {
    return this.endsAwaited.has(sessionId)
  }

  /**
   * Keep a turn another device ran showing as running from the moment that device clears its running state until the
   * turn's end is in this Host's copy of the log. A device that stopped confirming its turn finished nothing, so its
   * turn is not waited for.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param running - whether the device publishes a running turn now.
   * @param turn - the turn it publishes, when it names one.
   */
  private followEnd(owner: string, sessionId: SessionId, running: boolean, turn: number | undefined): void {
    if (running) {
      this.dropAwaitedEnd(sessionId)
      if (turn !== undefined) this.turnsElsewhere.set(sessionId, Math.max(turn, this.turnsElsewhere.get(sessionId) ?? turn))
      return
    }
    const shown = this.turnsElsewhere.get(sessionId)
    this.turnsElsewhere.delete(sessionId)
    if (shown === undefined) return
    if (remoteRunning(this.ctx.get('sessionHandoff')?.lapsedLiveOf(owner, sessionId)?.live)) return
    this.dropAwaitedEnd(sessionId)
    const timer = setTimeout(() => { this.finishAwaitedEnd(sessionId) }, this.remoteTurnEndMs)
    this.endsAwaited.set(sessionId, { turn: shown, timer })
    void this.settleEnd(sessionId)
  }

  /** Stop waiting for a turn's end once this Host's copy of the log holds it. */
  private async settleEnd(sessionId: SessionId): Promise<void> {
    const awaited = this.endsAwaited.get(sessionId)
    if (awaited === undefined) return
    let ended: number | undefined
    try {
      using source = await this.ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
      ended = source.events.findLast(event => event.type === 'turn/end')?.data.turn
    } catch (error) {
      // The log could not be read now; the next import or the time limit settles the wait.
      this.ctx.logger.debug(`session control: reading the log of ${sessionId} for a turn end failed: ${String(error)}`)
      return
    }
    if (ended !== undefined && ended >= awaited.turn && this.endsAwaited.get(sessionId) === awaited) this.finishAwaitedEnd(sessionId)
  }

  /** Report a turn another device finished as no longer running. */
  private finishAwaitedEnd(sessionId: SessionId): void {
    if (!this.dropAwaitedEnd(sessionId)) return
    this.ctx.emit('api-session/status', sessionId, false)
  }

  private dropAwaitedEnd(sessionId: SessionId): boolean {
    const awaited = this.endsAwaited.get(sessionId)
    if (awaited === undefined) return false
    clearTimeout(awaited.timer)
    this.endsAwaited.delete(sessionId)
    return true
  }

  /**
   * Tell the clients when the device that ran a turn this Host showed stops confirming it mid-turn, such as a desktop
   * that fell asleep: no turn end arrives from it, so the turn would otherwise just stop.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param running - whether another device confirms a running turn of it now.
   */
  private noticeLapse(owner: string, sessionId: SessionId, running: boolean): void {
    if (running) {
      this.runningElsewhere.add(sessionId)
      return
    }
    if (!this.runningElsewhere.delete(sessionId)) return
    const lapsed = this.ctx.get('sessionHandoff')?.lapsedLiveOf(owner, sessionId)
    if (lapsed === undefined || !remoteRunning(lapsed.live)) return
    const notice: SessionInputNotice = {
      id: `lapsed:${sessionId}:${Date.now()}`, sessionId, reason: 'desktop-away', text: '', desktop: lapsed.runner.name,
    }
    this.ctx.emit('api-session/input-failed', sessionId, notice, owner)
  }

  private onJobsChanged(event: JobEvent): void {
    if (event.type === 'output') return
    const owner = event.job.owner
    if (owner !== undefined) {
      this.broadcast({ type: 'jobs', sessionId: owner, jobs: this.jobsFor(owner) })
      return
    }
    for (const session of this.ctx.sessions.list()) {
      this.broadcast({
        type: 'jobs',
        sessionId: session.id,
        jobs: this.jobsFor(session.id),
      })
    }
  }

  /** A session's jobs on every device of its account when the job controller shares them, else this Host's. */
  private jobsFor(sessionId: SessionId): SessionJob[] {
    const controller = this.ctx.get('jobController')
    if (controller !== undefined) return controller.visible(sessionId).map(jobView)
    const jobs = this.ctx.get('jobs')
    return jobs === undefined ? [] : jobs.list(sessionId).map(jobView)
  }

  /** Show the jobs another device shares for a session, which this Host's registry never announces. */
  private onSharedJobs(owner: string, sessionId: SessionId): void {
    const header = (this.ctx.sessions.get(sessionId)?.header ?? { id: sessionId, owner }) as SessionHeader
    this.broadcastFor(header, { type: 'jobs', sessionId, jobs: this.jobsFor(sessionId) })
  }

  private broadcast(frame: SessionControlFrame & { readonly sessionId: SessionId }): void {
    const header = this.ctx.sessions.get(frame.sessionId)?.header
    if (header !== undefined) this.broadcastFor(header, frame)
  }

  private broadcastFor(header: SessionHeader, frame: SessionControlFrame): void {
    for (const stream of this.streams) {
      if (callerMayAccessSession(this.ctx, header, stream.caller)) stream.push(frame)
    }
  }
}

class ControlQueue {
  /** @param caller - the user the stream was opened for; only their Sessions reach it. */
  constructor(readonly caller: User | undefined) {}

  private readonly buffer = new Deque<SessionControlFrame>()
  private wake: (() => void) | undefined
  private done = false

  push(frame: SessionControlFrame): void {
    if (this.done) return
    this.buffer.pushBack(frame)
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }

  end(): void {
    if (this.done) return
    this.done = true
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }

  async *iterate(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    const onAbort = (): void => { this.end() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (!this.done && !signal.aborted) {
        const frame = this.buffer.popFront()
        if (frame !== undefined) {
          yield frame
          continue
        }
        await new Promise<void>((resolve) => { this.wake = resolve })
      }
      while (this.buffer.size > 0 && !signal.aborted) yield this.buffer.popFront() as SessionControlFrame
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.end()
    }
  }
}

function queueItems(
  agent: Agent,
  splice?: SessionEventMap['agent/inbox/spliced'],
): SessionQueuedItem[] {
  const project = (target: 'next-turn' | 'next-step'): readonly UserMessage[] => {
    const messages = target === 'next-turn' ? agent.inbox.nextTurn : agent.inbox.nextStep
    return splice?.target === target
      ? messages.toSpliced(splice.start, splice.removedCount ?? 0, ...splice.inserted)
      : messages
  }
  return [
    ...project('next-turn').map(message => ({
      id: message.id,
      placement: 'queued' as const,
      ...promptOrigin(message),
      ...senderOf(message),
      message: { id: message.id, content: message.content as unknown as JsonValue[] },
    })),
    ...project('next-step').map(message => ({
      id: message.id,
      placement: message.source.kind === 'user' ? 'steering' as const : 'context' as const,
      ...promptOrigin(message),
      ...senderOf(message),
      message: { id: message.id, content: message.content as unknown as JsonValue[] },
    })),
  ]
}

/**
 * User-authored messages removed by a claim splice. Runs before the Inbox applies the splice, so the removed range is still readable.
 * @param agent - agent whose inbox the splice mutates.
 * @param splice - durable splice; a removal without `outcome` is a claim.
 * @returns claimed user message ids, empty for inserts and cancellations.
 */
function claimedMessageIds(agent: Agent, splice: SessionEventMap['agent/inbox/spliced']): MessageId[] {
  if (splice.outcome !== undefined || splice.removedCount === undefined) return []
  const messages = splice.target === 'next-turn' ? agent.inbox.nextTurn : agent.inbox.nextStep
  return messages
    .slice(splice.start, splice.start + splice.removedCount)
    .flatMap(message => message.source.kind === 'user' ? [message.id] : [])
}

/** Prompt-RPC identity and resend mark carried by a browser-submitted message's user source. */
/** The account a queued message names as its sender, as a spreadable queue-item field. */
function senderOf(message: UserMessage): Pick<SessionQueuedItem, 'sender'> {
  const sender = messageSender(message.source)
  return sender === undefined ? {} : { sender }
}

function promptOrigin(message: UserMessage): Pick<SessionQueuedItem, 'rpcId' | 'resent'> {
  const source = message.source
  if (source.kind !== 'user' || !('rpcId' in source)) return {}
  return source.resent === true ? { rpcId: source.rpcId, resent: true } : { rpcId: source.rpcId }
}

function jobView(job: JobView): SessionJob {
  return {
    id: job.id,
    kind: job.kind,
    label: job.label,
    status: job.status,
    ...(job.detail === undefined ? {} : { detail: job.detail }),
    startedAt: job.startedAt,
    ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
  }
}
