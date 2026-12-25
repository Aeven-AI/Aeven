/**
 * Account sync provider for conversations: every device of an account lists, replays, and takes input for the
 * account's sessions. The device writing a session publishes its events as they commit; every other device
 * imports them and forwards the user's input for that session to the writing device (`ctx.sessionHandoff`).
 *
 * A shared project's chats sync the same way in the project's scope, so every member's devices hold them: one more
 * mirror runs per project a member signed in here joined. Every Host event and every handoff call is routed by the
 * session's project before its owner, and a project chat's handoff events reach each member signed in here.
 * @module @aeven/session-sync
 */
import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '@aeven/atomic-write'
import { avnHomePath } from '@aeven/home-paths'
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
import type { SessionHeader, SessionId } from '@aeven/session'
import { SessionHandoff, type DesktopModelGroup, type SessionClaim, type HandoffDevices, type HandoffPlacement, type SessionHandoffInput, type SessionPendingInput, type SessionRunner, type SharedDeviceJobs, type SharedSession, type SessionInputFailure } from '@aeven/session-handoff'
import { SessionMirror, accountScope, recordUnsyncedClaim, type DeviceEntry, type MirrorScope, type SessionInputDelivery, type SessionSyncTuning } from './mirror.ts'

/** Provider configuration. */
export interface Config extends SessionSyncTuning {
  /**
   * Model routes, by provider id, whose models this device publishes for the account's always-on device, so a
   * conversation there can run on them here. A device that is always on itself publishes none.
   */
  publishedRoutes: string[]
  /**
   * File keeping the erasures and moves made here while their account does not sync on this device, until it does;
   * `session-sync/waiting-erasures.json` in the AVN home by default.
   */
  waitingErasuresFile?: string
}

/** One shared project's mirror on this device. */
interface ProjectMirror {
  /** The project's id, as session headers name it. */
  readonly id: string
  /** The project's sync scope. */
  readonly scope: string
  readonly mirror: SessionMirror
}

/** A scope whose mirror failed to start and starts again later. */
interface StartRetry {
  readonly timer: ReturnType<typeof setTimeout>
  /** Settles once the failed mirror closed. */
  readonly closed: Promise<void>
  /** The shared project's id, for a project's scope. */
  readonly project?: string | undefined
}

/** Where one mirror's events go: the accounts that see its sessions, and how an input it hands over is applied. */
interface Audience {
  /** @returns the accounts signed in here that see the mirror's sessions. */
  accounts(): readonly string[]
  /** Applies an input another device forwarded. */
  deliver: SessionInputDelivery
}

/**
 * Read the erasures an earlier process kept for accounts that did not sync.
 * @param file - the file {@link SessionSync} stores them in.
 * @param warn - reports a file that cannot be read.
 * @returns them by account or project; empty when the file is absent or unreadable, so conversations still sync.
 */
function readWaitingErasures(file: string, warn: (message: string) => void): Map<string, Map<SessionId, SessionId | undefined>> {
  let waiting: Record<string, Record<SessionId, SessionId | null>>
  try {
    waiting = JSON.parse(readFileSync(file, 'utf8')) as typeof waiting
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warn(`session sync: reading the erasures made while sync was off failed; the account's other devices may keep those conversations: ${String(error)}`)
    }
    return new Map()
  }
  return new Map(Object.entries(waiting).map(([key, sessions]) =>
    [key, new Map(Object.entries(sessions).map(([id, replacedBy]) => [id as SessionId, replacedBy ?? undefined]))]))
}

/** Session handoff over each account's, and each shared project's, synced session index and inbox. */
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
    waitingErasuresFile: z.string(),
  })

  /** Each account's mirror, by account. */
  private readonly mirrors = new Map<string, SessionMirror>()
  /** Each shared project's mirror, by project id. */
  private readonly projects = new Map<string, ProjectMirror>()
  /**
   * Erasures asked for here while a mirror had not started, handed to it once it does: by account, or by
   * `project:<id>` for a shared project's chats; erased session → the session a move wrote it into, or undefined for a
   * delete. Kept in {@link waitingErasuresFile} too, so one asked for while the account's sync is off outlasts this
   * process.
   */
  private readonly waitingErasures: Map<string, Map<SessionId, SessionId | undefined>>
  /** Where {@link waitingErasures} is stored. */
  private readonly waitingErasuresFile: string
  /** The last write of {@link waitingErasuresFile}, which the next one follows. */
  private storingErasures: Promise<void> = Promise.resolve()
  /** Each scope's last seen sync state; a status event also reports progress, so only a change to online reconnects. */
  private readonly states = new Map<string, string>()
  /** The scopes whose mirror failed to start, until the next attempt. */
  private readonly startRetries = new Map<string, StartRetry>()
  /** The last wait before another start of each scope's mirror, in milliseconds; dropped once one started. */
  private readonly startWaits = new Map<string, number>()
  /** The shared project, or none, of each session whose header this process saw; a known id without a value has none. */
  private readonly sessionProjects = new Map<SessionId, string | undefined>()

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
    this.waitingErasuresFile = config.waitingErasuresFile ?? avnHomePath('session-sync', 'waiting-erasures.json')
    this.waitingErasures = readWaitingErasures(this.waitingErasuresFile, (message) => { ctx.logger.warn(message) })
    ctx.on('sync/status', (owner) => { this.track(owner) })
    ctx.on('sync/project-status', (scope) => { this.trackProject(scope) })
    ctx.on('sync/project-reset', (scope) => { this.resetProject(scope) })
    ctx.on('sync/project-left', scope => this.leftProject(scope))
    // A member's device entry changed, such as its name or presence; the projects it syncs here list it so.
    ctx.on('sync/devices', (owner) => {
      for (const project of this.projectsOf(owner)) project.mirror.refreshDevice()
    })
    ctx.on('llm/adapters-updated', () => {
      for (const owner of this.mirrors.keys()) void this.publishModels(owner)
    })
    ctx.on('sync/suspend', () => { for (const mirror of this.allMirrors()) mirror.suspend() })
    ctx.on('sync/resume', () => { for (const mirror of this.allMirrors()) mirror.resume() })
    ctx.on('sync/progress', (owner, progress) => {
      const current = this.mirrors.get(owner)?.progress()
      if (current !== undefined) Object.assign(progress, current)
      for (const project of this.projectsOf(owner)) {
        const shared = project.mirror.progress()
        progress.sessionsPending += shared.sessionsPending
        progress.sessionsTotal += shared.sessionsTotal
      }
    })
    ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
      const mirror = this.mirrorOf(agent.session.header)
      if (mirror !== undefined) {
        await mirror.mayContinue(agent.id, signal)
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
    // A conversation replays attachments another device stored; one this device never imported is fetched from the
    // sync scope of the running turn's session, otherwise from the signed-in account's scopes a page or share reads for.
    ctx.on('attachment/missing', async (id, signal, next) => {
      const header = ctx.get('agents')?.currentInitiator()?.session.header
      const owner = header?.owner ?? ctx.get('identityUsers')?.actingUser()?.id
      const project = header?.project === undefined ? undefined : this.projects.get(header.project)?.mirror
      if (owner === undefined && project === undefined) return next()
      signal?.throwIfAborted()
      const fetching = project === undefined ? this.fetchAttachment(id, owner as string, signal) : project.fetchAttachment(id, signal)
      const fetched = await fetching
        .catch((error: unknown) => {
          ctx.logger.warn(`session sync: fetching attachment ${id} failed: ${String(error)}`)
          return false
        })
      return fetched || next()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      const mirror = this.mirrorOf(agent.session.header)
      if (mirror === undefined) return
      void this.holdOn(mirror, agent.id, status === 'running').catch((error: unknown) => {
        ctx.logger.warn(`session sync: runner ownership update failed: ${String(error)}`)
      })
    })
    // A running turn reaches the other devices as it streams, not at the next scan.
    ctx.on('session-persistence/append', (header, events) => {
      this.sessionProjects.set(header.id, header.project)
      this.mirrorOf(header)?.appended(header, events)
    })
    // An erased conversation is erased on every device of the account, or of the project's members: an erasure asked
    // for here is recorded for the others, and one applied from another device only drops this device's sync state.
    ctx.on('session-persistence/erased', (header, _events, origin, replacedBy) => {
      this.erasedHere(header, origin, replacedBy)
    })
    // A conversation moved to another workspace here publishes its new workspace to the account's other devices, and
    // a project's chats held back for a linked workspace import once one is here.
    ctx.on('workspace/changed', () => {
      for (const mirror of this.allMirrors()) mirror.workspacesChanged()
    })
    ctx.on('workspace/sharing', () => {
      for (const mirror of this.allMirrors()) mirror.workspacesChanged()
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
          const mirror = agent === undefined ? undefined : this.mirrorOf(agent.session.header)
          return agent === undefined || mirror === undefined ? '' : mirror.deviceContext(agent.id)
        },
      })
    })
    ctx.effect(() => async () => {
      await Promise.all(this.allMirrors().map(mirror => mirror.dispose()))
      this.mirrors.clear()
      this.projects.clear()
      // A start that failed meanwhile finds its mirror gone and is not retried.
      const retries = [...this.startRetries.values()]
      for (const { timer } of retries) clearTimeout(timer)
      this.startRetries.clear()
      await Promise.all(retries.map(retry => retry.closed))
      await this.storingErasures
    }, 'session-sync.mirrors')
  }

  /** Store {@link waitingErasures} as it stands. */
  private storeWaitingErasures(): void {
    const waiting = Object.fromEntries([...this.waitingErasures].map(([key, sessions]) =>
      [key, Object.fromEntries([...sessions].map(([id, replacedBy]) => [id, replacedBy ?? null]))]))
    this.storingErasures = this.storingErasures
      .then(() => writeFileAtomic(this.waitingErasuresFile, `${JSON.stringify(waiting)}\n`, { mode: 0o600, dirMode: 0o700 }))
      .catch((error: unknown) => {
        this.ctx.logger.warn(`session sync: storing an erasure made while sync is off failed; it reaches the account's other devices only if sync starts before Æven quits: ${String(error)}`)
      })
  }

  /** @returns every running mirror: the accounts' and the shared projects'. */
  private allMirrors(): SessionMirror[] {
    return [...this.mirrors.values(), ...[...this.projects.values()].map(project => project.mirror)]
  }

  /**
   * @param owner - an account.
   * @returns the mirrors of the shared projects the account syncs on this device.
   */
  private projectsOf(owner: string): ProjectMirror[] {
    return [...this.projects.values()].filter(project => this.ctx.sync.projectMembers(project.id).has(owner))
  }

  /**
   * @param projectId - a shared project.
   * @returns the member accounts that sync it on this device.
   */
  private membersOf(projectId: string): string[] {
    return [...this.ctx.sync.projectMembers(projectId)]
  }

  /**
   * The mirror serving a session: its shared project's, else its owner's account mirror.
   * @param header - the session's header.
   * @returns the mirror, or undefined while none serves the session on this device.
   */
  private mirrorOf(header: { readonly owner?: string | undefined; readonly project?: string | undefined }): SessionMirror | undefined {
    if (header.project !== undefined) return this.projects.get(header.project)?.mirror
    return header.owner === undefined ? undefined : this.mirrors.get(header.owner)
  }

  /**
   * The mirror a handoff call for a session goes to, as far as this process knows the session's project without
   * reading its log: from a live session, a header it saw committed, or a project index that lists it. Callers name
   * the account acting for them, which for a project chat need not be the account that created it.
   * @param owner - the account the caller acts for.
   * @param sessionId - the session.
   * @returns the mirror, or undefined while none serves the session on this device.
   */
  private route(owner: string, sessionId: SessionId): SessionMirror | undefined {
    const live = this.ctx.get('sessions')?.get(sessionId)?.header
    if (live !== undefined) return this.mirrorOf({ owner, project: live.project })
    if (this.sessionProjects.has(sessionId)) return this.mirrorOf({ owner, project: this.sessionProjects.get(sessionId) })
    for (const project of this.projects.values()) if (project.mirror.shared(sessionId)) return project.mirror
    return this.mirrors.get(owner)
  }

  /**
   * {@link route}, reading the stored header of a session whose project this process does not know yet.
   * @param owner - the account the caller acts for.
   * @param sessionId - the session.
   * @returns the mirror, or undefined while none serves the session on this device.
   */
  private async routeStored(owner: string, sessionId: SessionId): Promise<SessionMirror | undefined> {
    const known = this.ctx.get('sessions')?.get(sessionId) !== undefined || this.sessionProjects.has(sessionId)
      || [...this.projects.values()].some(project => project.mirror.shared(sessionId))
    if (!known) {
      const header = (await this.ctx.sessionPersistence.snapshot(sessionId))?.header
      if (header !== undefined) this.sessionProjects.set(sessionId, header.project)
    }
    return this.route(owner, sessionId)
  }

  /**
   * Whether this Host may delete a shared project's chat for every member: the caller acting now must manage the
   * project; an erasure no caller asked for, such as the Trash expiring, needs a member signed in here who manages it.
   * @param header - the chat's header.
   * @returns whether the erasure is recorded for every member.
   */
  private mayEraseShared(header: SessionHeader): boolean {
    const identity = this.ctx.get('identityUsers')
    if (identity === undefined || header.project === undefined) return true
    const caller = identity.actingUser()
    if (caller !== undefined) return identity.mayManage(header, caller)
    return this.membersOf(header.project).some(member => identity.mayManage(header, { id: member }))
  }

  /**
   * Hand an erasure to the session's mirror, or keep one asked for here until the mirror starts. Deleting a shared
   * project's chat for every member takes its owner or an admin; anyone else's erasure stays on this device.
   * @param header - the erased session's header.
   * @param origin - who asked for the erasure.
   * @param replacedBy - the session a move wrote the log into; absent for a delete.
   */
  private erasedHere(header: SessionHeader, origin: SessionEraseOrigin, replacedBy: SessionId | undefined): void {
    const key = header.project === undefined ? header.owner : `project:${header.project}`
    if (key === undefined) return
    let recorded = origin
    if (origin === 'local' && header.project !== undefined && !this.mayEraseShared(header)) {
      recorded = 'synced'
      this.ctx.logger.warn(`session sync: ${header.id} is erased on this device only: deleting a shared project's chat for every member takes its owner or an admin`)
    }
    const mirror = this.mirrorOf(header)
    if (mirror !== undefined) {
      mirror.erased(header.id, recorded, replacedBy)
      return
    }
    if (recorded !== 'local') return
    const waiting = this.waitingErasures.get(key) ?? new Map<SessionId, SessionId | undefined>()
    waiting.set(header.id, replacedBy)
    this.waitingErasures.set(key, waiting)
    this.storeWaitingErasures()
  }

  /**
   * Erase this device's copy of a session another device erased or moved: a live agent stops first, as when another
   * device takes the session over, then the stored log is erased with origin `synced`.
   * @param release - stops the session's live agent here.
   * @param sessionId - the session.
   * @param replacedBy - the session a move wrote the log into; absent for a delete.
   */
  private async eraseSynced(release: () => Promise<void>, sessionId: SessionId, replacedBy: SessionId | undefined): Promise<void> {
    if (this.ctx.get('sessions')?.get(sessionId) !== undefined) await release()
    await this.ctx.sessionPersistence.erase(sessionId, 'synced', replacedBy)
  }

  /**
   * Tell each account that sees a project chat that another device took it over; the first stops the live agent.
   * @param projectId - the project.
   * @param sessionId - the chat.
   */
  private async releasedForMembers(projectId: string, sessionId: SessionId): Promise<void> {
    for (const member of this.membersOf(projectId)) await this.released(member, sessionId)
  }

  /**
   * Build a mirror whose events reach an audience.
   * @param owner - the sync scope.
   * @param audience - the accounts that see its sessions, and how inputs apply.
   * @param release - stops a session's live agent here before its log becomes a copy.
   * @param scope - the sessions it serves.
   * @returns the mirror, not started.
   */
  private createMirror(
    owner: string, audience: Audience, release: (sessionId: SessionId) => Promise<void>, scope: MirrorScope,
  ): SessionMirror {
    const each = (emit: (account: string) => void): void => { for (const account of audience.accounts()) emit(account) }
    return new SessionMirror(
      owner, this.ctx.sync, this.ctx.sessionPersistence, this.config,
      (message) => { this.ctx.logger.warn(message) },
      () => this.ctx.get('attachments'), () => this.ctx.get('workspaceRegistry'),
      audience.deliver,
      (sessionId) => { each((account) => { this.liveChanged(account, sessionId) }) },
      release,
      () => { each((account) => { this.ctx.emit('session-handoff/catalog', account) }) },
      () => { each((account) => { this.ctx.emit('sync/status', account) }) },
      (sessionId) => { each((account) => { this.ctx.emit('session-handoff/imported', account, sessionId) }) },
      (sessionId) => { each((account) => { this.ctx.emit('session-handoff/inputs', account, sessionId) }) },
      (sessionId, replacedBy) => this.eraseSynced(() => release(sessionId), sessionId, replacedBy),
      scope,
      {
        changed: (sessionId) => { each((account) => { this.jobsChanged(account, sessionId) }) },
        // A request acts once, so one account it reaches takes it.
        requested: (sessionId, request) => {
          const account = audience.accounts()[0]
          if (account !== undefined) this.jobRequested(account, sessionId, request)
        },
      },
    )
  }

  /**
   * Start a mirror and hand it the erasures that waited for it.
   * @param mirror - the mirror.
   * @param key - its key in {@link waitingErasures}.
   * @returns when it started.
   */
  private startMirror(mirror: SessionMirror, key: string): Promise<void> {
    for (const [sessionId, replacedBy] of this.waitingErasures.get(key) ?? []) mirror.erased(sessionId, 'local', replacedBy)
    // The mirror keeps them in the account's own store from here.
    if (this.waitingErasures.delete(key)) this.storeWaitingErasures()
    return mirror.start()
  }

  /**
   * Start another mirror for a scope whose mirror failed to start, after {@link SessionSyncTuning.publishMs} and then
   * twice the last wait. Until then no mirror serves the scope, as while its sync is off, so its sessions stay usable.
   * @param scope - the account or the project's sync scope.
   * @param mirror - the failed mirror, already out of the map that served it.
   * @param start - starts another one.
   * @param project - the shared project's id, for a project's scope.
   */
  private retryStart(scope: string, mirror: SessionMirror, start: () => void, project?: string): void {
    const last = this.startWaits.get(scope)
    const wait = last === undefined ? this.config.publishMs : last * 2
    this.startWaits.set(scope, wait)
    const closed = mirror.dispose().catch((error: unknown) => {
      this.ctx.logger.warn(`session sync: closing a mirror that did not start failed: ${String(error)}`)
    })
    const timer = setTimeout(() => {
      this.startRetries.delete(scope)
      start()
    }, wait)
    this.startRetries.set(scope, { timer, closed, project })
  }

  /**
   * Whether a scope still waits to start its mirror again; a connection that came back ends the wait.
   * @param scope - the account or the project's sync scope.
   * @param cameOnline - whether the scope just came online.
   */
  private awaitsStart(scope: string, cameOnline: boolean): boolean {
    const retry = this.startRetries.get(scope)
    if (retry === undefined) return false
    if (!cameOnline) return true
    clearTimeout(retry.timer)
    this.startRetries.delete(scope)
    return false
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
    if (this.awaitsStart(owner, state === 'online' && previous !== 'online')) return
    const mirror = this.createMirror(owner, {
      accounts: () => [owner],
      deliver: (sessionId, input) => this.deliver(owner, sessionId, input),
    }, sessionId => this.released(owner, sessionId), accountScope(owner))
    this.mirrors.set(owner, mirror)
    this.startMirror(mirror, owner).then(async () => {
      this.startWaits.delete(owner)
      // The projects this account syncs here list this device under its account device entry, read from this mirror.
      for (const project of this.projectsOf(owner)) project.mirror.refreshDevice()
      await this.publishModels(owner)
    }, (error: unknown) => {
      this.ctx.logger.warn(`session sync: starting failed: ${String(error)}`)
      if (this.mirrors.get(owner) !== mirror) return
      this.mirrors.delete(owner)
      this.retryStart(owner, mirror, () => { this.track(owner) })
    })
  }

  /**
   * Start, or reconnect, the mirror of a shared project's scope once a member signed in here joined it and the scope
   * holds the project key.
   * @param scope - the project's sync scope.
   */
  private trackProject(scope: string): void {
    const state = this.ctx.sync.status(scope).state
    const previous = this.states.get(scope)
    this.states.set(scope, state)
    const existing = [...this.projects.values()].find(project => project.scope === scope)
    if (existing !== undefined) {
      if (state === 'online' && previous !== 'online') existing.mirror.reconnected()
      existing.mirror.refreshDevice()
      return
    }
    if (state === 'disabled' || state === 'starting') return
    if (this.awaitsStart(scope, state === 'online' && previous !== 'online')) return
    const projectId = this.ctx.sync.projectOf(scope)
    if (projectId === undefined) return
    const members = (): ReadonlySet<string> => this.ctx.sync.projectMembers(projectId)
    const mirror = this.createMirror(scope, {
      accounts: () => this.membersOf(projectId),
      // The input runs as the member who sent it, who must be signed in here.
      deliver: (sessionId, input, member) => {
        if (member === undefined || !members().has(member)) {
          return Promise.reject(new Error('the member who sent this input is not signed in on this device'))
        }
        return this.deliver(member, sessionId, input)
      },
    }, sessionId => this.releasedForMembers(projectId, sessionId), {
      belongs: header => header.project === projectId,
      project: {
        id: projectId,
        signedIn: member => members().has(member),
        workspace: owner => this.linkedWorkspace(projectId, owner),
        device: () => this.projectDevice(projectId),
        // A member's credentials stay in the member's account scope, under the project's entry key.
        credentials: {
          keep: (member, key, values) => this.mirrors.get(member)?.holdCredentials(`${projectId}:${key}`, values) === true,
          read: (member, key) => this.mirrors.get(member)?.heldCredentials(`${projectId}:${key}`),
          prune: (keys) => {
            const keep = new Set([...keys].map(key => `${projectId}:${key}`))
            for (const member of members()) this.mirrors.get(member)?.pruneCredentials(`${projectId}:`, keep)
          },
        },
      },
    })
    this.projects.set(projectId, { id: projectId, scope, mirror })
    this.startMirror(mirror, `project:${projectId}`).then(() => { this.startWaits.delete(scope) }, (error: unknown) => {
      this.ctx.logger.warn(`session sync: starting a shared project's sync failed: ${String(error)}`)
      if (this.projects.get(projectId)?.mirror !== mirror) return
      this.projects.delete(projectId)
      this.retryStart(scope, mirror, () => { this.trackProject(scope) }, projectId)
    })
  }

  /**
   * @param scope - a project's sync scope.
   * @returns the project's mirror, while one runs.
   */
  private projectByScope(scope: string): ProjectMirror | undefined {
    return [...this.projects.values()].find(project => project.scope === scope)
  }

  /**
   * A project's documents started over under a new key: its next mirror publishes every chat again.
   * @param scope - the project's sync scope.
   */
  private resetProject(scope: string): void {
    const stale = this.projectByScope(scope)
    if (stale === undefined) return
    this.projects.delete(stale.id)
    this.states.delete(scope)
    void stale.mirror.dispose().then(() => { this.trackProject(scope) }, (error: unknown) => {
      this.ctx.logger.warn(`session sync: stopping for a shared project failed: ${String(error)}`)
    })
  }

  /**
   * The last member signed in here left a project: its mirror stops, and this device erases its copies of the
   * project's chats, which no account here may open any more.
   * @param scope - the project's sync scope.
   */
  private async leftProject(scope: string): Promise<void> {
    const left = this.projectByScope(scope)
    const retry = this.startRetries.get(scope)
    const projectId = left?.id ?? retry?.project
    if (projectId === undefined) return
    clearTimeout(retry?.timer)
    this.startRetries.delete(scope)
    this.startWaits.delete(scope)
    this.projects.delete(projectId)
    this.states.delete(scope)
    if (this.waitingErasures.delete(`project:${projectId}`)) this.storeWaitingErasures()
    try {
      await (left === undefined ? retry?.closed : left.mirror.dispose())
      for (const { header } of await this.ctx.sessionPersistence.listSnapshots()) {
        if (header.project !== projectId) continue
        const owner = header.owner
        await this.eraseSynced(() => owner === undefined ? Promise.resolve() : this.released(owner, header.id), header.id, undefined)
      }
    } catch (error) {
      // The scope stops syncing either way; a chat left behind here is one no member here may reach.
      this.ctx.logger.warn(`session sync: erasing a left project's chats failed: ${String(error)}`)
    }
  }

  /**
   * The workspace on this device linked to a shared project, as `workspace/shared-project` names it, owned by a
   * member who syncs the project here; a project chat is filed there. The chat's creator's own linked workspace comes
   * first, so the chat counts as that account's wherever a workspace's account decides, such as deleting it.
   * @param projectId - the project.
   * @param owner - the account that created the chat, when one is asked about.
   * @returns its shared workspace name, or undefined while no workspace here is linked to the project.
   */
  private linkedWorkspace(projectId: string, owner?: string): string | undefined {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined) return undefined
    const members = this.ctx.sync.projectMembers(projectId)
    const linked = registry.list().filter(workspace => workspace.owner !== undefined && members.has(workspace.owner)
      && this.ctx.bail('workspace/shared-project', workspace.id) === projectId)
    return (linked.find(workspace => owner !== undefined && workspace.owner === owner) ?? linked[0])?.id
  }

  /**
   * This device's entry in a shared project's devices document: the name, presence, and always-on mark of the first
   * member account whose device entry is known here, and each member's account device id.
   * @param projectId - the project.
   * @returns the entry, or undefined while no member signed in here has a device id.
   */
  private projectDevice(projectId: string): DeviceEntry | undefined {
    const accounts: Record<string, string> = {}
    let own: DeviceEntry | undefined
    for (const member of this.membersOf(projectId)) {
      const device = this.ctx.sync.status(member).device
      if (device === undefined) continue
      accounts[member] = device
      own ??= this.mirrors.get(member)?.ownDevice()
    }
    if (Object.keys(accounts).length === 0) return undefined
    return {
      name: own?.name ?? '',
      ...own?.alwaysOn === true ? { alwaysOn: true } : {},
      ...own?.seenAt === undefined ? {} : { seenAt: own.seenAt },
      ...own?.offline === true ? { offline: true } : {},
      accounts,
    }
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
    let mirror = await this.routeStored(owner, sessionId)
    if (mirror === undefined && !this.mirrors.has(owner)) {
      // An account that syncs here gets its mirror before this plugin hears its first status.
      this.track(owner)
      mirror = this.route(owner, sessionId)
    }
    if (mirror !== undefined) return await mirror.claim(sessionId)
    // No mirror runs for the account while its sync is off here or its key is locked on this device, as a passkey
    // account's is until its passkey unlocks it. Its copy becomes writable here, and its turns reach the account's
    // other devices once a mirror runs. A shared project's chat stays a copy: other members may continue it meanwhile.
    const header = (await this.ctx.sessionPersistence.snapshot(sessionId))?.header
    if (header?.replica !== true || header.project !== undefined || header.owner !== owner) return { claimed: true }
    await this.ctx.sessionPersistence.setReplica(sessionId, false)
    await recordUnsyncedClaim(this.ctx.sync, this.ctx.sessionPersistence, owner, sessionId).catch((error: unknown) => {
      this.ctx.logger.warn(`session sync: recording that ${sessionId} continues here while the account does not sync failed; if another device continues it meanwhile, the turns run here are dropped without being asked again: ${String(error)}`)
    })
    return { claimed: true }
  }

  /** @inheritdoc */
  async holdRunner(owner: string, sessionId: SessionId, running: boolean): Promise<void> {
    const mirror = await this.routeStored(owner, sessionId)
    if (mirror !== undefined) await this.holdOn(mirror, sessionId, running)
  }

  /**
   * Report a running turn to a mirror; a finished one is flushed first, so its last events publish.
   * @param mirror - the session's mirror.
   * @param sessionId - the session.
   * @param running - whether a turn runs here.
   */
  private async holdOn(mirror: SessionMirror, sessionId: SessionId, running: boolean): Promise<void> {
    const session = this.ctx.get('sessions')?.get(sessionId)
    if (!running && session !== undefined) await this.ctx.parallel('session/flush', session)
    await mirror.holdRunner(sessionId, running)
  }

  /** @inheritdoc */
  catalog(owner: string): readonly SharedSession[] {
    const own = this.mirrors.get(owner)?.catalog() ?? []
    const shared = this.projectsOf(owner).flatMap(project => project.mirror.catalog())
    return shared.length === 0 ? own : [...own, ...shared]
  }

  /** @inheritdoc */
  async fetch(owner: string, sessionId: SessionId, signal?: AbortSignal, current?: boolean): Promise<void> {
    await (await this.routeStored(owner, sessionId))?.fetch(sessionId, signal, current)
  }

  /** @inheritdoc */
  shared(owner: string, sessionId: SessionId): boolean {
    return this.route(owner, sessionId)?.shared(sessionId) ?? false
  }

  /** @inheritdoc */
  runnerOf(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.route(owner, sessionId)?.runnerOf(sessionId)
  }

  /** @inheritdoc */
  runElsewhere(owner: string): ReadonlySet<SessionId> {
    const own = this.mirrors.get(owner)
    const mirrors = [...own === undefined ? [] : [own], ...[...this.projects.values()].map(project => project.mirror)]
    const published = new Set(mirrors.flatMap(mirror => mirror.publishedLive()))
    return new Set([...published].filter(sessionId => this.runnerOf(owner, sessionId) !== undefined))
  }

  /** @inheritdoc */
  override isErased(owner: string, sessionId: SessionId): boolean {
    return this.route(owner, sessionId)?.isErased(sessionId) ?? false
  }

  /** @inheritdoc */
  override movedTo(owner: string, sessionId: SessionId): SessionId | undefined {
    // A move made while the account's mirror had not started waits here; a shared project's chat never moves.
    const waiting = this.waitingErasures.get(owner)?.get(sessionId)
    if (waiting !== undefined) return this.movedTo(owner, waiting) ?? waiting
    return this.route(owner, sessionId)?.movedTo(sessionId)
  }

  override turnElsewhere(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.route(owner, sessionId)?.turnElsewhere(sessionId)
  }

  /** @inheritdoc */
  placementOf(owner: string, sessionId: SessionId): HandoffPlacement | undefined {
    return this.route(owner, sessionId)?.placementOf(sessionId)
  }

  /** @inheritdoc */
  devicesOf(owner: string): HandoffDevices | undefined {
    return this.mirrors.get(owner)?.devicesView()
  }

  /** @inheritdoc */
  override inputFailures(owner: string): readonly SessionInputFailure[] {
    const own = this.mirrors.get(owner)?.inputFailures() ?? []
    const shared = this.projectsOf(owner).flatMap(project => project.mirror.inputFailures(owner))
    return shared.length === 0 ? own : [...own, ...shared]
  }

  /** @inheritdoc */
  override pendingInputs(owner: string, sessionId?: SessionId): readonly SessionPendingInput[] {
    if (sessionId !== undefined) return this.route(owner, sessionId)?.pendingInputs(sessionId) ?? []
    const own = this.mirrors.get(owner)?.pendingInputs() ?? []
    const shared = this.projectsOf(owner).flatMap(project => project.mirror.pendingInputs())
    return shared.length === 0 ? own : [...own, ...shared]
  }

  /** @inheritdoc */
  override dismissInputFailure(owner: string, id: string): void {
    this.mirrors.get(owner)?.dismissInputFailure(id)
    for (const project of this.projectsOf(owner)) project.mirror.dismissInputFailure(id)
  }

  /** @inheritdoc */
  async moveTo(owner: string, sessionId: SessionId, device: string): Promise<void> {
    const mirror = await this.routeStored(owner, sessionId)
    if (mirror === undefined) throw new Error('account sync has not started on this device')
    // A member's desktop is named by its id in the member's account; a shared project lists it under another id.
    await mirror.moveTo(sessionId, mirror.scopedDevice(device, owner))
  }

  /** @inheritdoc */
  override publishesRoute(provider: string): boolean {
    return this.config.publishedRoutes.includes(provider)
      && this.ctx.get('llm')?.listProviders().some(entry => entry.id === provider) === true
  }

  /** @inheritdoc */
  async endChange(owner: string, sessionId: SessionId): Promise<void> {
    await (await this.routeStored(owner, sessionId))?.endChange(sessionId)
  }

  /** @inheritdoc */
  homeOf(owner: string, sessionId: SessionId): SessionRunner | undefined {
    return this.route(owner, sessionId)?.homeOf(sessionId, owner)
  }

  /** @inheritdoc */
  publishLive(owner: string, sessionId: SessionId, live: unknown): void {
    this.route(owner, sessionId)?.publishLive(sessionId, live)
  }

  /** @inheritdoc */
  liveOf(owner: string, sessionId: SessionId): unknown {
    return this.route(owner, sessionId)?.liveOf(sessionId)
  }

  /** @inheritdoc */
  lapsedLiveOf(owner: string, sessionId: SessionId): { readonly runner: SessionRunner; readonly live: unknown } | undefined {
    return this.route(owner, sessionId)?.lapsedLiveOf(sessionId)
  }

  /** @inheritdoc */
  override publishJobs(owner: string, sessionId: SessionId, jobs: unknown): void {
    this.route(owner, sessionId)?.publishJobs(sessionId, jobs)
  }

  /** @inheritdoc */
  override jobsOf(owner: string, sessionId: SessionId): readonly SharedDeviceJobs[] {
    return this.route(owner, sessionId)?.jobsOf(sessionId) ?? []
  }

  /** @inheritdoc */
  override requestJob(owner: string, sessionId: SessionId, device: string, request: unknown): void {
    this.route(owner, sessionId)?.requestJob(sessionId, device, request)
  }

  /** @inheritdoc */
  override async fetchAttachment(attachmentId: string, owner: string, signal?: AbortSignal): Promise<boolean> {
    const own = this.mirrors.get(owner)
    const scopes = [...own === undefined ? [] : [own], ...this.projectsOf(owner).map(project => project.mirror)]
    // Every scope asks and waits at once, so the wait is one scope's at most; the first scope that holds it ends the rest.
    const done = new AbortController()
    const stop = signal === undefined ? done.signal : AbortSignal.any([signal, done.signal])
    const found = scopes.map(mirror => mirror.fetchAttachment(attachmentId, stop).then((held) => {
      if (held) done.abort()
      return held
    }))
    try {
      const settled = await Promise.allSettled(found)
      if (settled.some(result => result.status === 'fulfilled' && result.value)) return true
      const failed = settled.find(result => result.status === 'rejected')
      if (failed !== undefined) throw failed.reason
      return false
    } finally {
      done.abort()
    }
  }

  /** @inheritdoc */
  async forward(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void> {
    const mirror = await this.routeStored(owner, sessionId)
    if (mirror === undefined) throw new Error('account sync does not serve this account on this device')
    await mirror.forward(sessionId, input, owner)
  }
}
