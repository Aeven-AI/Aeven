/** Session Remote owner: cold reads, explicit Agent commands, and live control state. */

import { createHash } from 'node:crypto'
import type { Agent } from '@aeven/agent'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { createUserMessage, errorChain, messageSender } from '@aeven/llm'
import type { ReasoningEffortId } from '@aeven/llm'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  canOpenNativePath, nativeFileApplications, openNativeFileApplication, openNativePath, revealNativePath,
} from '@aeven/native-command'
import { readableEvents, type Session, type SessionId } from '@aeven/session'
import type { SessionInspection } from '@aeven/session-persistence'
import type { SessionObservation } from '@aeven/session-query'
import { Remote, RemoteError, TypertRemoteService } from '@aeven/typert-protocol'
import {
  ApiSessionAgentController,
  ApiSessionNotFound,
  callerMayAccessSession,
  inspectApiSession,
  type ApiSessionAgentResult,
} from './agent.ts'
import { SessionCommandController, groupCopies, withRanThereNotes, withSenderNotes, withoutFormerMembers } from './commands.ts'
import { SessionControlController } from './control.ts'
import { DefaultApplications } from './default-applications.ts'
import { SessionHistoryController } from './history.ts'
import { SessionFileReferences } from './file-references.ts'
import { SessionMediaReferences } from './media-references.ts'
import { registerFileReadRoute, registerFileUploadRoutes, registerImageReadRoute } from './file-uploads.ts'
import { credentialRef } from '@aeven/credentials'
import type {} from '@aeven/credentials'
import { ApiSessionList, reachOf } from './list.ts'
import { buildModelCatalog, withDesktopModels } from './catalog.ts'
import {
  buildImageModelCatalog, buildVideoModelCatalog, type ImageModelCatalog, type VideoModelCatalog,
} from './image-catalog.ts'
import { installModelSelectionProjection } from './model-selection-projection.ts'
import { SessionSkillCatalog } from './skill-catalog.ts'
import type {
  SessionDismissInputRequest,
  ModelCatalog,
  ModelSelection,
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionEditRequest,
  SessionEditValue,
  SessionHistoryRequest,
  SessionHistoryValue,
  SessionRemoveMessageRequest,
  SessionRemoveMessageValue,
  SessionShareHistoryRequest,
  SessionAccessRequest,
  SessionAccessValue,
  SessionRetryRequest,
  SessionRetryValue,
  SessionGoalRequest,
  SessionGoalValue,
  SessionCommandRequest,
  SessionCommandValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionOpening,
  SessionContinueOnRequest,
  SessionContinueOnValue,
  SessionForkRequest,
  SessionForkValue,
  SessionPlacementRequest,
  SessionPlacementValue,
  SessionMoveRequest,
  SessionMoveValue,
  SessionDeleteRequest,
  SessionDeleteValue,
  SessionRestoreValue,
  SessionTrashRequest,
  SessionTrashValue,
  SessionListRequest,
  SessionListValue,
  SessionOpenWorkspacePathRequest,
  SessionOpenWorkspacePathValue,
  SessionWorkspacePathApplication,
  SessionPage,
  SessionPageRequest,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionSearchRequest,
  SessionSearchValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from './types.ts'

export type * from './types.ts'
export { ApiSessionNotFound } from './agent.ts'
export { SessionFileReferences } from './file-references.ts'
export { SessionSkillCatalog } from './skill-catalog.ts'
export { FILE_READ_PATH, FILE_UPLOAD_PATH } from './file-uploads.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host Session business API and Remote namespace owner. */
    sessionController: SessionController
  }
}

/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Permit fingerprint-only image reads; shared hosted deployments require a session instead. */
  readonly directImageReads?: boolean
  /**
   * Serve `/api/file`, which reads any absolute path the composed filesystem lets the Host read (default true). A
   * Host serving several accounts turns it off; their readers reach files through the Session-scoped
   * `/api/workspace-file` route instead.
   */
  readonly pathReads?: boolean
  /**
   * How long an approval or question nobody answered on the device running the turn waits for another device of
   * the account to answer, in milliseconds.
   */
  readonly remoteAnswerMs?: number
  /**
   * Pause before an approval or question no client took is offered to the clients again, in milliseconds, so a
   * window that connects or reloads while it is pending still receives it.
   */
  readonly interactionRetryMs?: number
  /**
   * How long a turn another device of the account finished keeps showing as running while the turn's end has not
   * arrived in this Host's copy of the log, in milliseconds. That device clears its running state at once and its
   * events follow; past this time the turn shows as stopped.
   */
  readonly remoteTurnEndMs?: number
}

/** Host integrations replaceable by direct unit tests. */
export interface SessionControllerInternals {
  /** Native default-application handoff. */
  readonly openPath?: (path: string, signal: AbortSignal) => Promise<void>
  /** Native handoff availability probe. */
  readonly canOpenPath?: () => boolean
  /** Native file-handler discovery. */
  readonly fileApplications?: typeof nativeFileApplications
  /** Native handoff to one registered file handler. */
  readonly openFileApplication?: typeof openNativeFileApplication
  /** Native file-manager navigation. */
  readonly revealPath?: (path: string, signal: AbortSignal) => Promise<void>
}

/** Host service backing the generated `ctx.remote.session` namespace. */
export class SessionController extends TypertRemoteService {
  static inject = [
    'agentDefaultModel',
    'agents',
    'attachments',
    'llm',
    'sessions',
    'sessionProjections',
    'sessionQuery',
    'typert',
    'workspaceRegistry',
  ]

  static Config: z<Config> = z.object({
    nativeOpen: z.boolean(),
    directImageReads: z.boolean().default(true),
    pathReads: z.boolean().default(true),
    remoteAnswerMs: z.natural().default(600_000),
    interactionRetryMs: z.natural().min(100).default(2_000),
    remoteTurnEndMs: z.natural().default(15_000),
  })

  private readonly agents: ApiSessionAgentController
  private readonly commands: SessionCommandController
  private readonly controlState: SessionControlController
  private readonly history: SessionHistoryController
  private readonly listState: ApiSessionList
  private readonly openPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly canOpenPath: () => boolean
  private readonly fileApplications: typeof nativeFileApplications
  private readonly openFileApplication: typeof openNativeFileApplication
  private readonly revealPath: (path: string, signal: AbortSignal) => Promise<void>
  private readonly defaultApplications: DefaultApplications
  private readonly promotions = new Set<Promise<void>>()
  /** Sessions whose local agent stops because another device of the account continues them; they stay listed. */
  private readonly releasing = new Set<SessionId>()
  /** Live Sessions whose first turn or member message this Host has announced to every reader of the list. */
  private readonly engaged = new WeakSet<Session>()
  /** Imported sessions whose list entry is being rebuilt, mapped to whether another append arrived meanwhile. */
  private readonly refreshing = new Map<SessionId, boolean>()
  /** Accounts whose catalog emission waits for the next turn of the event loop. */
  private readonly catalogPending = new Map<string, ReturnType<typeof setImmediate>>()
  /** Per account, the catalog entries last emitted, serialized, so an unchanged entry is not emitted again. */
  private readonly catalogSent = new Map<string, Map<SessionId, string>>()

  /**
   * @param ctx - Host context containing the Session capability assembly.
   * @param config - cold-list observation policy.
   */
  constructor(ctx: Context, config: Config, internals: SessionControllerInternals = {}) {
    super(ctx, 'sessionController', { namespace: 'session' })
    installModelSelectionProjection(ctx)
    this.agents = new ApiSessionAgentController(ctx)
    this.commands = new SessionCommandController(ctx, this.agents, process.cwd())
    this.controlState = new SessionControlController(
      ctx, config.remoteAnswerMs ?? 600_000, config.interactionRetryMs ?? 2_000, config.remoteTurnEndMs ?? 15_000,
    )
    // Registered before history so reverse-order teardown closes every
    // follower before waiting for already-admitted promotions.
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.promotions])
    }, 'session-controller.promotions')
    this.history = new SessionHistoryController(ctx, (observation) => { this.promote(observation) })
    this.listState = new ApiSessionList(ctx, sessionId => this.controlState.awaitsEnd(sessionId))
    this.openPath = internals.openPath ?? openNativePath
    this.canOpenPath = internals.canOpenPath
      ?? (() => config.nativeOpen ?? (internals.openPath !== undefined || canOpenNativePath()))
    this.fileApplications = internals.fileApplications ?? nativeFileApplications
    this.openFileApplication = internals.openFileApplication ?? openNativeFileApplication
    this.revealPath = internals.revealPath ?? revealNativePath
    this.defaultApplications = new DefaultApplications(ctx, this.canOpenPath)
    ctx.plugin(SessionFileReferences)
    ctx.plugin(SessionSkillCatalog)
    if (config.pathReads !== false) ctx.plugin(SessionMediaReferences)
    ctx.inject(['connection', 'attachments', 'documentExtract'], (uploadCtx) => { registerFileUploadRoutes(uploadCtx) })
    // A message to a continuable subagent travels as a prompt to its parent would: to the device that runs the
    // parent, or here after this device claims the subagent's Session and loads its parent.
    ctx.inject(['subagents'], (subagentCtx) => {
      subagentCtx.subagents.registerPromptPreparer(async (request) => {
        try {
          return await this.commands.prepareSubagentPrompt(request)
        } catch (error: unknown) {
          subagentCtx.logger.warn(`session-controller: routing a message to subagent "${request.childSessionId}" failed: ${errorChain(error)}`)
          return { kind: 'unavailable' }
        }
      })
    })
    ctx.inject(['connection', 'attachments'], (readCtx) => {
      registerFileReadRoute(
        readCtx,
        (sessionId, attachmentId) => this.commands.referencedOriginal(sessionId, attachmentId),
      )
      registerImageReadRoute(
        readCtx,
        (sessionId, attachmentId) => this.commands.referencedImage(sessionId, attachmentId),
        ref => readCtx.attachments.readImage(ref),
        config.directImageReads !== false,
      )
    })

    // Input any device of the account submitted runs here as if typed here; a rejection leaves it for another device.
    ctx.on('session-handoff/input', async (owner, sessionId, input) => {
      const identity = ctx.get('identityUsers')
      if (input.operation === 'interaction') {
        const answer = input.request as { readonly id?: unknown; readonly answer?: unknown }
        if (typeof answer.id === 'string') this.controlState.interactions.answer(answer.id, answer.answer)
        return
      }
      // The forwarding user's session credentials stand in for a client of theirs connected here, for this turn's model requests.
      const credentials = ctx.get('credentials')
      for (const [ref, value] of Object.entries(input.credentials ?? {})) credentials?.setSession?.(credentialRef(ref), owner, value)
      const apply = () => this.commands.applyForwarded(sessionId, input)
      await (identity === undefined ? apply() : identity.runAs({ id: owner }, apply))
    })

    // A first sync changes the catalog once per received frame: emit once per turn of the event loop, and only the
    // entries that changed since the last emission.
    ctx.on('session-handoff/catalog', (owner) => {
      if (this.catalogPending.has(owner)) return
      this.catalogPending.set(owner, setImmediate(() => {
        this.catalogPending.delete(owner)
        const sent = this.catalogSent.get(owner) ?? new Map<SessionId, string>()
        this.catalogSent.set(owner, sent)
        const listed = new Set<SessionId>()
        for (const summary of this.listState.sharedFor(owner)) {
          listed.add(summary.sessionId)
          if (ctx.sessions.get(summary.sessionId) !== undefined) continue
          const serialized = JSON.stringify(summary)
          if (sent.get(summary.sessionId) === serialized) continue
          sent.set(summary.sessionId, serialized)
          ctx.emit('api-session/added', summary, owner)
        }
        // A Session another device erased before this one stored it has no log here whose erasure would announce it.
        const handoff = ctx.get('sessionHandoff')
        for (const sessionId of sent.keys()) {
          if (listed.has(sessionId) || ctx.sessions.get(sessionId) !== undefined || handoff?.isErased(owner, sessionId) !== true) continue
          sent.delete(sessionId)
          ctx.emit('api-session/removed', sessionId, { owner })
        }
      }))
    })
    ctx.effect(() => () => {
      for (const timer of this.catalogPending.values()) clearImmediate(timer)
      this.catalogPending.clear()
    }, 'session-controller.catalog')

    ctx.on('session-handoff/released', async (owner, sessionId) => {
      const agent = ctx.agents.get(sessionId)
      // Session sync releases a shared project's chat for each member signed in here, not only for its creator.
      const header = agent?.session.header
      if (header !== undefined && header.project === undefined && header.owner !== owner) throw new Error('session runner owner mismatch')
      // Releasing disposes the local agent; the conversation continues on the device that took it, so it stays
      // listed and open here as a copy rather than being removed from the reader's view.
      this.releasing.add(sessionId)
      try {
        await this.agents.release(sessionId)
      } finally {
        this.releasing.delete(sessionId)
      }
      ctx.emit('api-session/added', { ...await this.listState.summaryForStored(sessionId), replica: true }, owner)
    })

    // Registered first of this plugin's step listeners, so it filters the messages before they add group copies and
    // notes.
    ctx.on('agent/pre-step', async ({ agent, step }, next) => {
      const decision = await next()
      const identity = ctx.get('identityUsers')
      const { header } = agent.session
      if (decision.kind === 'reject' || header.project === undefined || identity === undefined) return decision
      const messages = withoutFormerMembers(decision.messages, step, account => identity.mayReach(header, { id: account }))
      return messages === decision.messages ? decision : { ...decision, messages: [...messages] }
    }, { prepend: true })

    ctx.on('agent/pre-step', async (_payload, next) => {
      const decision = await next()
      return decision.kind === 'reject' ? decision : { ...decision, messages: withRanThereNotes(decision.messages) }
    }, { prepend: true })

    // Members of a shared project write to each other without calling Æven; a step that takes a member's call first
    // takes what they wrote meanwhile, so the model answers knowing the conversation. Registered before the sender
    // notes, which then name the authors of those copies too.
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || agent.session.header.project === undefined) return decision
      if (!decision.messages.some(message => message.source.kind === 'user')) return decision
      const copies = groupCopies(agent.session.snapshotEvents())
      return copies.length === 0 ? decision : { ...decision, messages: [...copies, ...decision.messages] }
    }, { prepend: true })

    // In a shared project's chat several people write; the model is told who sent each message. A subagent's task
    // comes from its parent agent, so its Session gets no notes.
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      const { project, origin } = agent.session.header
      if (decision.kind === 'reject' || project === undefined || origin === 'subagent') return decision
      return { ...decision, messages: withSenderNotes(decision.messages) }
    }, { prepend: true })

    ctx.on('agent/pre-step', async ({ step, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted || step !== 1) return decision
      const source = decision.messages.findLast(message =>
        message.source.kind === 'user' && 'clientDisplayName' in message.source)?.source
      if (source === undefined || !('clientDisplayName' in source)) return decision
      const text = `<user_profile>
The user's account display name is ${JSON.stringify(source.clientDisplayName)}.
</user_profile>`
      return {
        ...decision,
        messages: [...decision.messages, createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: 'plugin', plugin: 'api-session-controller', form: 'snapshot', sections: [{ name: 'user-profile', text }] },
        })],
      }
    }, { prepend: true })

    ctx.on('session/created', (session) => {
      ctx.emit('api-session/added', this.listState.summaryFor(session))
    })
    // Rebuilding a list entry reads the whole log, so imports that land during a rebuild share one more rebuild.
    // The summary names its owner: an imported Session has no live Session here to name it, and a Host that serves
    // several accounts delivers an event whose owner it cannot resolve to no one, so its projections (todos, goal,
    // plan, title) would never reach the clients following it.
    ctx.on('session-handoff/imported', (owner, sessionId) => {
      if (this.refreshing.has(sessionId)) {
        this.refreshing.set(sessionId, true)
        return
      }
      this.refreshing.set(sessionId, false)
      const updating = (async () => {
        do {
          this.refreshing.set(sessionId, false)
          const summary = await this.listState.summaryForStored(sessionId)
          ctx.emit('api-session/added', summary, owner)
          ctx.emit('api-session/activity', summary.sessionId, summary.updatedAt)
        } while (this.refreshing.get(sessionId) === true)
      })().catch((error: unknown) => {
        ctx.logger.warn(`session sync: updating the imported session's list entry failed: ${String(error)}`)
      }).finally(() => { this.refreshing.delete(sessionId) })
      this.promotions.add(updating)
      void updating.finally(() => { this.promotions.delete(updating) })
    })
    ctx.on('session/disposed', (session) => {
      if (!this.releasing.has(session.id)) ctx.emit('api-session/removed', session.id, reachOf(session.header))
    })
    // An erase here or on another device of the account takes the Session out of every list.
    ctx.on('session-persistence/erased', (header) => { ctx.emit('api-session/removed', header.id, reachOf(header)) })
    ctx.on('workspace/trash-expired', (sessionIds) => { void this.commands.eraseExpired(sessionIds) })
    // A member taken out of a shared project gets no `api-session/removed`, whose audience it no longer is, and one let
    // in gets no `api-session/added` for chats that were there before; each reads its list again instead.
    ctx.on('workspace/sharing', (_workspace, accounts) => {
      for (const account of new Set(accounts)) ctx.emit('api-session/reach', account)
      this.releaseFormerMembers(new Set(accounts))
    })
    ctx.on('agent/status', ({ agent, status }) => {
      ctx.emit('api-session/status', agent.id, status === 'running')
    })
    ctx.on('agent/error', ({ agent, error }) => {
      ctx.emit('api-session/error', agent.id, errorChain(error))
    })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'request/header') {
        const agent = ctx.agents.get(session.id)
        if (agent?.session === session) this.agents.consumeSelection(
          agent,
          event.data.header.config.provider,
          event.data.header.config.model,
          event.data.header.config.reasoningEffort,
        )
      }
      // A Session lists as blank until its first turn or, in a shared project's chat, its first member message. Only the
      // Clients following it see that change; every other reader, such as another member or another tab, learns of it
      // here, once per Session.
      if ((event.type === 'turn/start' || event.type === 'group/message') && !this.engaged.has(session)) {
        this.engaged.add(session)
        const earlier = session.snapshotEvents().some(other => other.seq < event.seq
          && (other.type === 'turn/start' || other.type === 'group/message'))
        if (!earlier) ctx.emit('api-session/added', { ...this.listState.summaryFor(session), blank: false })
      }
      if (event.type === 'group/message' || (event.type === 'user/message' && event.data.source.kind === 'user')) {
        ctx.emit('api-session/activity', session.id, event.time)
      }
    })
  }

  /**
   * In each shared project's chat live on this Host, drop what the given accounts queued once they are no longer
   * members, and stop a turn one of them started, keeping the other members' queued messages for the next turn.
   * @param accounts - the accounts whose reach just changed.
   */
  private releaseFormerMembers(accounts: ReadonlySet<string>): void {
    const identity = this.ctx.get('identityUsers')
    if (identity === undefined || accounts.size === 0) return
    for (const agent of this.ctx.agents.list()) {
      const { header } = agent.session
      if (header.project === undefined) continue
      const former = new Set([...accounts].filter(account => !identity.mayReach(header, { id: account })))
      if (former.size === 0) continue
      for (const message of [...agent.inbox.nextTurn, ...agent.inbox.nextStep]) {
        const account = messageSender(message.source)?.account
        if (account !== undefined && former.has(account)) agent.inbox.remove(message.id)
      }
      const starter = agent.session.turnSender()?.account
      if (agent.status === 'running' && starter !== undefined && former.has(starter)) {
        agent.cancel({ kind: 'hook', reason: 'the member who started this turn left the project' }, { keepInbox: true })
      }
    }
  }

  private promote(observation: SessionObservation): void {
    if (observation.header.replica) {
      observation[Symbol.dispose]()
      return
    }
    const sessionId = observation.header.id
    const task = (async () => {
      using ownedObservation = observation
      const result = await this.agents.resolveObservedAgent(ownedObservation)
      if ('error' in result) this.ctx.emit('api-session/error', sessionId, result.error.message)
    })().catch((error: unknown) => {
      this.ctx.logger.error(`session-controller: background activation for "${sessionId}" failed: ${errorChain(error)}`)
    })
    this.promotions.add(task)
    void task.finally(() => { this.promotions.delete(task) })
  }

  /**
   * Resolve or resume one ordinary Session for another Host API domain.
   * @param sessionId - Session identity whose Agent owns the operation.
   * @returns the live Agent or the stable Session-domain failure.
   */
  resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult> {
    return this.agents.resolveAgent(sessionId)
  }

  /**
   * Run one change that writes a Session's log from another Host API domain. A synced Session is a read-only copy
   * on this device until the device claims it; this takes the acting account's claim, resolves the Agent, runs the
   * change, and gives the hold back.
   * @param sessionId - the Session to change.
   * @param change - the change, given the live Agent.
   * @returns the change's value, or undefined when another device of the account runs a turn of the Session now.
   */
  changeLog<T>(sessionId: SessionId, change: (agent: Agent) => Promise<T> | T): Promise<{ value: T } | undefined> {
    return this.commands.changeLog(sessionId, change)
  }

  /**
   * Inspect one attached or persisted Session without activating its Agent.
   * @param sessionId - durable Session identity.
   * @param signal - optional caller cancellation for persistence reads.
   * @returns the current attached state or persisted header and event prefix; in a shared project's chat that hides
   *   its earlier history from members who joined later, only the events such a caller may read (`callerReadableFrom`).
   */
  async inspect(
    sessionId: SessionId,
    signal?: AbortSignal,
  ): Promise<SessionInspection> {
    const attached = this.ctx.sessions.get(sessionId)
    const inspection: SessionInspection = attached !== undefined
      ? { meta: attached.header, inheritedEventCount: attached.inheritedEventCount, events: attached.snapshotEvents() }
      : await inspectApiSession(this.ctx, sessionId, signal)
    // Another account's Session reads as absent.
    if (!callerMayAccessSession(this.ctx, inspection.meta)) throw new ApiSessionNotFound(sessionId)
    return { ...inspection, events: readableEvents(inspection.events, this.ctx.get('identityUsers')?.historyStart(inspection.meta)) }
  }

  /**
   * Read all visible Session rows without resuming an Agent.
   * @param _request - the projection keys each row's hints carry, and the Sessions to list, when the caller limits
   * them. The parameter keeps its name because the name is the wire argument, and a Web client of another release
   * sends it.
   * @param signal - cancellation for persistence reads.
   * @returns visible Session summaries ordered by activity.
   */
  @Remote('list')
  async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue> {
    if (_request.sessions !== undefined) {
      return { items: await this.listState.list(signal, _request.projections, new Set(_request.sessions)) }
    }
    const items = await this.listState.list(signal, _request.projections, undefined, _request.rootProjections)
    // A digest of the rows themselves, so no change of any row field can leave it standing.
    const revision = createHash('sha1').update(JSON.stringify(items)).digest('base64')
    return _request.unlessRevision === revision ? { items: [], revision, unchanged: true } : { items, revision }
  }

  /**
   * Search visible Session content without resuming an Agent.
   * @param request - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  @Remote('search')
  search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue> {
    return this.listState.search(request.query, signal)
  }

  /**
   * Create or idempotently adopt one ordinary Session.
   * @param request - requested identity, location, and Agent preset.
   * @returns the Session identity and resolved preset when configured.
   */
  @Remote('create')
  create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    return this.commands.create(request)
  }

  /**
   * Select one Session-local model after explicitly resuming the Session.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session.
   */
  @Remote('selectModel')
  selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    return this.commands.selectModel(request)
  }

  /**
   * Read the model selection a live Agent's next request uses.
   * @param agent - live Agent whose selection to read.
   * @returns the selected provider, model, and reasoning effort.
   */
  modelSelectionOf(agent: Agent): ModelSelection {
    return { ...this.agents.selectionFor(agent).current }
  }

  /**
   * Install one reasoning effort on a live Agent's current provider and model, recorded in its Session like a picked
   * selection but not saved as this device's default for new conversations.
   * @param agent - live Agent that owns the selection.
   * @param effort - adapter-owned effort the current model offers.
   * @returns the installed selection.
   * @throws when the current model does not offer `effort`.
   */
  selectReasoningEffort(agent: Agent, effort: ReasoningEffortId): Promise<ModelSelection> {
    return this.commands.selectReasoningEffort(agent, effort)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns provider-grouped models, the deployment default, and isolated provider failures.
   */
  @Remote('modelCatalog')
  async modelCatalog(): Promise<ModelCatalog> {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner !== undefined && this.ctx.get('settings')?.accountSections === true) {
      await this.ctx.agentDefaultModel.prepare(owner)
    }
    const catalog = await buildModelCatalog(this.ctx, owner)
    const desktops = owner === undefined ? undefined : this.ctx.get('sessionHandoff')?.devicesOf(owner)?.desktops
    return desktops === undefined ? catalog : withDesktopModels(catalog, desktops)
  }

  /**
   * Describe every image model this deployment can generate with.
   * @returns the models in provider registration order; empty where no media seam is composed.
   */
  @Remote('imageModelCatalog')
  imageModelCatalog(): Promise<ImageModelCatalog> {
    return buildImageModelCatalog(this.ctx)
  }

  /**
   * Describe every video model this deployment can generate with.
   * @returns the models in provider registration order; empty where no media seam is composed.
   */
  @Remote('videoModelCatalog')
  videoModelCatalog(): Promise<VideoModelCatalog> {
    return buildVideoModelCatalog(this.ctx)
  }

  /**
   * Report whether this deployment can hand a Session workspace path to a native desktop.
   * @returns true when the matching open operation is available.
   */
  @Remote
  canOpenWorkspacePath(): boolean {
    return this.canOpenPath()
  }

  /**
   * Open one path prepared by a Session-aware caller on the Host desktop: in
   * its default application, in one registered application, or revealed in
   * the file manager.
   * @param request - path after best-effort Session workspace resolution, and the requested handoff.
   * @param signal - caller lifetime; abort terminates the native command.
   * @returns confirmation after the native opener accepts the path.
   * @throws RemoteError when this deployment opens no paths, nothing exists at the path, or the request is invalid,
   * cancelled, or the opener fails.
   */
  @Remote('openWorkspacePath')
  async openWorkspacePath(
    request: SessionOpenWorkspacePathRequest,
    signal: AbortSignal,
  ): Promise<SessionOpenWorkspacePathValue> {
    // A Host without a desktop, such as one serving several accounts, never runs a native opener for a caller.
    if (!this.canOpenPath()) throw new RemoteError('session/open-unavailable', 'this Host opens no paths on a desktop', {})
    const path = this.desktopPath(request.path, signal)
    try {
      if (request.action === 'reveal') await this.revealPath(path, signal)
      else if (request.application !== undefined) await this.openFileApplication(path, request.application, signal)
      else await this.openPath(path, signal)
      return { opened: true }
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'path open was aborted', {})
      // The opener reports a missing path in its own words; the reader is told the file is not on this device instead.
      if (!await pathExists(path)) throw new RemoteError('session/path-missing', `no file at ${path} on this device`, { path })
      throw new RemoteError('gateway/internal', `path open failed: ${nativeFailureReason(error)}`, {})
    }
  }

  /**
   * Query the serving desktop's current handlers for one file.
   * @param request - file path in Host filesystem syntax.
   * @param signal - caller lifetime, propagated to the desktop query.
   * @returns application names, icons, and default selection; empty when desktop opening is unavailable.
   * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
   */
  @Remote('workspacePathApplications')
  async workspacePathApplications(
    request: { readonly path: string },
    signal: AbortSignal,
  ): Promise<readonly SessionWorkspacePathApplication[]> {
    if (!this.canOpenPath()) return []
    const path = this.desktopPath(request.path, signal)
    let applications: readonly SessionWorkspacePathApplication[]
    try {
      applications = await this.fileApplications(path, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'application query was aborted', {})
      throw new RemoteError(
        'gateway/internal',
        `file application query failed: ${error instanceof Error ? error.message : String(error)}`,
        {},
      )
    }
    await this.defaultApplications.remember(path, applications)
    return applications
  }

  private desktopPath(path: string, signal: AbortSignal): string {
    if (path.length === 0) {
      throw new RemoteError('gateway/bad-request', 'a non-empty workspace path is required', {})
    }
    signal.throwIfAborted()
    return resolve(path)
  }

  /**
   * Forget an input failure the user has seen.
   * @param request - the failure.
   * @returns acknowledgement.
   */
  @Remote('dismissInput')
  dismissInput(request: SessionDismissInputRequest): { readonly accepted: true } {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner !== undefined) this.ctx.get('sessionHandoff')?.dismissInputFailure(owner, request.id)
    return { accepted: true }
  }

  /**
   * Rename one Session after explicitly resuming it.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  @Remote('rename')
  rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    return this.commands.rename(request)
  }

  /**
   * The moves between the account's devices this device offers for one synced Session.
   * @param request - Session identity.
   * @returns the offered moves.
   */
  @Remote('placement')
  placement(request: SessionPlacementRequest): Promise<SessionPlacementValue> {
    return Promise.resolve(this.commands.placement(request))
  }

  /**
   * Run a synced Session's next turns on this device or on the account's always-on device.
   * @param request - Session identity and the device to continue on.
   * @returns acceptance.
   */
  @Remote('continueOn')
  continueOn(request: SessionContinueOnRequest): Promise<SessionContinueOnValue> {
    return this.commands.continueOn(request)
  }

  /**
   * Fork one cold-readable completed-turn prefix into a new Session.
   * @param request - source Session and optional event anchor.
   * @returns the new Session identity.
   */
  @Remote('fork')
  fork(request: SessionForkRequest): Promise<SessionForkValue> {
    return this.commands.fork(request)
  }

  /**
   * Move one idle Session into another Workspace, replacing it with a new
   * Session at the target directory and deleting the original.
   * @param request - source Session and target Workspace.
   * @returns the identity of the replacing Session.
   */
  @Remote('move')
  move(request: SessionMoveRequest): Promise<SessionMoveValue> {
    return this.commands.move(request)
  }

  /**
   * Permanently delete one Session and everything recorded about it on every device of the account: its log, its
   * subagents' conversations, and each plugin's records about it. A running turn is stopped first.
   * @param request - Session identity.
   * @returns acknowledgement once this device erased it.
   */
  @Remote('delete')
  delete(request: SessionDeleteRequest): Promise<SessionDeleteValue> {
    return this.commands.delete(request)
  }

  /**
   * Move one Session to the Trash, where it stays restorable for the registry's configured days before it is
   * deleted as `delete` deletes it. A running turn is stopped; a Session `delete` refuses is refused here.
   * @param request - Session identity.
   * @returns acknowledgement once it is in the Trash on this device.
   */
  @Remote('trash')
  trash(request: SessionTrashRequest): Promise<SessionTrashValue> {
    return this.commands.trash(request)
  }

  /**
   * Take one Session out of the Trash.
   * @param request - Session identity.
   * @returns acknowledgement once it is listed again on this device.
   */
  @Remote('restore')
  restore(request: SessionTrashRequest): Promise<SessionRestoreValue> {
    return this.commands.restore(request)
  }

  /**
   * Admit one prompt after explicitly resuming its Session.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param signal - caller cancellation before prompt admission begins.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  @Remote('prompt')
  prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue> {
    signal.throwIfAborted()
    return this.commands.prompt(request)
  }

  /**
   * Replace one user prompt's text, discard it (with its turn when it opened
   * one) and everything after, and run the edited prompt as the next turn.
   * @param request - Session identity, edited message seq, replacement text, and source metadata.
   * @param signal - caller cancellation before the edit begins.
   * @returns the committed rewind position.
   */
  @Remote('edit')
  edit(request: SessionEditRequest, signal: AbortSignal): Promise<SessionEditValue> {
    signal.throwIfAborted()
    return this.commands.edit(request)
  }

  /**
   * Tell the caller what it may do with one Session.
   * @param request - Session identity.
   * @param signal - caller cancellation before the read begins.
   * @returns `read`, `write`, or `manage`.
   */
  @Remote('access')
  access(request: SessionAccessRequest, signal: AbortSignal): Promise<SessionAccessValue> {
    signal.throwIfAborted()
    return this.commands.access(request)
  }

  /**
   * Remove one person's message from a shared project's chat, as the project's owner or an admin.
   * @param request - Session identity and the message's seq.
   * @param signal - caller cancellation before the removal begins.
   * @returns the seq of the notice that took the message's place.
   */
  @Remote('removeMessage')
  removeMessage(request: SessionRemoveMessageRequest, signal: AbortSignal): Promise<SessionRemoveMessageValue> {
    signal.throwIfAborted()
    return this.commands.removeMessage(request)
  }

  /**
   * Read a chat's history setting: whether members who join its shared project later read its earlier history, and
   * whether the caller may change that.
   * @param request - Session identity.
   * @param signal - caller cancellation before the read begins.
   * @returns the setting.
   */
  @Remote('historySetting')
  historySetting(request: SessionHistoryRequest, signal: AbortSignal): Promise<SessionHistoryValue> {
    signal.throwIfAborted()
    return this.commands.historySetting(request)
  }

  /**
   * Set whether members who join a shared project's chat later read its earlier history, as the project's owner or
   * an admin.
   * @param request - Session identity and the setting.
   * @param signal - caller cancellation before the change begins.
   * @returns the setting.
   */
  @Remote('shareHistory')
  shareHistory(request: SessionShareHistoryRequest, signal: AbortSignal): Promise<SessionHistoryValue> {
    signal.throwIfAborted()
    return this.commands.shareHistory(request)
  }

  /**
   * Continue a Session whose latest turn failed, keeping that turn's work.
   * @param request - Session identity.
   * @param signal - caller cancellation before the retry begins.
   * @returns acknowledgement that the continuation entered the Agent inbox.
   */
  @Remote('retry')
  retry(request: SessionRetryRequest, signal: AbortSignal): Promise<SessionRetryValue> {
    signal.throwIfAborted()
    return this.commands.retry(request)
  }

  /**
   * Change the Session's goal on the device of the account that writes the Session.
   * @param request - Session identity and the goal change.
   * @param signal - caller cancellation before the change begins.
   * @returns the goal's new revision when this device applied the change, or the forward receipt.
   */
  @Remote('goal')
  goal(request: SessionGoalRequest, signal: AbortSignal): Promise<SessionGoalValue> {
    signal.throwIfAborted()
    return this.commands.goal(request)
  }

  /**
   * Run one slash-command line on the device of the account that writes the Session.
   * @param request - Session identity, command line, and composer images.
   * @param signal - caller cancellation of a line this device runs.
   * @returns the local execution, an unmatched line, or the forward receipt.
   */
  @Remote('command')
  command(request: SessionCommandRequest, signal: AbortSignal): Promise<SessionCommandValue> {
    signal.throwIfAborted()
    return this.commands.command(request, signal)
  }

  /**
   * Read one image proven reachable from the addressed Session log.
   * @param request - Session and attachment identities used for authorization.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  @Remote('attachment')
  attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    return this.commands.attachment(request)
  }

  /**
   * Mutate one still-pending queue occurrence on a live Agent.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  @Remote('updateQueue')
  async updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue> {
    return await this.commands.updateQueue(request)
  }

  /**
   * Cancel one active Agent turn without dropping its pending inbox.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  @Remote('cancel')
  async cancel(request: SessionCancelRequest): Promise<SessionCancelValue> {
    return await this.commands.cancel(request)
  }

  /**
   * Read one cold-safe, message-aligned Session history page.
   * @param request - durable address, backward cursor, and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns one chronological page.
   */
  @Remote('page')
  page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionPage> {
    return this.history.page(request, signal)
  }

  /**
   * Read one Session's opening window by a plain request. A Client reads it this way so a conversation's first page
   * does not wait for the stream carrier to open; {@link follow} then delivers the events after it.
   * @param request - durable address and page budget.
   * @param signal - cancellation for persistence reads.
   * @returns the newest page and projection baseline at the Session's current cursor.
   */
  @Remote('opening')
  opening(request: SessionFollowRequest, signal: AbortSignal): Promise<SessionOpening> {
    return this.history.opening(request, signal)
  }

  /**
   * Follow one Session log from its opening or resume cursor.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns a complete opening snapshot followed by gap-free event frames.
   */
  @Remote({ mode: 'stream' })
  follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    return this.history.follow(request, signal)
  }

  /**
   * Stream a complete live-control baseline followed by replacement frames.
   * @param signal - cancellation owned by the Remote stream carrier.
   * @returns one complete baseline followed by live replacement frames.
   */
  @Remote({ mode: 'stream' })
  control(signal: AbortSignal): AsyncIterable<SessionControlFrame> {
    return this.controlState.control(signal)
  }

}

/** Whether anything exists at a Host path; a stat failure of any kind counts as absent. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    // ENOENT, ENOTDIR, or an unreadable parent: the desktop opener could not have reached the path either.
    return false
  }
}

/**
 * The reason a native opener gave: its stderr when it wrote one, otherwise the error message. `execFile` prefixes
 * its message with `Command failed: <argv>`, which names the internal command line rather than the reason.
 */
function nativeFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const stderr = (error as { readonly stderr?: unknown }).stderr
  return typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : error.message
}

export { buildModelCatalog, withDesktopModels }
export default SessionController
