/**
 * Account sync provider for conversations: every device of an account lists, replays, and takes input for the
 * account's sessions. The device writing a session publishes its events as they commit; every other device
 * imports them and forwards the user's input for that session to the writing device (`ctx.sessionHandoff`).
 * @module @aeven/session-sync
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/sync'
import type {} from '@aeven/agent'
import type {} from '@aeven/identity-user'
import type { SessionEraseOrigin } from '@aeven/session-persistence'
import type {} from '@aeven/attachment'
import type {} from '@aeven/workspace'
import type {} from '@aeven/system-prompt'
import type {} from '@aeven/llm'
import type { SessionId } from '@aeven/session'
import { SessionHandoff, type DesktopModelGroup, type SessionClaim, type HandoffDevices, type HandoffPlacement, type SessionHandoffInput, type SessionPendingInput, type SessionRunner, type SharedSession, type SessionInputFailure } from '@aeven/session-handoff'
import { SessionMirror, type SessionSyncTuning } from './mirror.ts'

/** Provider configuration. */
export interface Config extends SessionSyncTuning {
  /**
   * Model routes, by provider id, whose models this device publishes for the account's always-on device, so a
   * conversation there can run on them here. A device that is always on itself publishes none.
   */
  publishedRoutes: string[]
}

/** Session handoff over each account's synced session index and inbox. */
export default class SessionSync extends SessionHandoff {
  static inject = ['sync', 'sessionPersistence']

  static Config: z<Config> = z.object({
    publishMs: z.natural().min(250).default(3_000),
    scanMs: z.natural().default(30_000),
    liveMs: z.natural().default(100),
    tailEvents: z.natural().default(2_000),
    batchBytes: z.natural().min(1_024).default(512 * 1024),
    publishConcurrency: z.natural().min(1).default(4),
    compressionQuality: z.natural().max(11).default(4),
    backfillDays: z.natural().default(0),
    pauseMs: z.natural().default(16),
    publishTimeoutMs: z.natural().min(1_000).default(120_000),
    outboxLimit: z.natural().min(1).default(200),
    runnerLease: z.object({ ttlMs: z.natural().min(1_000).default(30_000), renewMs: z.natural().min(1).default(10_000) }),
    inputGraceMs: z.natural().min(100).default(3_000),
    remoteFallbackMs: z.natural().min(100).default(10_000),
    presenceWindowMs: z.natural().min(1_000).default(150_000),
    inputExpiryMs: z.natural().min(1_000).default(60_000),
    attachmentWaitMs: z.natural().default(30_000),
    attachmentRetryMs: z.natural().min(10).default(500),
    attachmentRequestTtlMs: z.natural().min(1_000).default(30 * 86_400_000),
    importConcurrency: z.natural().min(1).default(4),
    withdrawErasures: z.array(z.string()).default([]),
    publishedRoutes: z.array(z.string()).default([]),
  })

  private readonly mirrors = new Map<string, SessionMirror>()
  /**
   * Erasures asked for here while an account's sync had not started, handed to its mirror once it does: erased session
   * → the session a move wrote it into, or undefined for a delete.
   */
  private readonly waitingErasures = new Map<string, Map<SessionId, SessionId | undefined>>()
  /** Each account's last seen sync state; `sync/status` also reports progress, so only a change to online reconnects. */
  private readonly states = new Map<string, string>()

  /**
   * @param ctx - Host context with sync and session persistence.
   * @param config - scan interval, live delay, batch size, and backfill window.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx)
    if (config.runnerLease === undefined || config.runnerLease.renewMs >= config.runnerLease.ttlMs) {
      throw new Error('session runner lease renewal must be shorter than its lifetime')
    }
    if (config.scanMs !== 0 && config.scanMs < config.publishMs) {
      throw new Error('session sync scanMs must be 0 or at least publishMs')
    }
    ctx.on('sync/status', (owner) => { this.track(owner) })
    ctx.on('llm/adapters-updated', () => {
      for (const owner of this.mirrors.keys()) void this.publishModels(owner)
    })
    ctx.on('sync/suspend', () => { for (const mirror of this.mirrors.values()) mirror.suspend() })
    ctx.on('sync/resume', () => { for (const mirror of this.mirrors.values()) mirror.resume() })
    ctx.on('sync/progress', (owner, progress) => {
      const current = this.mirrors.get(owner)?.progress()
      if (current !== undefined) Object.assign(progress, current)
    })
    ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      const owner = agent.session.header.owner
      const mirror = owner === undefined ? undefined : this.mirrors.get(owner)
      if (mirror !== undefined && owner !== undefined) {
        const claim = await mirror.claim(agent.id)
        if (!claim.claimed) {
          // The agent took these off its queue to start this step, so no log holds them as waiting any more.
          mirror.resend(agent.id, messages)
          return { kind: 'reject' }
        }
        await mirror.holdRunner(agent.id, true)
      }
      return next()
    }, { prepend: true })
    // A conversation replays attachments another device of the account stored; one this device never imported is
    // fetched from the account's sync before the read is retried: the account of the running turn, otherwise the
    // signed-in account a page or share reads for.
    ctx.on('attachment/missing', async (id, signal, next) => {
      const owner = ctx.get('agents')?.currentInitiator()?.session.header.owner ?? ctx.get('identityUsers')?.actingUser()?.id
      if (owner === undefined) return next()
      signal?.throwIfAborted()
      const fetched = await this.fetchAttachment(id, owner).catch((error: unknown) => {
        ctx.logger.warn(`session sync: fetching attachment ${id} failed: ${String(error)}`)
        return false
      })
      return fetched || next()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      const owner = agent.session.header.owner
      if (owner === undefined) return
      void this.holdRunner(owner, agent.id, status === 'running').catch((error: unknown) => {
        ctx.logger.warn(`session sync: runner ownership update failed: ${String(error)}`)
      })
    })
    // A running turn reaches the account's other devices as it streams, not at the next scan.
    ctx.on('session-persistence/append', (header, events) => {
      if (header.owner !== undefined) this.mirrors.get(header.owner)?.appended(header, events)
    })
    // An erased conversation is erased on every device of the account: an erasure asked for here is recorded for the
    // others, and one applied from another device only drops this device's sync state for it.
    ctx.on('session-persistence/erased', (header, _events, origin, replacedBy) => {
      if (header.owner !== undefined) this.erasedHere(header.owner, header.id, origin, replacedBy)
    })
    // A conversation moved to another workspace here publishes its new workspace to the account's other devices.
    ctx.on('workspace/changed', () => {
      for (const mirror of this.mirrors.values()) mirror.workspacesChanged()
    })
    // The account's documents started over under a new key; the next mirror publishes every conversation again.
    ctx.on('sync/reset', (owner) => {
      const stale = this.mirrors.get(owner)
      if (stale === undefined) return
      this.mirrors.delete(owner)
      void stale.dispose().then(() => { this.track(owner) }, (error: unknown) => {
        ctx.logger.warn(`session sync: stopping for an account failed: ${String(error)}`)
      })
    })
    // A shared conversation's turns can run on any of the account's devices; the model learns which one runs this turn.
    ctx.inject(['systemPrompt'], (scope) => {
      scope.systemPrompt.context({
        name: 'session-sync:device',
        order: scope.systemPrompt.getContextOrder('DEVICE'),
        text: ({ agent }) => {
          const owner = agent?.session.header.owner
          const mirror = owner === undefined ? undefined : this.mirrors.get(owner)
          return agent === undefined || mirror === undefined ? '' : mirror.deviceContext(agent.id)
        },
      })
    })
    ctx.effect(() => async () => {
      await Promise.all([...this.mirrors.values()].map(mirror => mirror.dispose()))
      this.mirrors.clear()
    }, 'session-sync.mirrors')
  }

  /**
   * Hand an erasure to the account's mirror, or keep one asked for here until the mirror starts.
   * @param owner - the account.
   * @param sessionId - the erased session.
   * @param origin - who asked for the erasure.
   * @param replacedBy - the session a move wrote the log into; absent for a delete.
   */
  private erasedHere(owner: string, sessionId: SessionId, origin: SessionEraseOrigin, replacedBy: SessionId | undefined): void {
    const mirror = this.mirrors.get(owner)
    if (mirror !== undefined) {
      mirror.erased(sessionId, origin, replacedBy)
      return
    }
    if (origin !== 'local') return
    const waiting = this.waitingErasures.get(owner) ?? new Map<SessionId, SessionId | undefined>()
    waiting.set(sessionId, replacedBy)
    this.waitingErasures.set(owner, waiting)
  }

  /**
   * Erase this device's copy of a session another device of the account erased or moved: a live agent stops first, as
   * when another device takes the session over, then the stored log is erased with origin `synced`.
   * @param owner - the account.
   * @param sessionId - the session.
   * @param replacedBy - the session a move wrote the log into; absent for a delete.
   */
  private async eraseSynced(owner: string, sessionId: SessionId, replacedBy: SessionId | undefined): Promise<void> {
    if (this.ctx.get('sessions')?.get(sessionId) !== undefined) await this.released(owner, sessionId)
    await this.ctx.sessionPersistence.erase(sessionId, 'synced', replacedBy)
  }

  private track(owner: string): void {
    const state = this.ctx.sync.status(owner).state
    const previous = this.states.get(owner)
    this.states.set(owner, state)
    const existing = this.mirrors.get(owner)
    if (existing !== undefined) {
      if (state === 'online' && previous !== 'online') existing.reconnected()
      return
    }
    if (state === 'disabled' || state === 'starting') return
    const mirror = new SessionMirror(
      owner, this.ctx.sync, this.ctx.sessionPersistence, this.config,
      (message) => { this.ctx.logger.warn(message) },
      () => this.ctx.get('attachments'), () => this.ctx.get('workspaceRegistry'),
      (sessionId, input) => this.deliver(owner, sessionId, input),
      (sessionId) => { this.liveChanged(owner, sessionId) },
      sessionId => this.released(owner, sessionId),
      () => { this.ctx.emit('session-handoff/catalog', owner) },
      () => { this.ctx.emit('sync/status', owner) },
      (sessionId) => { this.ctx.emit('session-handoff/imported', owner, sessionId) },
      (sessionId) => { this.ctx.emit('session-handoff/inputs', owner, sessionId) },
      (sessionId, replacedBy) => this.eraseSynced(owner, sessionId, replacedBy),
    )
    this.mirrors.set(owner, mirror)
    for (const [sessionId, replacedBy] of this.waitingErasures.get(owner) ?? []) mirror.erased(sessionId, 'local', replacedBy)
    this.waitingErasures.delete(owner)
    mirror.start().then(() => this.publishModels(owner), (error: unknown) => {
      this.ctx.logger.warn(`session sync: starting failed: ${String(error)}`)
    })
  }

  /**
   * Publish the models of the configured routes this device serves for one account's other devices.
   * @param owner - the account.
   */
  private async publishModels(owner: string): Promise<void> {
    const llm = this.ctx.get('llm')
    const mirror = this.mirrors.get(owner)
    if (this.config.publishedRoutes.length === 0 || llm === undefined || mirror === undefined) return
    const groups: DesktopModelGroup[] = []
    for (const provider of llm.listProviders()) {
      if (!this.config.publishedRoutes.includes(provider.id)) continue
      try {
        const models = await llm.listModels(provider.id)
        const listed = models.map(model => ({ id: model.id, name: model.name }))
        if (listed.length > 0) groups.push({ id: provider.id, name: provider.name, models: listed })
      } catch (error) {
        this.ctx.logger.warn(`session sync: listing the models of route ${provider.id} failed: ${String(error)}`)
      }
    }
    await mirror.publishModels(groups).catch((error: unknown) => {
      this.ctx.logger.warn(`session sync: publishing this device's models failed: ${String(error)}`)
    })
  }

  /** @inheritdoc */
  async claim(owner: string, sessionId: SessionId): Promise<SessionClaim> {
    return await this.mirrors.get(owner)?.claim(sessionId) ?? { claimed: true }
  }

  /** @inheritdoc */
  async holdRunner(owner: string, sessionId: SessionId, running: boolean): Promise<void> {
    const session = this.ctx.get('sessions')?.get(sessionId)
    if (!running && session !== undefined) await this.ctx.parallel('session/flush', session)
    await this.mirrors.get(owner)?.holdRunner(sessionId, running)
  }

  /** @inheritdoc */
  catalog(owner: string): readonly SharedSession[] {
    return this.mirrors.get(owner)?.catalog() ?? []
  }

  /** @inheritdoc */
  async fetch(owner: string, sessionId: SessionId, signal?: AbortSignal, current?: boolean): Promise<void> {
    await this.mirrors.get(owner)?.fetch(sessionId, signal, current)
  }

  /** @inheritdoc */
  shared(owner: string, sessionId: SessionId): boolean {
    return this.mirrors.get(owner)?.shared(sessionId) ?? false
  }

  /** @inheritdoc */
  runnerOf(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.mirrors.get(owner)?.runnerOf(sessionId)
  }

  /** @inheritdoc */
  override isErased(owner: string, sessionId: SessionId): boolean {
    return this.mirrors.get(owner)?.isErased(sessionId) ?? false
  }

  override turnElsewhere(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.mirrors.get(owner)?.turnElsewhere(sessionId)
  }

  /** @inheritdoc */
  placementOf(owner: string, sessionId: SessionId): HandoffPlacement | undefined {
    return this.mirrors.get(owner)?.placementOf(sessionId)
  }

  /** @inheritdoc */
  devicesOf(owner: string): HandoffDevices | undefined {
    return this.mirrors.get(owner)?.devicesView()
  }

  /** @inheritdoc */
  override inputFailures(owner: string): readonly SessionInputFailure[] {
    return this.mirrors.get(owner)?.inputFailures() ?? []
  }

  /** @inheritdoc */
  override pendingInputs(owner: string, sessionId?: SessionId): readonly SessionPendingInput[] {
    return this.mirrors.get(owner)?.pendingInputs(sessionId) ?? []
  }

  /** @inheritdoc */
  override dismissInputFailure(owner: string, id: string): void {
    this.mirrors.get(owner)?.dismissInputFailure(id)
  }

  /** @inheritdoc */
  async moveTo(owner: string, sessionId: SessionId, device: string): Promise<void> {
    const mirror = this.mirrors.get(owner)
    if (mirror === undefined) throw new Error('account sync has not started on this device')
    await mirror.moveTo(sessionId, device)
  }

  /** @inheritdoc */
  async endChange(owner: string, sessionId: SessionId): Promise<void> {
    await this.mirrors.get(owner)?.endChange(sessionId)
  }

  /** @inheritdoc */
  homeOf(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.mirrors.get(owner)?.homeOf(sessionId)
  }

  /** @inheritdoc */
  publishLive(owner: string, sessionId: SessionId, live: unknown): void {
    this.mirrors.get(owner)?.publishLive(sessionId, live)
  }

  /** @inheritdoc */
  liveOf(owner: string, sessionId: SessionId): unknown {
    return this.mirrors.get(owner)?.liveOf(sessionId)
  }

  /** @inheritdoc */
  lapsedLiveOf(owner: string, sessionId: SessionId): { readonly runner: SessionRunner; readonly live: unknown } | undefined {
    return this.mirrors.get(owner)?.lapsedLiveOf(sessionId)
  }

  /** @inheritdoc */
  override async fetchAttachment(attachmentId: string, owner: string): Promise<boolean> {
    return await this.mirrors.get(owner)?.fetchAttachment(attachmentId) ?? false
  }

  /** @inheritdoc */
  async forward(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void> {
    const mirror = this.mirrors.get(owner)
    if (mirror === undefined) throw new Error('account sync does not serve this account on this device')
    await mirror.forward(sessionId, input)
  }
}
