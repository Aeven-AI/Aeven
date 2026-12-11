/** Agent activation, composition, and model-selection policy owned by API Session. */

import { mkdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@aeven/agent'
import type {
  Agent, AgentHandle, AgentOptions, AgentSetup, ModelSelection as AgentModelSelection, ModelSelectionRef,
} from '@aeven/agent'
import type {} from '@aeven/agent-default-model'
import type {} from '@aeven/agent-presets'
import type { User } from '@aeven/identity-user'
import { ReasoningEffortId } from '@aeven/llm'
import { readableFrom, type Session, type SessionEvent, type SessionHeader, type SessionId } from '@aeven/session'
import type { SessionInspection } from '@aeven/session-persistence'
import { SessionQueryError, type SessionObservation } from '@aeven/session-query'
import { RemoteError } from '@aeven/typert-protocol'
import type {} from '@aeven/typert-registry'
import { servedDefault } from './catalog.ts'
import type { ModelSelection } from './types.ts'

/**
 * A Session that is absent from persistence, or that the caller may not read: both answer `session/not-found`, on
 * the wire as on HTTP routes, so a caller cannot tell which.
 */
export class ApiSessionNotFound extends RemoteError<'session/not-found'> {
  /** @param sessionId - the Session that was asked for. */
  constructor(sessionId: SessionId) {
    super('session/not-found', `session "${sessionId}" not found`, { sessionId })
  }
}

/** Session identity whose lifecycle belongs to subagent routing. */
export class ApiSessionSubagentOwnership extends Error {
  /** @param sessionId - identity reserved to subagent routing. */
  constructor(readonly sessionId: SessionId) {
    super(`session "${sessionId}" is a subagent session; use subagent delivery`)
  }
}

/** Explicit-id creation attempted to adopt a Session another account owns. */
export class ApiSessionForeign extends Error {
  /** @param sessionId - identity another account owns. */
  constructor(readonly sessionId: SessionId) {
    super(`session "${sessionId}" not found`)
  }
}

/** Explicit-id creation attempted to adopt a Session under another cwd. */
export class ApiSessionCwdConflict extends Error {
  constructor(
    readonly sessionId: SessionId,
    readonly requestedCwd: string | undefined,
    readonly existingCwd: string | undefined,
  ) {
    super(
      existingCwd === undefined
        ? `session "${sessionId}" records no cwd, so it cannot be adopted for "${String(requestedCwd)}"`
        : `session "${sessionId}" belongs to "${existingCwd}", not "${String(requestedCwd)}"`,
    )
  }
}

/** Explicit-id creation attempted to adopt a Session under another preset. */
export class ApiSessionPresetConflict extends Error {
  constructor(
    readonly sessionId: SessionId,
    readonly requestedPreset: string,
    readonly existingPreset: string | undefined,
  ) {
    super(
      existingPreset === undefined
        ? `session "${sessionId}" records no agent preset and cannot be adopted under "${requestedPreset}"`
        : `session "${sessionId}" runs agent preset "${existingPreset}", not "${requestedPreset}"`,
    )
  }
}

/** Failures produced while resolving one ordinary Session identity to its live Agent. */
export type ApiSessionAgentError = RemoteError<'session/not-found' | 'session/agent-busy' | 'gateway/internal'>

/** Result of resolving one ordinary Session identity to its live Agent. */
export type ApiSessionAgentResult =
  | { readonly agent: Agent }
  | { readonly error: ApiSessionAgentError }

type InstalledSelection = ModelSelectionRef & {
  current: AgentModelSelection
  consume(provider: string, model: string, reasoningEffort: string | undefined): boolean
}

/**
 * Whether a caller may reach a Session, to read it or drive it: its owner may, every member of a shared project may
 * reach the project's Sessions (`IdentityUsers.mayReach`), and with no identity authority mounted every caller may.
 * @param ctx - Host context carrying the identity seam.
 * @param header - the Session's durable header.
 * @param caller - the caller captured at admission; defaults to the acting user.
 * @returns true when the caller may.
 */
export function callerMayAccessSession(
  ctx: Context,
  header: { readonly owner?: string | undefined; readonly project?: string | undefined },
  caller: User | undefined = ctx.get('identityUsers')?.actingUser(),
): boolean {
  return ctx.get('identityUsers')?.mayReach(header, caller) ?? true
}

/**
 * The first event a caller may read of a Session: a shared project's chat that hides its earlier history from members
 * who joined later starts such a member at their join (`IdentityUsers.historyStart`), every other reader at the start.
 * @param ctx - Host context carrying the identity seam.
 * @param header - the Session's durable header.
 * @param events - the Session's whole log, oldest first.
 * @param caller - the caller captured at admission; defaults to the acting user.
 * @returns the seq of the first event the caller may read.
 */
export function callerReadableFrom(
  ctx: Context,
  header: { readonly owner?: string | undefined; readonly project?: string | undefined },
  events: readonly SessionEvent[],
  caller: User | undefined = ctx.get('identityUsers')?.actingUser(),
): number {
  return readableFrom(events, ctx.get('identityUsers')?.historyStart(header, caller))
}

/**
 * Test whether generic Session routing must leave an identity to subagent routing.
 * @param ctx - Host context carrying the Agent ownership registry.
 * @param session - attached or live Session whose ownership is tested.
 * @param agent - live Agent when one exists for the Session.
 * @returns whether subagent routing owns the Session identity.
 */
export function hasApiSessionSubagentOwner(
  ctx: Context,
  session: Pick<Session, 'header'>,
  agent: Agent | undefined,
): boolean {
  if (session.header.origin === 'subagent') return true
  const parentId = session.header.parentSession
  if (parentId === undefined || agent === undefined) return false
  const parent = ctx.agents.get(parentId)
  return parent !== undefined && ctx.agents.isOwnedBy(agent.id, parent)
}

/**
 * Build the stable caller-facing subagent ownership rejection.
 * @param sessionId - Session identity owned by subagent routing.
 * @returns a stable Session-domain failure.
 */
export function apiSessionSubagentOwnershipError(sessionId: SessionId): ApiSessionAgentError {
  return new RemoteError(
    'session/agent-busy',
    `session "${sessionId}" is owned by subagent routing`,
    { reason: 'use subagent delivery for this child session' },
  )
}

/**
 * Inspect one cold Session without repairing, resuming, or publishing it.
 * @param ctx - Host context carrying Session persistence.
 * @param sessionId - durable Session identity.
 * @param signal - optional cancellation for persistence reads.
 * @returns the persisted header and complete event prefix.
 */
export async function inspectApiSession(
  ctx: Context,
  sessionId: SessionId,
  signal?: AbortSignal,
): Promise<SessionInspection> {
  try {
    using observation = await ctx.sessionQuery.observeSession(sessionId, {
      ...(signal === undefined ? {} : { signal }),
      projectionMode: 'none',
    })
    // No cwd check: a Session in a workspace with no directory legitimately
    // records none, and inspection is keyed by identity.
    return {
      meta: observation.header,
      inheritedEventCount: observation.inheritedEventCount,
      events: [...observation.events],
    }
  } catch (error: unknown) {
    if (error instanceof SessionQueryError
      && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new ApiSessionNotFound(sessionId)
    }
    throw error
  }
}

/** Owns every operation that may create, resume, or configure a Web Agent. */
export class ApiSessionAgentController {
  private readonly resumes = new Map<SessionId, Promise<Agent>>()
  private readonly creations = new Map<SessionId, Promise<Agent>>()
  /** Disposers of the Agents this controller created or resumed. */
  private readonly handles = new Map<SessionId, AgentHandle>()
  private readonly selections = new WeakMap<Agent, InstalledSelection>()
  private readonly imageAdmissionChains = new WeakMap<Agent, Promise<void>>()

  /** @param ctx - Host context carrying Agent, model, persistence, and Typert services. */
  constructor(private readonly ctx: Context) {
    ctx.typert.lookups.configure('agent', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent
    })
    ctx.typert.lookups.configure('session', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent.session
    })
    ctx.typert.contexts.configureHost('agent', async (sessionId: SessionId) => {
      const found = await this.resolveAgent(sessionId)
      if ('error' in found) throw found.error
      return found.agent.ctx
    })
  }

  /**
   * Resolve or resume one ordinary Session, deduplicating concurrent resumes.
   * @param sessionId - ordinary Session identity.
   * @returns the live Agent or a stable Session-domain failure.
   */
  async resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.resolve(sessionId)
  }

  /**
   * Resolve one ordinary Session from an already-retained exact observation.
   * @param observation - Host-owned observation whose preparation stays pinned through setup.
   * @returns the live Agent or a stable Session-domain failure.
   */
  async resolveObservedAgent(observation: SessionObservation): Promise<ApiSessionAgentResult> {
    return this.resolve(observation.header.id, observation)
  }

  /**
   * Resolve one Session for the acting caller. A Session the caller may not reach
   * answers exactly as an absent one does, so a caller cannot learn which
   * identities exist.
   */
  private async resolve(sessionId: SessionId, observation?: SessionObservation): Promise<ApiSessionAgentResult> {
    const caller = this.ctx.get('identityUsers')?.actingUser()
    const found = await this.resolveAny(sessionId, observation)
    if ('error' in found || callerMayAccessSession(this.ctx, found.agent.session.header, caller)) return found
    return { error: new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId }) }
  }

  /**
   * Whether the acting caller may reach a Session, to read it or drive it.
   * @param header - the Session's durable header.
   * @returns true when the caller may, or nothing is authenticated.
   */
  callerMayAccess(header: Pick<SessionHeader, 'owner' | 'project'>): boolean {
    return callerMayAccessSession(this.ctx, header)
  }

  /**
   * Whether the acting caller may manage a Session: delete, trash, or restore it, remove another person's message,
   * or set who reads its history. A shared project's Session is managed by the project's owner or an admin.
   * @param header - the Session's durable header.
   * @returns true when the caller may, or nothing is authenticated.
   */
  callerMayManage(header: Pick<SessionHeader, 'owner' | 'project'>): boolean {
    const identity = this.ctx.get('identityUsers')
    return identity?.mayManage(header, identity.actingUser()) ?? true
  }

  private async resolveAny(
    sessionId: SessionId,
    observation?: SessionObservation,
  ): Promise<ApiSessionAgentResult> {
    const live = this.liveAgent(sessionId)
    if (live !== undefined) return live
    const attached = this.ctx.sessions.get(sessionId)
    if (attached !== undefined && hasApiSessionSubagentOwner(this.ctx, attached, undefined)) {
      return { error: apiSessionSubagentOwnershipError(sessionId) }
    }

    let resume = this.resumes.get(sessionId)
    if (resume === undefined) {
      resume = this.resume(sessionId, observation).finally(() => { this.resumes.delete(sessionId) })
      this.resumes.set(sessionId, resume)
    }
    try {
      return { agent: await resume }
    } catch (error: unknown) {
      const { SessionPersistenceBusyError, SessionPersistenceReadOnlyError } = await import('@aeven/session-persistence')
      if (error instanceof SessionPersistenceBusyError || error instanceof SessionPersistenceReadOnlyError) {
        return { error: new RemoteError('session/agent-busy', error.message, { reason: error.message }) }
      }
      if (error instanceof ApiSessionNotFound) return { error }
      if (error instanceof ApiSessionSubagentOwnership) {
        return { error: apiSessionSubagentOwnershipError(error.sessionId) }
      }
      const raced = this.liveAgent(sessionId)
      if (raced !== undefined) return raced
      const racedSession = this.ctx.sessions.get(sessionId)
      if (racedSession !== undefined && hasApiSessionSubagentOwner(this.ctx, racedSession, undefined)) {
        return { error: apiSessionSubagentOwnershipError(sessionId) }
      }
      return {
        error: new RemoteError(
          'gateway/internal',
          `resume failed for session "${sessionId}": ${String(error)}`,
          {},
        ),
      }
    }
  }

  /**
   * Resolve one requested identity, creating or resuming it once.
   * @param sessionId - requested Session identity.
   * @param cwd - directory the Session must own, or `undefined` when its workspace has none.
   * @param checkPersistedIdentity - whether to inspect a cold identity before creation.
   * @param presetId - optional Agent preset the Session must own.
   * @param project - shared project whose members share a Session this call creates.
   * @returns the matching live ordinary Agent.
   */
  async ensureSession(
    sessionId: SessionId,
    cwd: string | undefined,
    checkPersistedIdentity: boolean,
    presetId?: string,
    project?: string,
  ): Promise<Agent> {
    let creation = this.creations.get(sessionId)
    if (creation === undefined) {
      creation = this.createOrAdopt(sessionId, cwd, checkPersistedIdentity, presetId, project)
        .catch((error: unknown) => {
          if (error instanceof ApiSessionForeign) throw error
          const live = this.ctx.agents.get(sessionId)
          if (live !== undefined) {
            if (hasApiSessionSubagentOwner(this.ctx, live.session, live)) {
              throw new ApiSessionSubagentOwnership(sessionId)
            }
            return live
          }
          const attached = this.ctx.sessions.get(sessionId)
          if (attached !== undefined && hasApiSessionSubagentOwner(this.ctx, attached, undefined)) {
            throw new ApiSessionSubagentOwnership(sessionId)
          }
          throw error
        })
        .finally(() => { this.creations.delete(sessionId) })
      this.creations.set(sessionId, creation)
    }
    const agent = await creation
    if (!this.callerMayAccess(agent.session.header)) throw new ApiSessionForeign(sessionId)
    if (hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    if (presetId !== undefined) {
      this.assertPresetUnchanged(sessionId, presetId, this.presetForSession(agent.session))
    }
    if (agent.session.header.cwd !== cwd) {
      throw new ApiSessionCwdConflict(sessionId, cwd, agent.session.header.cwd)
    }
    return agent
  }

  /**
   * Install or return the Session-local model selection used by prompt assembly.
   * @param agent - live Agent that owns the selection.
   * @returns the installed mutable selection reference.
   */
  selectionFor(agent: Agent): InstalledSelection {
    const installed = this.selections.get(agent)
    if (installed !== undefined) return installed
    const projectionState = this.ctx.sessionProjections.stateOf(agent.session, 'modelSelection')
    if (projectionState === undefined) {
      throw new Error('api-session: required modelSelection projection is not registered')
    }
    let picked = projectionState.pending === null
      ? undefined
      : agentModelSelection(projectionState.pending)
    const ctx = this.ctx
    const selection: InstalledSelection = {
      get current(): AgentModelSelection {
        if (picked !== undefined) return picked
        const loggedHeader = agent.session.requestHeader()
        if (loggedHeader === undefined) return servedDefault(ctx, agent.session.header.owner)
        const logged = loggedHeader.config
        return {
          provider: logged.provider,
          model: logged.model,
          // An effort the adapter defaulted is not a conversation choice: restoring
          // it as one would make an unchanged default read as a request change.
          ...(logged.reasoningEffort === undefined
            || loggedHeader.adapterDefaults?.reasoningEffort === true
            ? {}
            : { reasoningEffort: logged.reasoningEffort }),
        }
      },
      set current(next: AgentModelSelection) {
        picked = next
      },
      consume(provider: string, model: string, reasoningEffort: string | undefined): boolean {
        if (picked?.provider !== provider
          || picked.model !== model
          || picked.reasoningEffort !== reasoningEffort) return false
        picked = undefined
        return true
      },
      assembled: undefined,
    }
    installModelSelection(agent.ctx, selection)
    this.selections.set(agent, selection)
    return selection
  }

  /**
   * Commit and cache one validated selection for the next prompt assembly.
   * @param agent - live Agent that owns the selection.
   * @param selection - validated selection to record and apply.
   */
  selectForNextRequest(agent: Agent, selection: AgentModelSelection): void {
    agent.session.append('model/selection', selection)
    this.selectionFor(agent).current = selection
  }

  /**
   * Let a matching durable request header retire the execution cache.
   * @param agent - live Agent whose request was recorded.
   * @param provider - provider route used by the request.
   * @param model - provider-owned model used by the request.
   * @param reasoningEffort - adapter-owned effort used by the request.
   * @returns whether the pending selection was consumed.
   */
  consumeSelection(
    agent: Agent,
    provider: string,
    model: string,
    reasoningEffort: string | undefined,
  ): boolean {
    return this.selections.get(agent)?.consume(provider, model, reasoningEffort) ?? false
  }

  /**
   * Read the current Agent preset from the Session projection.
   * @param session - live Session whose projection state is available.
   * @returns the current preset, or undefined when the capability is absent.
   */
  presetForSession(session: Session): string | undefined {
    return this.ctx.sessionProjections.stateOf(session, 'agentPreset') ?? undefined
  }

  /**
   * Serialize image admission and model selection for one Agent.
   * @param agent - live Agent that owns the serialization chain.
   * @param operation - asynchronous operation admitted after prior work settles.
   * @returns the operation result or rejection.
   */
  serializeImageAdmission<Value>(agent: Agent, operation: () => Promise<Value>): Promise<Value> {
    const result = (this.imageAdmissionChains.get(agent) ?? Promise.resolve()).then(operation)
    this.imageAdmissionChains.set(agent, result.then(() => undefined, () => undefined))
    return result
  }

  /**
   * Resolve the preset id and pre-publication Agent setup for a create or resume.
   * @param presetId - requested preset or the configured default when omitted.
   * @returns the resolved preset identity and Agent setup callback.
   */
  async composeAgent(presetId: string | undefined): Promise<{
    readonly agentPreset?: string
    readonly setup: AgentSetup
  }> {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined) return { setup: (agentCtx) => { this.installSelection(agentCtx) } }
    const resolvedId = (await presets.resolve(presetId)).id
    return {
      agentPreset: resolvedId,
      setup: async (agentCtx) => {
        this.installSelection(agentCtx)
        await presets.mount(agentCtx, resolvedId)
      },
    }
  }

  private liveAgent(sessionId: SessionId): ApiSessionAgentResult | undefined {
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined) return undefined
    return hasApiSessionSubagentOwner(this.ctx, agent.session, agent)
      ? { error: apiSessionSubagentOwnershipError(sessionId) }
      : { agent }
  }

  private async resume(sessionId: SessionId, supplied?: SessionObservation): Promise<Agent> {
    if (supplied !== undefined) return this.resumeObserved(sessionId, supplied)
    try {
      using observation = await this.ctx.sessionQuery.observeSession(sessionId)
      return await this.resumeObserved(sessionId, observation)
    } catch (error: unknown) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new ApiSessionNotFound(sessionId)
      }
      throw error
    }
  }

  private async resumeObserved(
    sessionId: SessionId,
    observation: SessionObservation,
  ): Promise<Agent> {
    // A stored header with no cwd is a Session in a workspace that has no
    // directory, which is an ordinary Session now: the id is the identity, and
    // the absent cwd is a fact about where it lives rather than a reason to
    // treat it as missing.
    // Another account's Session is never resumed on this caller's behalf.
    if (observation.header.id !== sessionId || !this.callerMayAccess(observation.header)) {
      throw new ApiSessionNotFound(sessionId)
    }
    if (hasApiSessionSubagentOwner(this.ctx, { header: observation.header }, undefined)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    const composition = await this.composeAgent(this.presetForObservation(observation))
    const published = this.ctx.sessions.get(sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (published !== undefined && hasApiSessionSubagentOwner(this.ctx, published, live)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    return this.own(await this.ctx.agents.resume({
      resumeSessionId: sessionId,
      agentOptions: await this.agentOptions(),
      setup: composition.setup,
    }))
  }

  /**
   * @param sessionId - requested Session identity.
   * @param cwd - directory the Session must own, or `undefined` for a Session
   *   whose workspace has no directory binding.
   * @param checkPersistedIdentity - whether to inspect a cold identity before creation.
   * @param presetId - optional Agent preset the Session must own.
   * @param project - shared project whose members share a Session this call creates.
   * @returns the matching live ordinary Agent.
   */
  private async createOrAdopt(
    sessionId: SessionId,
    cwd: string | undefined,
    checkPersistedIdentity: boolean,
    presetId: string | undefined,
    project: string | undefined,
  ): Promise<Agent> {
    const attached = this.ctx.sessions.get(sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (attached !== undefined && hasApiSessionSubagentOwner(this.ctx, attached, live)) {
      throw new ApiSessionSubagentOwnership(sessionId)
    }
    // Adopting an identity another account owns would hand that caller its Session.
    if (attached !== undefined && !this.callerMayAccess(attached.header)) throw new ApiSessionForeign(sessionId)
    if (live !== undefined) return live

    if (checkPersistedIdentity) {
      try {
        using observation = await this.ctx.sessionQuery.observeSession(sessionId)
        if (!this.callerMayAccess(observation.header)) throw new ApiSessionForeign(sessionId)
        if (hasApiSessionSubagentOwner(this.ctx, { header: observation.header }, undefined)) {
          throw new ApiSessionSubagentOwnership(sessionId)
        }
        if (observation.header.cwd !== cwd) {
          throw new ApiSessionCwdConflict(sessionId, cwd, observation.header.cwd)
        }
        const storedPreset = this.presetForObservation(observation)
        this.assertPresetUnchanged(sessionId, presetId, storedPreset)
        const composition = await this.composeAgent(storedPreset)
        return this.own(await this.ctx.agents.resume({
          resumeSessionId: sessionId,
          agentOptions: await this.agentOptions(),
          setup: composition.setup,
        }))
      } catch (error: unknown) {
        if (!(error instanceof SessionQueryError)
          || error.code !== 'SESSION_QUERY_SESSION_NOT_FOUND') throw error
      }
      // A chat another device published that is not stored here yet keeps its id: creating under it would write a
      // second, unrelated log that sync then treats as the same conversation.
      const caller = this.ctx.get('identityUsers')?.actingUser()?.id
      const published = caller === undefined
        ? undefined
        : this.ctx.get('sessionHandoff')?.catalog(caller).find(entry => entry.header.id === sessionId)
      if (published !== undefined) throw new ApiSessionCwdConflict(sessionId, cwd, published.header.cwd)
    }

    // A Session whose workspace has no directory has nothing to materialize:
    // creating a directory for it would invent exactly the machine-local fact
    // the workspace is defined by not having.
    if (cwd !== undefined) {
      try {
        await mkdir(cwd, { recursive: true })
      } catch (error: unknown) {
        throw new Error(`failed to ensure project directory "${cwd}": ${String(error)}`, { cause: error })
      }
    }
    const composition = await this.composeAgent(presetId)
    // The signed-in caller of the creating request owns the session and its per-user state.
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    return this.own(await this.ctx.agents.create({
      sessionId,
      agentOptions: await this.agentOptions(),
      meta: {
        ...cwd === undefined ? {} : { cwd },
        ...(composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset }),
        ...owner === undefined ? {} : { owner },
        ...project === undefined ? {} : { project },
      },
      setup: composition.setup,
    }))
  }

  /**
   * Retain the disposer of an Agent this controller created or resumed.
   * @param handle - the Agent and its disposer.
   * @returns the Agent.
   */
  own(handle: AgentHandle): Agent {
    this.handles.set(handle.agent.id, handle)
    return handle.agent
  }

  /**
   * Stop one idle Agent this controller owns and remove its Session from the store.
   * @param sessionId - Session whose Agent to stop.
   * @throws when the Session is live under an Agent this controller does not own.
   */
  async release(sessionId: SessionId): Promise<void> {
    const handle = this.handles.get(sessionId)
    if (handle === undefined) {
      if (this.ctx.sessions.get(sessionId) !== undefined) {
        throw new Error(`session "${sessionId}" is live under an owner other than the Session Controller`)
      }
      return
    }
    this.handles.delete(sessionId)
    // The conversation continues elsewhere, so what waits in the queue was not cancelled by anyone.
    await handle.dispose({ keepInbox: true })
  }

  /** The acting account's default model, read for it before the agent starts. */
  private async agentOptions(): Promise<AgentOptions> {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner !== undefined && this.ctx.get('settings')?.accountSections === true) {
      await this.ctx.agentDefaultModel.prepare(owner)
    }
    await this.ctx.llm.prepareAccount()
    const { provider, model } = servedDefault(this.ctx, owner)
    return { provider, model }
  }

  private installSelection(agentCtx: Context): void {
    const agent = agentCtx.agent
    if (agent === undefined) throw new Error('api-session: Agent setup has no scoped Agent')
    this.selectionFor(agent)
  }

  /**
   * Read the current Agent preset from an all-projections observation.
   * @param observation - exact Session observation carrying its projection snapshot.
   * @returns the current preset, or undefined when the capability is absent.
   */
  presetForObservation(observation: SessionObservation): string | undefined {
    if (observation.projections === undefined) {
      throw new Error('api-session: Agent activation requires a projected Session observation')
    }
    return observation.projections.values.agentPreset ?? undefined
  }

  private assertPresetUnchanged(
    sessionId: SessionId,
    requested: string | undefined,
    existing: string | undefined,
  ): void {
    if (requested === undefined || requested === existing) return
    throw new ApiSessionPresetConflict(sessionId, requested, existing)
  }
}

function agentModelSelection(selection: ModelSelection): AgentModelSelection {
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: ReasoningEffortId(selection.reasoningEffort) }),
  }
}
