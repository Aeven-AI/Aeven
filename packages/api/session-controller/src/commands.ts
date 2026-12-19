/** Session commands whose activation policy is explicit at each Remote method. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { producedCopyName, producedMediaType } from './produced-copies.ts'
import { brandString } from '@aeven/brand'
import type { Agent, ModelSelection as AgentModelSelection } from '@aeven/agent'
import { AttachmentError, admitPromptContent } from '@aeven/attachment'
import type { FileAttachmentRef, ImageAttachmentRef, StoredImageAttachment } from '@aeven/attachment'
import {
  ReasoningEffortId, createUserMessage, freezeMessage, messageSender,
} from '@aeven/llm'
import type { MessageSender, MessageSource } from '@aeven/llm'
import { SessionLogOffset, SessionSeq, callsAeven, historyShared, readableEvents, readableFrom } from '@aeven/session'
import type { SessionEvent, SessionHeader, SessionId, TurnEndReason, UserMessage } from '@aeven/session'
import { SessionQueryError, type SessionObservation } from '@aeven/session-query'
import type { SessionPersistence } from '@aeven/session-persistence'
import { SessionTitleInvalidError } from '@aeven/session-title'
import { canonicalClientTimeZone } from '@aeven/util-time'
import { assertNever } from '@aeven/util-values'
import { RemoteError, remoteErrorOf } from '@aeven/typert-protocol'
import type { Workspace } from '@aeven/workspace'
import { WorkingDirectoryUnavailableError, sessionDirectory } from '@aeven/working-directory'
import type { HandoffDesktop, HandoffPlacement, SessionHandoffInput, SessionInputAuthor } from '@aeven/session-handoff'
import type { GoalRef } from '@aeven/goal'
import type {} from '@aeven/commands'
import type { SubagentPromptPreparation, SubagentPromptRequest } from '@aeven/subagent'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
  ApiSessionForeign,
  ApiSessionNotFound,
  ApiSessionPresetConflict,
  ApiSessionSubagentOwnership,
  apiSessionSubagentOwnershipError,
  hasApiSessionSubagentOwner,
  inspectApiSession,
} from './agent.ts'
import { servedDefault } from './catalog.ts'
import { reachOf } from './list.ts'
import { currentTurn, remoteQueued, remoteRunning, remoteTurn } from './control.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionCommandRequest,
  SessionCommandValue,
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
  SessionContinueOnRequest,
  SessionContinueOnValue,
  SessionForkRequest,
  SessionInputNotice,
  SessionForkValue,
  SessionGoalChange,
  SessionGoalRequest,
  SessionGoalValue,
  SessionPlacementRequest,
  SessionDesktopValue,
  SessionPlacementValue,
  SessionMoveRequest,
  SessionMoveValue,
  SessionDeleteRequest,
  SessionDeleteValue,
  SessionRestoreValue,
  SessionTrashRequest,
  SessionTrashValue,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionRetryRequest,
  SessionRetryValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from './types.ts'

/** The forwarded-input operation that carries a browser message to a continuable subagent, routed by its parent. */
const SUBAGENT_PROMPT_OPERATION = 'subagent-prompt'

interface SessionReadState {
  readonly id: SessionId
  readonly header: SessionHeader
  readonly events: readonly SessionEvent[]
}

type PromptContentCandidate =
  | SessionPromptRequest['content'][number]
  | Extract<SessionUpdateQueueRequest['action'], { readonly kind: 'edit' }>['content'][number]

/**
 * The account's desktops a Session can move to, as the placement RPC reports them.
 * @param placement - the Session's placement on this device.
 * @returns each desktop with its presence and whether the Session's next turns run on it.
 */
function desktopsOf(placement: HandoffPlacement): SessionDesktopValue[] {
  return placement.desktops.map(desktop => ({
    device: desktop.device,
    name: desktop.name,
    present: desktop.present,
    ...desktop.seenAt === undefined ? {} : { seenAt: desktop.seenAt },
    home: placement.home?.device === desktop.device,
    self: false,
  }))
}

function hasPromptContent(content: readonly PromptContentCandidate[]): boolean {
  return content.some(part => part.type !== 'text' || part.text.trim().length > 0)
}

/** Build the user-message source of a prompt or edit, validating its client time zone and retaining its reported profile name. */
/**
 * Precede each message asked again with a note of the tools its dropped first answer ran, so the model checks their
 * effects instead of repeating them.
 * @param messages - the messages a step is about to take.
 * @returns them with the notes.
 */
export function withRanThereNotes(messages: readonly UserMessage[]): UserMessage[] {
  return messages.flatMap((message) => {
    const ran = message.source.kind === 'user' && 'ranThere' in message.source ? message.source.ranThere : undefined
    if (ran === undefined || ran.length === 0) return [message]
    const text = `The next message was answered once already, and that answer was then discarded. These tools ran for it: ${
      ran.join(', ')}. Their effects may already exist; check before repeating them.`
    return [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'api-session-controller' } }), message]
  })
}

/**
 * Precede each message a person sent in a shared project's chat with a note naming its sender and whether it calls the
 * model, so the model knows which member said what and what is asked of it; the notes are logged with the step, so
 * later requests show the same names.
 * @param messages - the messages a step is about to take.
 * @returns them with the notes.
 */
export function withSenderNotes(messages: readonly UserMessage[]): UserMessage[] {
  return messages.flatMap((message) => {
    const source = message.source
    const sender = source.kind === 'user' || source.kind === 'group' ? messageSender(source) : undefined
    if (sender === undefined) return [message]
    const name = sender.name ?? ('clientDisplayName' in source ? source.clientDisplayName : undefined)
    const member = name === undefined ? 'another member of this shared project' : `${JSON.stringify(name)}, a member of this shared project`
    const text = source.kind === 'group'
      ? `The next message is from ${member}, written to the other members without calling you; it is context, not a request.`
      : `The next message is from ${member}, and calls you.`
    return [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'api-session-controller' } }), message]
  })
}

/**
 * Whether a message may join an Agent's running turn as a steer. In a shared project's chat only the member who started
 * the running turn steers it; another member's call waits for a turn of its own, so each call's answer ends a turn and
 * stays in view. A chat of no project, or one with no turn running, takes every steer.
 * @param agent - the Agent running the chat.
 * @param account - the account of the message's sender, when the message names one.
 * @returns whether the message joins the running turn.
 */
export function joinsRunningTurn(agent: Agent, account: string | undefined): boolean {
  if (agent.session.header.project === undefined || agent.status !== 'running') return true
  const starter = agent.session.turnSender()?.account
  return starter === undefined || starter === account
}

/**
 * The messages of a step in a shared project's chat without those whose sender is no longer a member, so a member's
 * call queued before their removal never runs on their account. A turn's first step left with no message a person sent
 * takes nothing, so the turn ends without a model call.
 * @param messages - the messages a step is about to take.
 * @param step - the step's number in its turn.
 * @param reaches - whether an account is still a member of the chat's project.
 * @returns the messages to take.
 */
export function withoutFormerMembers(
  messages: readonly UserMessage[], step: number, reaches: (account: string) => boolean,
): readonly UserMessage[] {
  const kept = messages.filter((message) => {
    const account = message.source.kind === 'user' ? messageSender(message.source)?.account : undefined
    return account === undefined || reaches(account)
  })
  if (kept.length === messages.length) return messages
  return step === 1 && !kept.some(message => message.source.kind === 'user') ? [] : kept
}

/**
 * The copies of the members' messages in a shared project's chat that model history does not hold yet, in the order
 * they were written, with their authors' edits and without deleted ones.
 * @param events - the session's events.
 * @returns the copies to put in model history before a member's call.
 */
export function groupCopies(events: readonly SessionEvent[]): UserMessage[] {
  const pending = new Map<number, UserMessage>()
  for (const event of events) {
    switch (event.type) {
      case 'group/message':
        pending.set(event.seq, event.data)
        break
      case 'group/edit': {
        const message = pending.get(event.data.seq)
        if (message !== undefined) pending.set(event.data.seq, { ...message, content: event.data.content })
        break
      }
      case 'group/delete':
        pending.delete(event.data.seq)
        break
      case 'user/message':
        if (event.data.source.kind === 'group') pending.delete(event.data.source.seq)
        break
      default:
        break
    }
  }
  return [...pending].map(([seq, message]) => {
    const sender = messageSender(message.source)
    const name = 'clientDisplayName' in message.source ? message.source.clientDisplayName : undefined
    return createUserMessage({
      content: message.content,
      source: {
        kind: 'group',
        seq: SessionSeq(seq),
        ...sender === undefined ? {} : { sender },
        ...name === undefined ? {} : { clientDisplayName: name },
      },
    })
  })
}

/**
 * A member's message in a shared project's chat that did not call Æven.
 * @param session - the Session.
 * @param seq - the requested seq.
 * @returns the `group/message` event, or undefined when the seq names another event.
 */
function groupMessageAt(session: Pick<Agent['session'], 'seq' | 'eventAt'>, seq: number): SessionEvent<'group/message'> | undefined {
  if (!Number.isSafeInteger(seq) || seq < 0 || seq >= session.seq) return undefined
  const event = session.eventAt(SessionSeq(seq))
  return event?.type === 'group/message' ? event : undefined
}

/**
 * The current content of a member's message that did not call Æven: its last edit's, else its own.
 * @param events - the session's events.
 * @param seq - the `group/message` seq.
 * @returns the content, or undefined when the message was deleted or is no such message.
 */
function groupContent(events: readonly SessionEvent[], seq: number): UserMessage['content'] | undefined {
  let content: UserMessage['content'] | undefined
  for (const event of events) {
    if (event.type === 'group/message' && event.seq === seq) content = event.data.content
    else if (event.type === 'group/edit' && event.data.seq === seq && content !== undefined) content = event.data.content
    else if (event.type === 'group/delete' && event.data.seq === seq) content = undefined
  }
  return content
}

/**
 * The seq of the copy model history holds of a member's message in a shared project's chat.
 * @param events - the session's events.
 * @param seq - the `group/message` seq.
 * @returns the copy's seq, or undefined while model history holds none.
 */
function groupCopySeq(events: readonly SessionEvent[], seq: number): SessionSeq | undefined {
  return events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'group' && event.data.source.seq === seq)?.seq
}

/** The tools account sync says a dropped turn ran for this input; only its re-sent inputs carry the list. */
function ranThere(request: SessionPromptRequest | SessionEditRequest): { ranThere?: string[] } {
  const ran = (request as { readonly ran?: unknown }).ran
  return Array.isArray(ran) ? { ranThere: ran.filter(name => typeof name === 'string') } : {}
}

function userSource(
  request: SessionPromptRequest | SessionEditRequest,
  resent: boolean,
  author: SessionInputAuthor | undefined,
  sender: MessageSender | undefined,
): MessageSource {
  const profile = {
    ...request.clientDisplayName === undefined ? {} : { clientDisplayName: request.clientDisplayName },
    ...sender === undefined ? {} : { sender },
    ...resent ? { resent: true as const } : {},
    ...author === undefined ? {} : { author: { device: author.device, name: author.name } },
    ...ranThere(request),
  }
  if (request.clientTimeZone === undefined) return { kind: 'user', rpcId: request.requestId, ...profile }
  const clientTimeZone = canonicalClientTimeZone(request.clientTimeZone)
  if (clientTimeZone === undefined) {
    throw new RemoteError(
      'session/invalid-time-zone',
      'clientTimeZone must be UTC or a valid IANA Area/Location name',
      { value: request.clientTimeZone },
    )
  }
  return { kind: 'user', rpcId: request.requestId, clientTimeZone, ...profile }
}

/**
 * Resolve an edit target: a user-authored `user/message` that no later rewind
 * discarded, and the seq the rewind cuts at — the `turn/start` of a turn the
 * message opened, or the message itself when it joined a turn another
 * user-authored message opened (steering).
 * @throws RemoteError `session/edit-unavailable` for any other seq.
 */
function editTarget(
  session: Pick<Agent['session'], 'seq' | 'eventAt'>,
  request: SessionEditRequest,
): { message: UserMessage; cut: SessionSeq } {
  const unavailable = (): RemoteError => new RemoteError(
    'session/edit-unavailable',
    `seq ${String(request.messageSeq)} is not a current user prompt of session "${request.sessionId}"`,
    { sessionId: request.sessionId, messageSeq: request.messageSeq },
  )
  if (!Number.isSafeInteger(request.messageSeq) || request.messageSeq < 0 || request.messageSeq >= session.seq) {
    throw unavailable()
  }
  const seq = SessionSeq(request.messageSeq)
  const event = session.eventAt(seq)
  if (event?.type !== 'user/message' || event.data.source.kind !== 'user') throw unavailable()
  for (let index = session.seq - 1; index > seq; index--) {
    const later = session.eventAt(SessionSeq(index))
    if (later?.type === 'session/rewind' && later.data.seq <= seq) throw unavailable()
  }
  for (let index = seq - 1; index >= 0; index--) {
    const earlier = session.eventAt(SessionSeq(index))
    if (earlier?.type === 'turn/start') return { message: event.data, cut: earlier.seq }
    if (earlier?.type === 'turn/end') break
    if (earlier?.type === 'user/message' && earlier.data.source.kind === 'user') return { message: event.data, cut: seq }
  }
  throw unavailable()
}

/**
 * The messages a user typed from `cut` on, still current or queued, that an editing device was not showing.
 * @param events - the session log.
 * @param cut - where the edit rewinds to.
 * @param seen - ids of the messages that device showed, and the one it replaces.
 * @returns them in log order, each with the tools its answer ran.
 */
function unseenMessages(
  events: readonly SessionEvent[], cut: number, seen: ReadonlySet<unknown>,
): { message: UserMessage; ran: string[] }[] {
  const found = new Map<string, { message: UserMessage; seq: number; ran: Set<string> }>()
  const queued = new Map<string, UserMessage[]>()
  let answering: Set<string> | undefined
  for (const event of events) {
    if (event.type === 'tool/call') answering?.add(event.data.name)
    if (event.type === 'session/rewind') {
      for (const [id, entry] of found) if (entry.seq >= event.data.seq) found.delete(id)
      continue
    }
    let added: readonly UserMessage[] = event.type === 'user/message' ? [event.data] : []
    if (event.type === 'agent/inbox/spliced') {
      const { target, start, removedCount = 0, inserted, outcome } = event.data
      const list = queued.get(target) ?? []
      queued.set(target, list)
      const removed = list.splice(start, removedCount, ...inserted)
      if (outcome === 'canceled') for (const message of removed) found.delete(message.id)
      added = inserted
    }
    for (const message of added) {
      if (message.source.kind !== 'user') continue
      const ran = found.get(message.id)?.ran ?? new Set<string>()
      found.set(message.id, { message, seq: event.seq, ran })
      if (event.type === 'user/message') answering = ran
    }
  }
  const waiting = new Set([...queued.values()].flat().map(message => message.id))
  return [...found.values()]
    .filter(({ message, seq }) => (seq >= cut || waiting.has(message.id)) && !seen.has(message.id))
    .map(({ message, ran }) => ({ message, ran: [...ran] }))
}

/**
 * Resolve a retry target: the `turn/end` of the Session's latest turn when it
 * ended in a failure and no later turn or rewind followed it.
 * @throws RemoteError `session/retry-unavailable` otherwise.
 */
function retryTarget(session: Agent['session'], sessionId: SessionId): Extract<TurnEndReason, { kind: 'error' }> {
  for (let index = session.seq - 1; index >= 0; index--) {
    const event = session.eventAt(SessionSeq(index))
    if (event?.type === 'turn/end') {
      if (event.data.reason.kind === 'error') return event.data.reason
      break
    }
    if (event?.type === 'turn/start' || event?.type === 'session/rewind') break
  }
  throw new RemoteError(
    'session/retry-unavailable',
    `the latest turn of session "${sessionId}" did not end in a failure`,
    { sessionId },
  )
}

/** Replace the text blocks of a prompt with `text` at the first text position, keeping attachments. */
function editedContent(content: UserMessage['content'], text: string): UserMessage['content'] {
  const edited: UserMessage['content'][number][] = []
  let placed = false
  for (const block of content) {
    if (block.type !== 'text') edited.push(block)
    else if (!placed) {
      edited.push({ type: 'text', text })
      placed = true
    }
  }
  if (!placed) edited.push({ type: 'text', text })
  return edited
}

/** Whether a goal change can arm automatic goal rounds, which then run as turns of the Session. */
function startsGoalRounds(change: SessionGoalChange): boolean {
  return change.kind === 'create' || change.kind === 'edit' || change.kind === 'resume'
}

/** Implements Session business commands delegated by the Session Controller Remote service. */
export class SessionCommandController {
  /**
   * Sessions this device is applying an input for that it took from the account's inbox: it already claimed them,
   * so the input runs here and is never forwarded back to the session's always-on home.
   */
  private readonly applyingForwarded = new Map<SessionId, number>()

  /** Sessions a move is copying: a second move of one would write a second copy beside the first. */
  private readonly moving = new Set<SessionId>()

  /**
   * @param ctx - Host context carrying Agent, model, attachment, title, and Workspace services.
   * @param agents - sole owner of create, resume, and Session-local model selection.
   * @param defaultCwd - project directory used when create names neither a Workspace nor a cwd.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly defaultCwd: string,
  ) {}

  /**
   * Create or idempotently adopt one ordinary Session. A new Session joins the named workspace; an adopted one that
   * another workspace already files stays in that workspace.
   * @param request - requested identity, location, and Agent preset.
   * @returns the Session identity and resolved preset when configured.
   */
  async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new RemoteError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both', {})
    }
    const sessionId = request.sessionId ?? brandString<SessionId>(`session-${randomUUID()}`)
    let workspace: Workspace | undefined
    const workspaceId = request.workspaceId ?? (request.cwd === undefined ? this.ctx.workspaceRegistry.defaultWorkspaceId : undefined)
    if (workspaceId !== undefined) {
      workspace = this.ctx.workspaceRegistry.get(workspaceId)
      // Another account's Workspace answers as missing, as it does for a move:
      // its directory and Session list are not the caller's to add to.
      if (workspace === undefined
        || !(workspace.isBuiltIn || (this.ctx.get('identityUsers')?.mayAccess(workspace.owner) ?? true))) {
        throw new RemoteError('workspace/not-found', `workspace "${workspaceId}" not found`, {
          workspaceId,
        })
      }
    }
    // A named workspace supplies the session's location, including the case
    // where it has none: a workspace with no directory binding hands out no
    // cwd, so its sessions are located by the record alone. Falling through to
    // the default cwd there would plant a machine-local path inside a record
    // that is expected to travel between machines, which is the one thing a
    // pathless workspace exists to avoid. Only a request that names no
    // workspace at all falls back to an explicit or deployment-default cwd.
    const cwd = workspace !== undefined
      ? workspace.path
      : request.cwd ?? this.defaultCwd
    // A chat in a workspace linked to a shared project is the project's members' unless the caller keeps it private;
    // sharing one needs the caller to be a member of the project.
    const project = workspace === undefined || request.private === true
      ? undefined
      : this.ctx.bail('workspace/shared-project', workspace.id)
    if (workspace !== undefined && project !== undefined && !this.agents.callerMayAccess({ project })) {
      throw new RemoteError('workspace/not-found', `workspace "${workspace.id}" not found`, { workspaceId: workspace.id })
    }
    let adopted: Agent
    try {
      adopted = await this.agents.ensureSession(
        sessionId,
        cwd,
        request.sessionId !== undefined,
        request.agentPreset,
        project,
      )
    } catch (error) {
      return await this.rejectCreation(sessionId, error)
    }
    // Resuming a session another workspace files leaves it there: a session belongs to one workspace, and moving it
    // is `move`.
    const home = workspace === undefined || request.sessionId === undefined
      ? undefined
      : this.ctx.workspaceRegistry.sessionWorkspace(sessionId)
    if (workspace !== undefined && (home === undefined || home.id === workspace.id)) {
      try {
        await workspace.attachSession(sessionId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${sessionId}" was created but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId, workspaceId: workspace.id },
        )
      }
    }
    const agentPreset = this.agents.presetForSession(adopted.session)
    return { sessionId, ...(agentPreset === undefined ? {} : { agentPreset }) }
  }

  /**
   * Validate and install one Session-local model selection.
   * @param request - Session identity and requested model selection.
   * @returns the normalized selection installed for the Session.
   */
  async selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    // A route only one of the account's desktops serves moves the conversation to that desktop, which installs it; a
    // route this Host serves takes back a conversation such a route had moved there.
    await this.returnFromModelDesktop(request.sessionId, request.provider)
    const moved = await this.moveToModelDesktop(request.sessionId, request.provider)
    const owner = moved ?? await this.claimForChange(request.sessionId)
    if (owner !== undefined) {
      const saw = await this.settingSeen(request.sessionId, 'select-model')
      await this.forward(owner, request.sessionId, 'select-model', 'saw' in request ? request : { ...request, saw })
      await this.rememberDefault(request)
      return {
        selected: {
          provider: request.provider, model: request.model,
          ...request.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(request.reasoningEffort) },
        },
      }
    }
    try {
      return await this.installModel(request)
    } finally {
      await this.endChange(request.sessionId)
    }
  }

  /**
   * Install one reasoning effort on a live Agent's current provider and model for its next request. The selection is
   * recorded like a picked one, but it does not become this device's default for new conversations.
   * @param agent - live Agent that owns the selection.
   * @param effort - adapter-owned effort the current model offers.
   * @returns the installed selection.
   * @throws when the current model does not offer `effort`.
   */
  async selectReasoningEffort(agent: Agent, effort: ReasoningEffortId): Promise<AgentModelSelection> {
    return this.agents.serializeImageAdmission(agent, async () => {
      const current = this.agents.selectionFor(agent).current
      const resolved = await this.ctx.llm.resolveCallConfig({
        provider: current.provider,
        model: current.model,
        reasoningEffort: effort,
      })
      const selected: AgentModelSelection = {
        provider: resolved.provider,
        model: resolved.model,
        ...resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort },
      }
      this.agents.selectForNextRequest(agent, selected)
      return { ...selected }
    })
  }

  private async installModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue> {
    const agent = await this.resolveAgent(request.sessionId)
    return this.agents.serializeImageAdmission(agent, async () => {
      try {
        const resolved = await this.ctx.llm.resolveCallConfig({
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: ReasoningEffortId(request.reasoningEffort) }),
        })
        const selected: AgentModelSelection = {
          provider: resolved.provider,
          model: resolved.model,
          ...(resolved.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: resolved.reasoningEffort }),
        }
        this.agents.selectForNextRequest(agent, selected)
        // A selection another device forwarded is that device's choice; it saves its own default.
        if (!this.applyingForwarded.has(request.sessionId)) await this.saveDefault(selected)
        return { selected: { ...selected } }
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError(
          'session/model-unavailable',
          error instanceof Error ? error.message : String(error),
          { provider: request.provider, model: request.model },
        )
      }
    })
  }

  /**
   * Save a selection made on this device and installed by the device running the conversation as this device's
   * default, when this Host serves its route; a route only that device serves leaves this device's default alone.
   * @param request - the forwarded selection.
   */
  private async rememberDefault(request: SessionSelectModelRequest): Promise<void> {
    if (this.applyingForwarded.has(request.sessionId) || !routeServed(this.ctx, request.provider)) return
    let resolved: Awaited<ReturnType<Context['llm']['resolveCallConfig']>>
    try {
      resolved = await this.ctx.llm.resolveCallConfig({
        provider: request.provider,
        model: request.model,
        ...request.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(request.reasoningEffort) },
      })
    } catch {
      // resolveCallConfig throws for a model or effort this Host's adapter does not offer; such a selection is not
      // this device's default, and the device running the conversation reports the refusal.
      return
    }
    await this.saveDefault({
      provider: resolved.provider,
      model: resolved.model,
      ...resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort },
    })
  }

  /** Save the acting account's default model selection; a failed write is logged and leaves the Session's selection. */
  private async saveDefault(selected: AgentModelSelection): Promise<void> {
    try {
      await this.ctx.agentDefaultModel.saveSelection(selected, this.ctx.get('identityUsers')?.actingUser()?.id)
    } catch (error) {
      this.ctx.logger.warn(
        `session-controller: model selection changed for the Session but the default was not saved: ${String(error)}`,
      )
    }
  }

  /**
   * Normalize and append a user-owned Session title.
   * @param request - Session identity and proposed title.
   * @returns the accepted title and durable event sequence.
   */
  async rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    const owner = await this.claimForChange(request.sessionId)
    if (owner !== undefined) {
      const { events } = await this.readSessionState(request.sessionId)
      await this.forward(owner, request.sessionId, 'rename', 'saw' in request ? request : { ...request, saw: settingOf(events, 'rename') })
      // The writing device appends the title; on a copy that is caught up it lands at the copy's end.
      return { title: request.title.trim(), seq: events.length }
    }
    try {
      return await this.applyRename(request)
    } finally {
      await this.endChange(request.sessionId)
    }
  }

  private async applyRename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    const agent = await this.resolveAgent(request.sessionId)
    const titles = this.ctx.get('sessionTitle')
    if (titles === undefined) {
      throw new RemoteError('gateway/internal', 'renaming is unavailable: this deployment mounts no session-title service', {})
    }
    try {
      const accepted = titles.rename(agent.session, request.title)
      return { title: accepted.title, seq: accepted.eventSeq }
    } catch (error) {
      if (error instanceof SessionTitleInvalidError) {
        throw new RemoteError('session/title-invalid', error.message, { sessionId: request.sessionId })
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to rename session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * The moves between the account's devices this device offers for one synced Session.
   * @param request - Session identity.
   * @returns the offered moves; none for a Session that is not synced, except on an always-on device, which offers
   *   the desktops a new conversation's first input can go to.
   */
  placement(request: SessionPlacementRequest): SessionPlacementValue {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    const placement = handoff === undefined || owner === undefined ? undefined : handoff.placementOf(owner, request.sessionId)
    if (placement === undefined) return {}
    // An always-on Host such as Aeven Web offers the account's desktops. A desktop offers itself and the other
    // desktops; its own row takes back a Session whose next turns run on an always-on device or on a desktop it was
    // moved to, and otherwise marks where they run.
    if (placement.alwaysOnHere) return { desktops: desktopsOf(placement) }
    const elsewhere = placement.home?.alwaysOn === true || placement.home?.pinned === true
    if (!elsewhere && placement.desktops.length === 0) return {}
    const self: SessionDesktopValue = {
      device: placement.device, name: placement.name, present: true, home: !elsewhere, self: true,
    }
    return { desktops: [self, ...desktopsOf(placement)] }
  }

  /**
   * Make this device or one of the account's desktops the home of a synced Session, so its next turns run there.
   * @param request - Session identity and the device to continue on.
   * @returns acceptance.
   * @throws RemoteError `session/agent-busy` while another device runs a turn of the Session, and
   *   `gateway/bad-request` when the Session is not synced on a device that is not always on, or the target desktop is
   *   not the account's or is offline.
   */
  async continueOn(request: SessionContinueOnRequest): Promise<SessionContinueOnValue> {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    const placement = handoff === undefined || owner === undefined ? undefined : handoff.placementOf(owner, request.sessionId)
    if (handoff === undefined || owner === undefined || placement === undefined) {
      throw new RemoteError('gateway/bad-request', 'this conversation is not shared across your devices', {})
    }
    await this.refuseUnreachable(request.sessionId)
    const target = request.target === 'here' ? undefined : placement.desktops.find(desktop => desktop.device === request.device)
    if (request.target === 'desktop' && target === undefined) {
      throw new RemoteError('gateway/bad-request', 'that desktop is not one of your account\'s devices', {})
    }
    if (target !== undefined && !target.present) {
      throw new RemoteError('gateway/bad-request', 'that desktop is offline; choose it once it is on', {})
    }
    const device = target?.device ?? placement.device
    // A move made while a turn runs applies once it ends.
    await handoff.moveTo(owner, request.sessionId, device)
    return { moved: true }
  }

  /**
   * Create a new ordinary Session from one completed-turn prefix. A fork of a shared project's chat belongs to the
   * caller and joins the caller's own workspace linked to the project; any other fork keeps the source's owner and
   * workspace.
   * @param request - source Session and optional event anchor.
   * @returns the new Session identity.
   */
  async fork(request: SessionForkRequest): Promise<SessionForkValue> {
    let atSeq: ReturnType<typeof SessionSeq> | undefined
    try {
      atSeq = request.atSeq === undefined ? undefined : SessionSeq(request.atSeq)
    } catch {
      throw new RemoteError('gateway/bad-request', 'atSeq must be a non-negative safe integer', {})
    }
    using source = await this.observeSource(request, 'fork')
    if (!this.agents.callerMayAccess(source.header)) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
        sessionId: request.sessionId,
      })
    }
    // A private fork inherits an intact prefix. Dropping its hidden beginning would invalidate event references.
    if (source.header.project !== undefined
      && readableFrom(source.events, this.ctx.get('identityUsers')?.historyStart(source.header)) > 0) {
      throw new RemoteError('session/fork-unavailable', 'the fork would include hidden history', { sessionId: request.sessionId })
    }
    const lastSeq = source.events.at(-1)?.seq ?? -1
    const anchoredBoundary = atSeq === undefined
      ? undefined
      : source.events.find(event => event.type === 'turn/end' && event.seq >= atSeq)
    const boundary = anchoredBoundary
      ?? (atSeq === undefined || atSeq > lastSeq
        ? source.events.findLast(event => event.type === 'turn/end')
        : undefined)
    if (boundary === undefined) {
      throw new RemoteError(
        'session/fork-unavailable',
        atSeq !== undefined && atSeq <= lastSeq
          ? `session "${request.sessionId}" has not completed the turn containing event ${String(atSeq)}`
          : `session "${request.sessionId}" has no completed turn to fork from`,
        { sessionId: request.sessionId },
      )
    }
    let cut = SessionLogOffset(boundary.seq + 1)
    while (cut < source.events.length && source.events[cut]?.type !== 'turn/start') {
      cut = SessionLogOffset(cut + 1)
    }
    // A member forking another member's project chat makes a private chat of their own, filed in their own copy of
    // the project; the source's creator neither receives it nor sees it.
    const caller = this.ctx.get('identityUsers')?.actingUser()?.id
    const owner = source.header.project !== undefined && caller !== undefined ? caller : source.header.owner
    let workspace: Workspace | undefined
    try {
      workspace = owner === source.header.owner
        ? await this.forkWorkspace(source.header)
        : this.memberCopy(source.header.project, owner)
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to resolve fork workspace for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    const childId = brandString<SessionId>(`session-${randomUUID()}`)
    await this.createSeededSession(request, 'fork', source, {
      sessionId: childId,
      seed: source.events.slice(0, cut),
      inheritedEventCount: cut,
      cwd: source.header.replica
        ? workspace?.path
        : (owner !== source.header.owner && workspace?.path !== undefined ? workspace.path : source.header.cwd),
      parentSession: source.header.id,
      owner,
    })
    if (workspace !== undefined) {
      try {
        await workspace.attachSession(childId)
      } catch (error) {
        throw new RemoteError(
          'session/workspace-attach-failed',
          `session "${childId}" was forked but could not attach to workspace "${workspace.id}": ${String(error)}`,
          { sessionId: childId, workspaceId: workspace.id },
        )
      }
    }
    return { sessionId: childId }
  }

  /**
   * Move one idle Session into another Workspace, or share it with the project
   * of its own Workspace with `shared`. A Session's cwd is fixed at
   * creation, so the move writes the complete log into a new Session located
   * at the target Workspace's directory, then releases the source's Agent and
   * erases the source with `replacedBy` naming the new Session. The erase
   * removes the source from every list, Workspace, and device of the account,
   * and keeps the memories, files, and other records the new Session still uses.
   * @param request - source Session and target Workspace.
   * @returns the identity of the Session that replaces the source.
   */
  async move(request: SessionMoveRequest): Promise<SessionMoveValue> {
    if (this.moving.has(request.sessionId)) {
      throw new RemoteError('session/agent-busy', 'move rejected', { reason: 'the session is already being moved' })
    }
    this.moving.add(request.sessionId)
    try {
      return await this.moveSource(request)
    } finally {
      this.moving.delete(request.sessionId)
    }
  }

  /** {@link move} once no other move of the same Session runs. */
  private async moveSource(request: SessionMoveRequest): Promise<SessionMoveValue> {
    const workspace = this.ctx.workspaceRegistry.get(request.workspaceId)
    if (workspace === undefined
      || !(workspace.isBuiltIn || (this.ctx.get('identityUsers')?.mayAccess(workspace.owner) ?? true))) {
      throw new RemoteError('workspace/not-found', `workspace "${request.workspaceId}" not found`, {
        workspaceId: request.workspaceId,
      })
    }
    const unavailable = (
      reason: 'same-workspace' | 'missing-directory' | 'subagent' | 'managed-workspace' | 'shared-chat' | 'not-shared',
      message: string,
    ) => new RemoteError('session/move-unavailable', message, { sessionId: request.sessionId, reason })
    // A move that shares the Session may stay in its Workspace: the Session becomes a chat of the Workspace's project.
    if (workspace.sessionIds.includes(request.sessionId) && request.shared !== true) {
      throw unavailable('same-workspace', `session "${request.sessionId}" already belongs to workspace "${workspace.id}"`)
    }
    // A plugin-declared built-in Workspace such as Automations holds only the
    // Sessions its plugin creates: none moves in, and none of its own moves out.
    const managed = (candidate: { readonly isBuiltIn: boolean; readonly isDefault: boolean }): boolean =>
      candidate.isBuiltIn && !candidate.isDefault
    if (managed(workspace)) {
      throw unavailable('managed-workspace', `workspace "${workspace.id}" holds only the sessions its plugin creates`)
    }
    const source = this.ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(request.sessionId))
    if (source !== undefined && managed(source)) {
      throw unavailable('managed-workspace', `session "${request.sessionId}" belongs to managed workspace "${source.id}"`)
    }
    if (await workspace.status() === 'missing-dir') {
      throw unavailable('missing-directory', `workspace "${workspace.id}" directory is missing`)
    }
    const project = request.shared === true ? this.ctx.bail('workspace/shared-project', workspace.id) : undefined
    if (request.shared === true && project === undefined) {
      throw unavailable('not-shared', `workspace "${workspace.id}" is not linked to a shared project`)
    }
    if (this.ctx.agents.get(request.sessionId)?.status === 'running') {
      throw new RemoteError('session/agent-busy', 'move rejected', { reason: 'the session is running a turn' })
    }
    // The erase below stops the source on every device, so a turn another device runs would lose what it writes after
    // the copy.
    if (this.turnAccount(request.sessionId) !== undefined) {
      throw new RemoteError('session/agent-busy', 'move rejected', { reason: 'the session is running a turn on another device' })
    }
    // The copy takes the whole log, and the erase removes every device's copy: a turn another device finished that
    // this device has not imported yet would otherwise be lost.
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner !== undefined) {
      try {
        await this.ctx.get('sessionHandoff')?.fetch(owner, request.sessionId, undefined, true)
      } catch (error) {
        throw new RemoteError(
          'gateway/internal',
          `move source unavailable for session "${request.sessionId}": ${String(error)}`,
          {},
        )
      }
    }
    const observed = await this.observeSource(request, 'move')
    const reach = reachOf(observed.header)
    const movedId = brandString<SessionId>(`session-${randomUUID()}`)
    {
      using source = observed
      if (!this.agents.callerMayAccess(source.header)) {
        throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
          sessionId: request.sessionId,
        })
      }
      if (hasApiSessionSubagentOwner(this.ctx, { header: source.header }, undefined)) {
        throw unavailable('subagent', `session "${request.sessionId}" belongs to a subagent`)
      }
      // Erasing the source would erase every member's copy of the project's chat, and the copy would be one account's.
      if (source.header.project !== undefined) {
        throw unavailable('shared-chat', `session "${request.sessionId}" is a shared project's chat`)
      }
      if (project !== undefined && !this.agents.callerMayAccess({ project })) {
        throw new RemoteError('workspace/not-found', `workspace "${request.workspaceId}" not found`, { workspaceId: request.workspaceId })
      }
      // The whole log moves, and the source's own fork lineage moves with it:
      // the new Session inherits what the source inherited, from the same parent.
      await this.createSeededSession(request, 'move', source, {
        sessionId: movedId,
        seed: source.events,
        inheritedEventCount: source.inheritedEventCount,
        cwd: workspace.path,
        parentSession: source.header.parentSession,
        project,
      })
    }
    try {
      await workspace.attachSession(movedId)
    } catch (error) {
      throw new RemoteError(
        'session/workspace-attach-failed',
        `session "${movedId}" was moved but could not attach to workspace "${workspace.id}": ${String(error)}`,
        { sessionId: movedId, workspaceId: workspace.id },
      )
    }
    try {
      await this.agents.release(request.sessionId)
      // Erased rather than deleted, so account sync removes the source from the account's other devices; without it
      // their copies, and the account's sessions index, bring the source back beside the moved copy.
      if (!await this.persistence().erase(request.sessionId, 'local', movedId)) {
        this.ctx.emit('api-session/removed', request.sessionId, reach)
      }
      // The erased listeners forget these too; awaiting them here has the reply follow the updated Workspace.
      await this.ctx.get('sessionProjectionCache')?.forget(request.sessionId)
      await this.ctx.workspaceRegistry.forgetSession(request.sessionId)
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `session moved to "${movedId}" but the original "${request.sessionId}" could not be deleted: ${String(error)}`,
        {},
      )
    }
    return { sessionId: movedId }
  }

  /**
   * Permanently delete one Session: stop its running turn and live subagents, then erase its subagents'
   * conversations and its own log through `sessionPersistence.erase`, whose `session-persistence/erased` event has
   * every plugin remove its records about them and account sync carry the erase to the account's other devices.
   * Forks are independent Sessions and stay. A Session with a published app is refused before anything stops: the
   * address is public, so its owner takes it down first.
   * @param request - Session identity.
   * @returns acknowledgement once this device erased the Session.
   */
  async delete(request: SessionDeleteRequest): Promise<SessionDeleteValue> {
    const { sessionId } = request
    this.refuseUndeletable(sessionId, await this.accessibleHeader(sessionId))
    await this.erase(sessionId)
    return { deleted: true }
  }

  /**
   * Move one Session to the Trash: it leaves every list but the Trash, keeps its log and every record about it, and
   * is erased as {@link delete} erases it once it has stayed in the Trash for the registry's configured days. A
   * running turn is stopped. The Session must be one {@link delete} accepts, so a Session with a published app or of
   * a subagent is refused here, before it reaches the Trash.
   * @param request - Session identity.
   * @returns acknowledgement once the Session is in the Trash on this device.
   */
  async trash(request: SessionTrashRequest): Promise<SessionTrashValue> {
    const { sessionId } = request
    this.refuseUndeletable(sessionId, await this.accessibleHeader(sessionId))
    const live = this.ctx.agents.get(sessionId)
    if (live?.status === 'running') live.cancel({ kind: 'user' })
    await this.ctx.workspaceRegistry.trashSession(sessionId)
    return { trashed: true }
  }

  /**
   * Take one Session out of the Trash; it returns to its place in its workspace.
   * @param request - Session identity.
   * @returns acknowledgement once the Session is listed again on this device.
   */
  async restore(request: SessionTrashRequest): Promise<SessionRestoreValue> {
    const { sessionId } = request
    await this.accessibleHeader(sessionId)
    await this.ctx.workspaceRegistry.restoreSession(sessionId)
    return { restored: true }
  }

  /**
   * Erase the Sessions whose days in the Trash ran out. A Session that can no longer be erased, such as one that
   * published an app meanwhile, stays in the Trash; the registry announces it again at its next sweep.
   * @param sessionIds - the expired Sessions.
   */
  async eraseExpired(sessionIds: readonly SessionId[]): Promise<void> {
    for (const sessionId of sessionIds) {
      try {
        const header = await this.storedHeader(sessionId)
        if (header === undefined) {
          await this.ctx.workspaceRegistry.forgetSession(sessionId)
          continue
        }
        this.refuseUndeletable(sessionId, header)
        await this.erase(sessionId)
      } catch (error) {
        this.ctx.logger.warn(`session "${sessionId}" stays in the Trash: ${String(error)}`)
      }
    }
  }

  /**
   * Read a Session's header, live or stored.
   * @param sessionId - the Session.
   * @returns its header, or undefined when no Session has the id.
   */
  private async storedHeader(sessionId: SessionId): Promise<SessionHeader | undefined> {
    return this.ctx.agents.get(sessionId)?.session.header ?? (await this.persistence().snapshot(sessionId))?.header
  }

  /**
   * Read the header of a Session the caller may manage: a shared project's Session is deleted, trashed, or restored
   * only by the project's owner or an admin.
   * @param sessionId - the Session.
   * @returns its header.
   * @throws {RemoteError} `session/not-found` when no Session has the id or the caller may not access it.
   */
  private async accessibleHeader(sessionId: SessionId): Promise<SessionHeader> {
    const header = await this.storedHeader(sessionId)
    if (header === undefined || !this.agents.callerMayManage(header)) {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
    return header
  }

  /**
   * Refuse to delete a subagent's Session and one with a published app.
   * @param sessionId - the Session.
   * @param header - its header.
   * @throws {RemoteError} `session/delete-unavailable` when the Session belongs to a subagent or has a published app.
   */
  private refuseUndeletable(sessionId: SessionId, header: SessionHeader): void {
    const live = this.ctx.agents.get(sessionId)
    if (header.origin === 'subagent' || (live !== undefined && hasApiSessionSubagentOwner(this.ctx, live.session, live))) {
      throw new RemoteError('session/delete-unavailable', `session "${sessionId}" belongs to a subagent`, {
        sessionId,
        reason: 'subagent',
      })
    }
    const published = this.ctx.bail('api-session/published-apps', header)
    if (published !== undefined && published.length > 0) {
      throw new RemoteError('session/delete-unavailable', `session "${sessionId}" has a published app`, {
        sessionId,
        reason: 'published-app',
        apps: published,
      })
    }
  }

  /**
   * Stop a deletable Session's turn and live subagents, then erase its subagents' conversations and its own log.
   * @param sessionId - a Session {@link refuseUndeletable} accepted.
   * @returns once this device erased the Session.
   */
  private async erase(sessionId: SessionId): Promise<void> {
    const live = this.ctx.agents.get(sessionId)
    const reach = reachOf(live?.session.header ?? { owner: this.ctx.get('identityUsers')?.actingUser()?.id })
    if (live !== undefined) {
      if (live.status === 'running') live.cancel({ kind: 'user' })
      await this.ctx.get('subagents')?.drainContinuableDescendants([live])
      await this.agents.release(sessionId)
    }
    const failures: string[] = []
    // Children before parents, so no erased parent leaves a child whose lineage names it.
    for (const childId of (await this.subagentDescendants(sessionId)).reverse()) {
      try {
        await this.persistence().erase(childId, 'local')
      } catch (error) {
        failures.push(`${childId}: ${String(error)}`)
      }
    }
    try {
      // A live Session that never wrote its first event has no log; its removal is announced here instead.
      if (!await this.persistence().erase(sessionId, 'local')) this.ctx.emit('api-session/removed', sessionId, reach)
    } catch (error) {
      throw new RemoteError('gateway/internal', `session "${sessionId}" could not be deleted: ${String(error)}`, {})
    }
    if (failures.length > 0) {
      this.ctx.logger.warn(`session "${sessionId}" was deleted, but some of its subagents' conversations stay: ${failures.join('; ')}`)
    }
  }

  /**
   * The stored-session service delete and move need; this controller does not inject it, so a Host without one
   * refuses those operations.
   * @returns the session persistence service.
   * @throws {RemoteError} when no session persistence is mounted.
   */
  private persistence(): SessionPersistence {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) {
      throw new RemoteError('gateway/internal', 'this Host stores no sessions, so it cannot delete or move one', {})
    }
    return persistence
  }

  /**
   * Every stored subagent conversation below one Session, parents before their children.
   * @param rootId - the Session whose subagents are listed.
   * @returns the descendants in breadth-first order.
   */
  private async subagentDescendants(rootId: SessionId): Promise<SessionId[]> {
    const children = new Map<SessionId, SessionId[]>()
    for (const header of await this.persistence().list()) {
      if (header.origin !== 'subagent' || header.parentSession === undefined) continue
      children.set(header.parentSession, [...children.get(header.parentSession) ?? [], header.id])
    }
    const found: SessionId[] = []
    const queue = [rootId]
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      for (const child of children.get(next) ?? []) {
        found.push(child)
        queue.push(child)
      }
    }
    return found
  }

  /**
   * Reject empty content, then admit one prompt after Agent and attachment validation.
   * @param request - Session identity, prompt content, source metadata, and delivery mode.
   * @param resent - account sync submits the prompt a second time; the logged message source records it.
   * @param author - the account device that sent a forwarded prompt; absent for one typed on this device.
   * @returns acknowledgement that the Agent accepted the prompt.
   */
  async prompt(request: SessionPromptRequest, resent = false, author?: SessionInputAuthor): Promise<SessionPromptValue> {
    if (!hasPromptContent(request.content)) {
      throw new RemoteError(
        'gateway/bad-request',
        'prompt content must include non-whitespace text or an attachment',
        {},
      )
    }
    // A shared project's chat takes input from its members only; refused here, before the input is routed to the device
    // running it, as an absent chat.
    const loaded = this.ctx.sessions.get(request.sessionId)
    const project = loaded === undefined ? this.ctx.workspaceRegistry.sessionProject(request.sessionId) : loaded.header.project
    if (project !== undefined && !this.agents.callerMayAccess({ project })) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, { sessionId: request.sessionId })
    }
    const source = userSource(request, resent, author ?? this.localAuthor(), this.sender())
    const live = this.ctx.agents.get(request.sessionId)
    let desktopTurn = false
    if (live !== undefined) {
      const provider = this.agents.selectionFor(live).current.provider
      this.assertModelDesktopOn(request.sessionId, provider)
      await this.moveToModelDesktop(request.sessionId, provider)
      // A shared project's chat runs the turn a member starts on their own desktop for a route only that desktop
      // serves; every other input of the chat goes to the always-on device that runs it.
      desktopTurn = live.session.header.project !== undefined && callsAeven(request.content)
        && this.ctx.get('sessionHandoff')?.publishesRoute(provider) === true
    }
    const owner = await this.claimRunnerAccount(request.sessionId, desktopTurn)
    if (owner !== undefined) {
      const live = this.ctx.get('sessionHandoff')?.liveOf(owner, request.sessionId)
      // A steer names the turn this device shows running there and joins only that turn, as a steer typed there would.
      const turn = request.mode === 'steer' && !resent ? remoteTurn(live) : undefined
      const forwarded = { ...request, ...turn === undefined ? {} : { turn }, ...resent ? { resent: true } : {} }
      // A desktop turn waits on this desktop until the device running the chat now finishes.
      const receipt = await this.forward(owner, request.sessionId, 'prompt', forwarded, desktopTurn)
      return remoteRunning(live) && turn === undefined ? { ...receipt, queued: true } : receipt
    }
    const agent = await this.resolveAgent(request.sessionId)
    // One request is one prompt. The same request can reach this device twice: forwarded through the account inbox
    // to the device running the turn, and again from the typing device's own queue once that turn ends.
    // Admission awaits model and attachment checks, so the log is re-read after each await for a duplicate admitted meanwhile.
    // A message submitted a second time may sit in the log as queued input that was taken but never ran.
    const admitted = (): boolean => resent
      ? heldRequest(agent, request.requestId)
      : loggedRequest(agent.session.snapshotEvents(), request.requestId)
    if (admitted()) return { accepted: true }
    this.assertRouteServed(agent)
    const hasImage = request.content.some(part => part.type === 'image')
    const admit = async (): Promise<SessionPromptValue> => {
      try {
        if (admitted()) return { accepted: true }
        if (hasImage) {
          const current = this.agents.selectionFor(agent).current
          const model = await this.ctx.llm.resolveModelInfo(current.provider, current.model)
          if (model.inputModalities !== undefined && !model.inputModalities.includes('image')) {
            throw new RemoteError(
              'session/attachment-invalid',
              `Model "${current.model}" does not support image input.`,
              { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' },
            )
          }
        }
        // A message sent again carries its blocks as the log stored them: their attachments were admitted then.
        const stored = resent && request.content.every(part => part.type === 'text' || 'attachment' in part)
        const content = stored
          ? request.content as unknown as UserMessage['content']
          : await admitPromptContent(this.ctx.attachments, request.content)
        if (agent.session.header.project !== undefined && !this.agents.callerMayAccess(agent.session.header)) {
          throw new RemoteError('session/not-found', 'shared chat is no longer available', { sessionId: request.sessionId })
        }
        if (admitted()) return { accepted: true }
        const message: UserMessage = createUserMessage({ content, source })
        // In a shared project's chat, a message that does not call Æven is for the other members: it is logged at once
        // and reaches the model only in front of the next call.
        if (agent.session.header.project !== undefined && !callsAeven(content)) agent.session.append('group/message', message)
        else if (request.mode === 'steer' && joinsRunningTurn(agent, messageSender(source)?.account)) agent.steer(message)
        else agent.followup(message)
      } catch (error) {
        if (admitted()) return { accepted: true }
        if (remoteErrorOf(error) !== undefined) throw error
        if (error instanceof AttachmentError) {
          throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
        }
        throw new RemoteError('session/agent-busy', 'prompt rejected', { reason: String(error) })
      }
      return { accepted: true }
    }
    return hasImage ? this.agents.serializeImageAdmission(agent, admit) : admit()
  }

  /**
   * Replace one user prompt's text: stop the running turn, drop queued input,
   * rewind the Session to before the prompt (before its turn when it opened
   * one), and admit the edited prompt as the next turn. Attachments of the
   * original prompt are kept.
   * @param request - Session identity, edited message seq, replacement text, and source metadata.
   * @param author - the account device that sent a forwarded edit; absent for one typed on this device.
   * @returns the committed rewind position.
   */
  async edit(request: SessionEditRequest, author?: SessionInputAuthor): Promise<SessionEditValue> {
    if (request.text.trim().length === 0) {
      throw new RemoteError('gateway/bad-request', 'edited text must include non-whitespace text', {})
    }
    const source = userSource(request, false, author ?? this.localAuthor(), this.sender())
    // A copy shows what it holds now; claiming the session can bring turns its user has not seen.
    const copy = !('seen' in request) && this.ctx.get('sessionHandoff') !== undefined
      && this.ctx.agents.get(request.sessionId) === undefined
      ? await this.shownForEdit(request)
      : undefined
    const owner = await this.claimRunnerAccount(request.sessionId)
    if (owner !== undefined) {
      const { header, events } = await this.readSessionState(request.sessionId)
      const group = events[request.messageSeq]
      if (group?.type === 'group/message') {
        this.assertAuthor(header, group.data, request)
        await this.forward(owner, request.sessionId, 'edit', request)
        return { accepted: true, rewindSeq: events.length }
      }
      this.assertAuthor(header, editTarget({ seq: SessionLogOffset(events.length), eventAt: seq => events[seq] }, request).message, request)
      // The writing device keeps what this one was not showing, so the edit names what it shows from the edit on.
      await this.forward(owner, request.sessionId, 'edit', 'seen' in request ? request : { ...request, ...await this.shownForEdit(request) })
      // The writing device appends the rewind; on a copy that is caught up it lands at the copy's end.
      return { accepted: true, rewindSeq: events.length }
    }
    const agent = await this.resolveAgent(request.sessionId)
    if (hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    this.assertRouteServed(agent)
    const group = groupMessageAt(agent.session, request.messageSeq)
    if (group !== undefined) return this.editGroupMessage(agent, group, request)
    // The same edit can arrive twice, as a forwarded input applied again after a device stopped.
    if (heldRequest(agent, request.requestId)) return { accepted: true, rewindSeq: agent.session.seq }
    const replaced = editTarget(agent.session, request)
    this.assertAuthor(agent.session.header, replaced.message, request)
    // An edit of a copy says what its user was shown; what they did not see is asked again after the edit.
    const { seen } = { ...copy, ...request } as { readonly seen?: unknown }
    const unseen = Array.isArray(seen)
      ? unseenMessages(agent.session.snapshotEvents(), replaced.cut, new Set<unknown>(seen as unknown[]).add(replaced.message.id))
      : []
    agent.cancel({ kind: 'user' })
    await agent.whenIdle()
    let rewindSeq: number | undefined
    try {
      await agent.runMaintenance(() => {
        // Re-resolved inside the idle phase: a concurrent edit may have rewound past the target.
        const target = editTarget(agent.session, request)
        rewindSeq = agent.session.append('session/rewind', { seq: target.cut }).seq
        agent.followup(createUserMessage({ content: editedContent(target.message.content, request.text), source }))
        for (const { message, ran } of unseen) {
          const again = { ...message.source, resent: true, ...ran.length === 0 ? {} : { ranThere: ran } } as MessageSource
          agent.followup(createUserMessage({ content: message.content, source: again }))
        }
        return Promise.resolve()
      })
    } catch (error) {
      if (remoteErrorOf(error) !== undefined) throw error
      throw new RemoteError('session/agent-busy', 'edit rejected', { reason: String(error) })
    }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the resolved maintenance task assigned it
    return { accepted: true, rewindSeq: rewindSeq! }
  }

  /**
   * Tell the caller what it may do with a Session: in a shared project's chat its role decides; elsewhere the owner
   * may do everything.
   * @param request - Session identity.
   * @returns the caller's access.
   * @throws {RemoteError} `session/not-found` when no Session has the id or the caller may not read it.
   */
  async access(request: SessionAccessRequest): Promise<SessionAccessValue> {
    const header = await this.storedHeader(request.sessionId)
    if (header === undefined || !this.agents.callerMayAccess(header)) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, { sessionId: request.sessionId })
    }
    return { access: this.agents.callerMayManage(header) ? 'manage' : 'write' }
  }

  /**
   * Remove one person's message from a shared project's chat. A notice naming who removed it takes the message's place
   * in later model requests, and transcripts hide the message. Only the project's owner or an admin removes; the
   * removal waits for a running turn to end. A message written to the other members without calling Æven is deleted
   * at once instead, by its author too ({@link deleteGroupMessage}).
   * @param request - Session identity and the message's seq.
   * @returns the seq of the committed notice.
   */
  async removeMessage(request: SessionRemoveMessageRequest): Promise<SessionRemoveMessageValue> {
    const unavailable = (reason: string): RemoteError => new RemoteError('session/remove-unavailable', reason, {
      sessionId: request.sessionId, messageSeq: request.messageSeq,
    })
    const header = await this.storedHeader(request.sessionId)
    if (header !== undefined && !this.agents.callerMayAccess(header)) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, { sessionId: request.sessionId })
    }
    const owner = await this.claimForChange(request.sessionId)
    if (owner !== undefined) {
      await this.forward(owner, request.sessionId, 'remove-message', request)
      return { accepted: true as const, seq: request.messageSeq }
    }
    try {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) throw found.error
      const agent = found.agent
      const group = groupMessageAt(agent.session, request.messageSeq)
      if (group !== undefined) return this.deleteGroupMessage(agent, group, request)
      if (!this.agents.callerMayManage(agent.session.header)) {
        throw unavailable('only the owner or an admin of a shared project removes another person\'s message')
      }
      const removedBy = this.sender()
      if (agent.session.header.project === undefined || removedBy === undefined) {
        throw unavailable('only a shared project\'s chat has messages to remove')
      }
      const notice = createUserMessage({
        content: [{ type: 'text', text: 'A member\'s message was removed from this chat.' }],
        source: { kind: 'removal', removedBy },
      })
      await agent.whenIdle()
      try {
        return await agent.runMaintenance(() => {
          if (!this.agents.callerMayManage(agent.session.header)) throw unavailable('chat management permission changed')
          const seq = SessionSeq(request.messageSeq)
          const event = Number.isSafeInteger(request.messageSeq) ? agent.session.eventAt(seq) : undefined
          if (event?.type !== 'user/message' || event.data.source.kind !== 'user' || !agent.session.surface.nodes.includes(seq)) {
            throw unavailable(`seq ${String(request.messageSeq)} is not a person's message in this chat`)
          }
          const appended = agent.session.append('user/message', notice, {
            surfaceOp: { op: 'replace', start: seq, end: seq }, sourceEventSeqs: [seq],
          })
          return Promise.resolve({ accepted: true as const, seq: appended.seq })
        })
      } catch (error) {
        if (remoteErrorOf(error) !== undefined) throw error
        throw new RemoteError('session/agent-busy', 'removal rejected', { reason: String(error) })
      }
    } finally {
      await this.endChange(request.sessionId)
    }
  }

  /**
   * Read a chat's history setting: whether members who join it later read the history from before they joined, and
   * whether the caller may change that. Its owner sets it before inviting anyone too; sharing the chat copies the log
   * and the setting with it.
   * @param request - Session identity.
   * @returns the setting.
   * @throws {RemoteError} `session/not-found` when no Session has the id or the caller may not read it.
   */
  async historySetting(request: SessionHistoryRequest): Promise<SessionHistoryValue> {
    const state = await this.readSessionState(request.sessionId)
    return {
      shared: historyShared(state.events),
      mayChange: this.agents.callerMayManage(state.header),
    }
  }

  /**
   * Set whether members who join a chat later read its history from before they joined, as the chat's owner or, in a
   * shared project, its owner or an admin; a chat not shared yet keeps the setting for when it is. The device running
   * the chat logs the `group/history` event; a setting the chat already has logs nothing.
   * @param request - Session identity and the setting.
   * @returns the setting.
   * @throws {RemoteError} `session/history-unavailable` for a member who does not manage the chat.
   */
  async shareHistory(request: SessionShareHistoryRequest): Promise<SessionHistoryValue> {
    const header = await this.storedHeader(request.sessionId)
    if (header === undefined || !this.agents.callerMayAccess(header)) {
      throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, { sessionId: request.sessionId })
    }
    if (!this.agents.callerMayManage(header)) {
      throw new RemoteError('session/history-unavailable', 'only the chat\'s owner or an admin of its project sets who reads its history', {
        sessionId: request.sessionId,
      })
    }
    const owner = await this.claimForChange(request.sessionId)
    if (owner !== undefined) {
      await this.forward(owner, request.sessionId, 'share-history', request)
      return { shared: request.shared, mayChange: true }
    }
    try {
      const found = await this.agents.resolveAgent(request.sessionId)
      if ('error' in found) throw found.error
      if (!this.agents.callerMayManage(found.agent.session.header)) {
        throw new RemoteError('session/history-unavailable', 'chat management permission changed', { sessionId: request.sessionId })
      }
      const changedBy = this.sender()
      if (changedBy === undefined) {
        throw new RemoteError('session/history-unavailable', 'nobody is signed in to set it', { sessionId: request.sessionId })
      }
      if (historyShared(found.agent.session.snapshotEvents()) !== request.shared) {
        found.agent.session.append('group/history', { shared: request.shared, changedBy })
      }
      return { shared: request.shared, mayChange: true }
    } finally {
      await this.endChange(request.sessionId)
    }
  }

  /**
   * Continue a Session whose latest turn failed: admit a continuation notice as
   * the next turn, so the model resumes on the failed turn's recorded work
   * instead of repeating it. Nothing is rewound.
   * @param request - Session identity.
   * @returns acknowledgement that the notice entered the Agent inbox.
   */
  async retry(request: SessionRetryRequest): Promise<SessionRetryValue> {
    const owner = await this.claimRunnerAccount(request.sessionId)
    if (owner !== undefined) return await this.forward(owner, request.sessionId, 'retry', request)
    const agent = await this.resolveAgent(request.sessionId)
    if (hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    this.assertRouteServed(agent)
    retryTarget(agent.session, request.sessionId)
    try {
      await agent.runMaintenance(() => {
        // Re-resolved inside the idle phase: a concurrent prompt or retry may have started a turn.
        const failure = retryTarget(agent.session, request.sessionId).error
        agent.followup(createUserMessage({
          content: [{
            type: 'text',
            text: `The previous turn stopped because a model request failed (${failure.code}). `
              + 'Everything recorded above, including tool results and file changes, is already in place. '
              + 'Continue the task from where it stopped; do not redo finished work.',
          }],
          source: { kind: 'plugin', plugin: 'api-session-controller', form: 'notice', summary: 'Continued after a failed request' },
        }))
        return Promise.resolve()
      })
    } catch (error) {
      if (remoteErrorOf(error) !== undefined) throw error
      throw new RemoteError('session/agent-busy', 'retry rejected', { reason: String(error) })
    }
    return { accepted: true }
  }

  /**
   * Read one durable image after proving the Session log references it.
   * @param request - Session and attachment identities used for authorization.
   * @returns the durable attachment reference and base64-encoded bytes.
   */
  async attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue> {
    let source: SessionReadState
    try {
      source = await this.readableSessionState(request.sessionId)
    } catch (error) {
      if (error instanceof ApiSessionNotFound) throw error
      throw new RemoteError(
        'gateway/internal',
        `attachment authorization unavailable for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
    const ref = referencedAttachment(source.events, 'image', String(request.attachmentId))
    if (ref === undefined) {
      throw new RemoteError(
        'session/attachment-invalid',
        'Image is not referenced by this session.',
        { reason: 'ATTACHMENT_NOT_REFERENCED' },
      )
    }
    try {
      const stored = await this.ctx.attachments.readImage(ref)
      return {
        attachment: stored.ref,
        data: Buffer.from(stored.data).toString('base64'),
      }
    } catch (error) {
      if (error instanceof AttachmentError) {
        throw new RemoteError('session/attachment-invalid', error.message, { reason: error.code })
      }
      throw new RemoteError('gateway/internal', 'Unable to read image attachment.', {})
    }
  }

  /**
   * Name one stored original after proving the Session log cites it: as a file, as the stored copy of a file a tool
   * result lists among its produced files, or as an image. No bytes are read.
   * @param sessionId - Session whose log must cite the original.
   * @param attachmentId - the original's content address.
   * @returns the original's media type and its name, where the log records one, or undefined when the log does not
   * cite it.
   */
  async referencedOriginal(sessionId: SessionId, attachmentId: string): Promise<{ mediaType: string; name?: string } | undefined> {
    const source = await this.readableSessionState(sessionId)
    const file = referencedAttachment(source.events, 'file', attachmentId)
    if (file !== undefined) return { mediaType: file.mediaType, name: file.name }
    const produced = producedCopyName(source.events, attachmentId)
    if (produced !== undefined) return { mediaType: producedMediaType(produced), name: produced }
    const image = referencedAttachment(source.events, 'image', attachmentId)
    if (image === undefined) return undefined
    return { mediaType: image.mediaType, ...image.name === undefined ? {} : { name: image.name } }
  }

  /**
   * Read one image the addressed Session log cites.
   * @param sessionId - the Session whose log is searched.
   * @param attachmentId - the cited image's reference id.
   * @returns the stored image, or undefined when the log cites no such image.
   */
  async referencedImage(sessionId: SessionId, attachmentId: string): Promise<StoredImageAttachment | undefined> {
    const source = await this.readableSessionState(sessionId)
    const ref = referencedAttachment(source.events, 'image', attachmentId)
    return ref === undefined ? undefined : this.ctx.attachments.readImage(ref)
  }

  /**
   * Mutate one still-pending queue occurrence without resuming a cold Agent.
   * @param request - Session, queue item, and requested mutation.
   * @returns acknowledgement that the queue mutation was applied.
   */
  updateQueue(request: SessionUpdateQueueRequest): SessionUpdateQueueValue | Promise<SessionUpdateQueueValue> {
    if (request.action.kind === 'edit') {
      if (request.action.content.some(block => block.type !== 'text')) {
        throw new RemoteError(
          'session/attachment-invalid',
          'queue edits accept text content only',
          { reason: 'QUEUE_EDIT_NON_TEXT' },
        )
      }
      if (!hasPromptContent(request.action.content)) {
        throw new RemoteError(
          'gateway/bad-request',
          'queue edit content must include non-whitespace text',
          {},
        )
      }
    }
    const owner = this.turnAccount(request.sessionId)
    if (owner !== undefined) return this.forward(owner, request.sessionId, 'queue', request)
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent !== undefined && hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    // Another account's queue reads as one with nothing pending.
    if (agent === undefined || !this.agents.callerMayAccess(agent.session.header)) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const nextTurn = agent.inbox.nextTurn.find(message => message.id === request.itemId)
    const nextStep = agent.inbox.nextStep.find(message => message.id === request.itemId)
    const located = nextTurn === undefined
      ? nextStep === undefined ? undefined : { target: 'next-step' as const, message: nextStep }
      : { target: 'next-turn' as const, message: nextTurn }
    if (located === undefined) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    const { target, message } = located
    // A shared project's member waits under its own name: only the account that queued a message changes it.
    const queuedBy = messageSender(message.source)?.account
    if (queuedBy !== undefined && queuedBy !== this.sender()?.account) {
      throw new RemoteError('session/queue-item-not-found', 'queued item is no longer pending', { itemId: request.itemId })
    }
    if (request.action.kind === 'steer'
      && (target !== 'next-turn' || agent.status !== 'running' || !joinsRunningTurn(agent, queuedBy))) {
      throw new RemoteError('session/steer-unavailable', 'current turn no longer accepts steering', { itemId: request.itemId })
    }
    if (request.action.kind === 'edit') {
      agent.inbox.replace(request.itemId, freezeMessage<UserMessage>({
        ...message,
        content: [...request.action.content],
      }))
    } else {
      agent.inbox.remove(request.itemId)
      if (request.action.kind === 'steer') agent.steer(message)
    }
    return { accepted: true }
  }

  /**
   * Change a Session's goal on the device that writes the Session. Pausing, completing, and clearing write here once
   * this device claims the Session (a synced Session is a read-only copy until claimed), and travel to the device
   * that runs a turn of it otherwise. Creating, editing, and resuming can start goal rounds, so they go where a
   * prompt goes: to the Session's home device first.
   * @param request - Session identity and the change.
   * @returns the goal's new revision when this device applied the change, or the forward receipt.
   * @throws Error when this Host mounts no goal service; the goal service's refusals, such as a stale revision, when
   *   this device applies the change.
   */
  async goal(request: SessionGoalRequest): Promise<SessionGoalValue> {
    const goals = this.ctx.get('goals')
    if (goals === undefined) throw new Error('session.goal needs the goal service, which this Host does not mount')
    const owner = startsGoalRounds(request.change)
      ? await this.claimRunnerAccount(request.sessionId)
      : await this.claimForChange(request.sessionId)
    if (owner !== undefined) {
      await this.forward(owner, request.sessionId, 'goal', request)
      return { delivery: 'forwarded' }
    }
    try {
      const agent = await this.resolveAgent(request.sessionId)
      const { change } = request
      let ref: GoalRef
      switch (change.kind) {
        case 'create': ref = goals.create(agent, change.request); break
        case 'edit': ref = goals.edit(agent, change.ref, change.request); break
        case 'pause': ref = goals.pause(agent, change.ref); break
        case 'resume': ref = goals.resume(agent, change.ref); break
        case 'complete': ref = goals.complete(agent, change.ref); break
        case 'clear': ref = goals.clear(agent, change.ref); break
        default: assertNever(change)
      }
      return { delivery: 'applied', ref: { id: ref.id, revision: ref.revision } }
    } finally {
      await this.endChange(request.sessionId)
    }
  }

  /**
   * Run one slash-command line on the device that writes the Session; a command can start a turn, so the line goes
   * where a prompt goes: to the Session's home device first, else here once this device claims the Session.
   * @param request - Session identity, command line, and composer images.
   * @param signal - caller cancellation; a forwarded line is not cancelled by it.
   * @returns the local execution, an unmatched line, or the forward receipt.
   * @throws Error when this Host mounts no command service.
   */
  async command(request: SessionCommandRequest, signal: AbortSignal): Promise<SessionCommandValue> {
    const commands = this.ctx.get('commands')
    if (commands === undefined) throw new Error('session.command needs the command service, which this Host does not mount')
    const owner = await this.claimRunnerAccount(request.sessionId)
    if (owner !== undefined) {
      await this.forward(owner, request.sessionId, 'command', request)
      return { outcome: { kind: 'forwarded' } }
    }
    try {
      const agent = await this.resolveAgent(request.sessionId)
      const execution = await commands.execute(agent, request.line, request.images, signal)
      return { outcome: execution === undefined ? { kind: 'unmatched' } : { kind: 'executed', execution } }
    } finally {
      await this.endChange(request.sessionId)
    }
  }

  /**
   * Cancel one live ordinary Agent while retaining pending inbox work.
   * @param request - Session whose active Agent turn is cancelled.
   * @returns acknowledgement that cancellation was requested.
   */
  cancel(request: SessionCancelRequest): SessionCancelValue | Promise<SessionCancelValue> {
    const owner = this.turnAccount(request.sessionId)
    if (owner !== undefined) {
      // A forwarded Stop names the turn this device showed, so one that arrives late leaves the next turn running.
      const live = remoteTurn(this.ctx.get('sessionHandoff')?.liveOf(owner, request.sessionId))
      if (live !== undefined) return this.forward(owner, request.sessionId, 'cancel', { ...request, turn: live })
      return this.loggedTurn(request.sessionId).then(turn => this.forward(owner, request.sessionId, 'cancel', { ...request, turn }))
    }
    const agent = this.ctx.agents.get(request.sessionId)
    if (agent === undefined || !this.agents.callerMayAccess(agent.session.header)) {
      throw new RemoteError(
        'session/not-found',
        `session "${request.sessionId}" not found (not attached)`,
        { sessionId: request.sessionId },
      )
    }
    if (hasApiSessionSubagentOwner(this.ctx, agent.session, agent)) {
      throw apiSessionSubagentOwnershipError(request.sessionId)
    }
    const { turn } = request as SessionCancelRequest & { readonly turn?: unknown }
    if (typeof turn !== 'number' || turn === currentTurn(agent.session)) agent.cancel({ kind: 'user' }, { keepInbox: true })
    return { accepted: true }
  }

  /**
   * The turn a running session is on as this device's copy of its log shows it, for a Stop forwarded while the running
   * device's live state has not arrived: the open turn, or the one after the last that ended. A copy that is behind
   * names an earlier turn, which the running device does not stop; it never names a turn that starts later.
   * @param sessionId - the session.
   * @returns the turn number.
   */
  private async loggedTurn(sessionId: SessionId): Promise<number> {
    const attached = this.ctx.sessions.get(sessionId)
    const events = attached !== undefined
      ? attached.snapshotEvents()
      : await inspectApiSession(this.ctx, sessionId).then(inspected => inspected.events, () => [])
    const boundary = events.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')
    if (boundary?.type === 'turn/start') return boundary.data.turn
    return (events.findLast(event => event.type === 'turn/start')?.data.turn ?? 0) + 1
  }

  /**
   * The account's present desktop that serves a route this Host does not, most recently seen first.
   * @param owner - the account.
   * @param provider - the route's provider id.
   * @returns that desktop, or undefined when this Host serves the route or no present desktop publishes it.
   */
  private modelDesktop(owner: string, provider: string): HandoffDesktop | undefined {
    if (routeServed(this.ctx, provider)) return undefined
    return this.ctx.get('sessionHandoff')?.devicesOf(owner)?.desktops
      .find(desktop => desktop.present && desktop.models?.some(group => group.id === provider) === true)
  }

  /**
   * Make the desktop that serves a route this Host does not the conversation's home, so its input goes there.
   * An input another device forwarded here is applied here, and a conversation already homed elsewhere stays there.
   * @param sessionId - the conversation.
   * @param provider - the route its model selection names.
   * @returns the account whose desktop takes the conversation's input, or undefined when it stays on this device.
   */
  private async moveToModelDesktop(sessionId: SessionId, provider: string): Promise<string | undefined> {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (handoff === undefined || owner === undefined || this.applyingForwarded.has(sessionId)) return undefined
    const desktop = this.modelDesktop(owner, provider)
    if (desktop === undefined) return undefined
    if (handoff.homeOf(owner, sessionId)?.device !== desktop.device) await handoff.moveTo(owner, sessionId, desktop.device)
    return owner
  }

  /**
   * On an always-on Host, take back a conversation whose home is a desktop because its previous model's route runs
   * only there, once the user selects a route this Host serves. A desktop the user chose while the previous route was
   * also served here keeps the conversation. The desktop writes the conversation, so this Host usually holds no live
   * Agent for it and reads the previous route from its copy of the log.
   * @param sessionId - the conversation.
   * @param provider - the route being selected.
   */
  private async returnFromModelDesktop(sessionId: SessionId, provider: string): Promise<void> {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (handoff === undefined || owner === undefined || this.applyingForwarded.has(sessionId)) return
    if (!routeServed(this.ctx, provider)) return
    const placement = handoff.placementOf(owner, sessionId)
    if (placement?.alwaysOnHere !== true || placement.home === undefined || placement.home.alwaysOn) return
    const previous = await this.selectedProvider(sessionId)
    if (previous === undefined || routeServed(this.ctx, previous)) return
    await handoff.moveTo(owner, sessionId, placement.device)
  }

  /**
   * The route a conversation's next request uses: the live Agent's selection here, otherwise the last selection or
   * request this device's copy of its log records.
   * @param sessionId - the conversation.
   * @returns the route's provider id, or undefined when the log records neither.
   */
  private async selectedProvider(sessionId: SessionId): Promise<string | undefined> {
    const live = this.ctx.agents.get(sessionId)
    if (live !== undefined) return this.agents.selectionFor(live).current.provider
    const { events } = await this.readSessionState(sessionId)
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index]
      if (event?.type === 'model/selection') return event.data.provider
      if (event?.type === 'request/header') return event.data.header.config.provider
    }
    return undefined
  }

  /**
   * Refuse a prompt typed here for a model only the account's desktops serve while none of them is on, so its user
   * learns now rather than the prompt waiting until such a desktop comes back. A forwarded prompt is not refused.
   * @param sessionId - the conversation.
   * @param provider - the route its model selection names.
   * @throws RemoteError `session/desktop-away` naming the most recently seen desktop that serves the route.
   */
  private assertModelDesktopOn(sessionId: SessionId, provider: string): void {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner === undefined || this.applyingForwarded.has(sessionId) || routeServed(this.ctx, provider)) return
    const serving = (this.ctx.get('sessionHandoff')?.devicesOf(owner)?.desktops ?? [])
      .filter(desktop => desktop.models?.some(group => group.id === provider) === true)
    const last = serving[0]
    if (last === undefined || serving.some(desktop => desktop.present)) return
    throw new RemoteError(
      'session/desktop-away',
      `the model's route "${provider}" runs only on a desktop of the account, and none that serves it is on`,
      { desktop: last.name, provider },
    )
  }

  private assertRouteServed(agent: Agent): void {
    const selection = this.agents.selectionFor(agent).current
    if (!routeServed(this.ctx, selection.provider)) {
      throw new RemoteError(
        'session/model-unavailable',
        `no adapter serves provider "${selection.provider}"; select a model for this session`,
        { provider: selection.provider, model: selection.model },
      )
    }
  }

  /**
   * Select the local runner for a turn-starting input, or return the account whose current runner takes it.
   */
  private runnerAccount(sessionId: SessionId): string | undefined {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner === undefined) return undefined
    return this.ctx.get('sessionHandoff')?.runnerOf(owner, sessionId) === undefined ? undefined : owner
  }

  /**
   * The account whose other device runs a turn of a session that is not attached here, for inputs only a running
   * turn applies (stop, queue edits): such a turn may be known only from the shared index's running mark.
   */
  private turnAccount(sessionId: SessionId): string | undefined {
    const owner = this.runnerAccount(sessionId)
    if (owner !== undefined || this.ctx.agents.get(sessionId) !== undefined) return owner
    const acting = this.ctx.get('identityUsers')?.actingUser()?.id
    if (acting === undefined) return undefined
    return this.ctx.get('sessionHandoff')?.turnElsewhere(acting, sessionId) === undefined ? undefined : acting
  }

  /**
   * Route one browser message to a continuable subagent as a prompt to its parent would be routed: forwarded to the
   * account's device that runs the parent, or, when this device runs it, delivered here after this device claims the
   * child's Session (a synced Session is a read-only copy until claimed) and loads and claims the parent.
   * @param request - the subagent message.
   * @returns where the message goes; `unavailable` when another device runs the child while this one runs the parent.
   * @throws RemoteError the Session-domain failure when the parent cannot be loaded here or the forward fails.
   */
  async prepareSubagentPrompt(request: SubagentPromptRequest): Promise<SubagentPromptPreparation> {
    const owner = await this.claimRunnerAccount(request.parentSessionId)
    if (owner !== undefined) {
      await this.forward(owner, request.parentSessionId, SUBAGENT_PROMPT_OPERATION, request)
      return { kind: 'forwarded' }
    }
    if (await this.claimForChange(request.childSessionId) !== undefined) return { kind: 'unavailable' }
    return { kind: 'local', parent: await this.resolveAgent(request.parentSessionId) }
  }

  /**
   * Take the acting account's claim on a Session for a turn-starting input.
   *
   * A handover records nothing in the Session log: this device's directory for
   * the Session's workspace is derived at execution time from the workspace
   * binding, so there is no path to write.
   * @param sessionId - the Session the input addresses.
   * @param here - the input runs on this device even when the Session's home is another device: a shared project's
   *   turn for a route only this desktop serves.
   * @returns the account whose device keeps writing the Session when this device
   *   hands the input over, or undefined when this device applies it locally.
   * @throws RemoteError `workspace/no-local-directory` when this device claimed a
   *   Session it has no directory to run in; the claim stays in place.
   */
  private async claimRunnerAccount(sessionId: SessionId, here = false): Promise<string | undefined> {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (handoff === undefined || owner === undefined) return undefined
    await this.refuseUnreachable(sessionId)
    // A session that has a home on another device, a desktop it was moved to, gets the input forwarded: that device
    // takes it first, and this device runs it only when that device does not pick it up within the account's input
    // fallback.
    if (!here && !this.applyingForwarded.has(sessionId) && handoff.homeOf(owner, sessionId) !== undefined) {
      // Creating the session here took a claim whose lease the relay still holds for this device; the home device
      // could not take the session while it is held, so the lease goes back before the input travels.
      await handoff.endChange(owner, sessionId)
      return owner
    }
    const runner = handoff.runnerOf(owner, sessionId)
    // Directoryless chats can move between devices without a local folder binding.
    const recordedCwd = runner === undefined
      ? undefined
      : handoff.catalog(owner).find(entry => entry.header.id === sessionId)?.header.cwd
    if (runner !== undefined && recordedCwd !== undefined && !this.hasLocalFolder(sessionId)) return owner
    const claimed = await handoff.claim(owner, sessionId)
    if (!claimed.claimed) return owner
    const agent = await this.resolveAgent(sessionId)
    try {
      // Only the refusal is taken here; execution resolves the directory again for each call.
      sessionDirectory(this.ctx, agent.session)
    } catch (error) {
      if (!(error instanceof WorkingDirectoryUnavailableError)) throw error
      // The claim stands: this device writes the session now, so forwarding would
      // return the input to this device; the refusal names the folder it lacks.
      const placement = this.ctx.workspaceRegistry.placeSession(sessionId)
      throw new RemoteError(
        'workspace/no-local-directory',
        error.reason === 'workspace-unbound'
          ? 'The workspace of this conversation has no folder on this device yet; choose its folder here before sending input'
          : 'The workspace of this conversation has no folder on this device yet: the conversation was written on another device and that workspace has not arrived here',
        {
          sessionId,
          ...(placement.state === 'filed' ? { workspaceId: placement.workspace.id } : {}),
          reason: error.reason,
        },
      )
    }
    return undefined
  }

  /**
   * Take the acting account's claim on a Session before a change that writes its log, such as a model selection
   * or a title. A synced Session is a read-only copy here until this device claims it.
   * @param sessionId - the Session to change.
   * @returns the account whose other device runs a turn of the Session now, or undefined when this device writes it.
   */
  private async claimForChange(sessionId: SessionId): Promise<string | undefined> {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (handoff === undefined || owner === undefined) return undefined
    await this.refuseUnreachable(sessionId)
    return (await handoff.claim(owner, sessionId)).claimed ? undefined : owner
  }

  /**
   * Refuse a change to a Session the caller may not reach before any device claim or forward, answering as
   * resolving the Session does: as an absent one. A Session this Host holds no header of passes, so a synced Session
   * that has not arrived here still reaches its claim.
   * @param sessionId - the Session to change.
   * @throws {RemoteError} `session/not-found`.
   */
  private async refuseUnreachable(sessionId: SessionId): Promise<void> {
    const header = this.ctx.agents.get(sessionId)?.session.header
      ?? (await this.ctx.get('sessionPersistence')?.snapshot(sessionId))?.header
    if (header === undefined || this.agents.callerMayAccess(header)) return
    throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
  }

  /**
   * Give back the hold a change claimed, so the session's next turn can start on any device, including its
   * always-on home. A failure leaves the hold to expire on its own.
   * @param sessionId - the changed Session.
   */
  private async endChange(sessionId: SessionId): Promise<void> {
    const handoff = this.ctx.get('sessionHandoff')
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (handoff === undefined || owner === undefined) return
    await handoff.endChange(owner, sessionId).catch((error: unknown) => {
      this.ctx.logger('session-controller').warn(`giving back a change's hold on ${sessionId} failed: ${String(error)}`)
    })
  }

  /**
   * Whether this device holds a directory to run a Session in, asked before a
   * claim: the folder of a workspace filed here, or, for a Session this device's
   * own log accounts for and no workspace names, the directory it recorded. An
   * imported Session names no workspace here, so its recorded directory is
   * another machine's and does not count.
   */
  private hasLocalFolder(sessionId: SessionId): boolean {
    const placement = this.ctx.workspaceRegistry.placeSession(sessionId)
    if (placement.state === 'filed') {
      return placement.workspace.kind === 'folder' && placement.workspace.path !== undefined
    }
    return placement.state === 'unfiled' && !this.ctx.workspaceRegistry.replicated(sessionId)
  }

  private async forward(
    owner: string, sessionId: SessionId, operation: string, request: unknown, here = false,
  ): Promise<{ accepted: true }> {
    try {
      const handoff = this.ctx.get('sessionHandoff')
      if (handoff === undefined) throw new Error('session handoff is not mounted')
      const credentials = await this.sessionCredentials(owner)
      await handoff.forward(owner, sessionId, {
        operation, request, ...credentials === undefined ? {} : { credentials }, ...here ? { here: true } : {},
      })
    } catch (error) {
      throw new RemoteError('session/agent-busy', 'the device running this conversation could not take the input', { reason: String(error) })
    }
    return { accepted: true }
  }

  /**
   * The session credentials a signed-in client of this user gave this device, which travel with a forwarded input so
   * the device that runs it can make the turn's model requests; a value from the launch environment or a stored file
   * belongs to this device and never travels.
   * @param owner - the forwarding user.
   * @returns the credentials by reference, or undefined when this device holds none for the user.
   */
  private async sessionCredentials(owner: string): Promise<Record<string, string> | undefined> {
    const identity = this.ctx.get('identityUsers')
    const credentials = this.ctx.get('credentials')
    if (identity === undefined || credentials === undefined) return undefined
    const found: Record<string, string> = {}
    for (const ref of identity.credentialRefs()) {
      const hit = await credentials.resolve(ref, owner)
      if (hit?.source === 'session') found[ref] = hit.value
    }
    return Object.keys(found).length === 0 ? undefined : found
  }

  /** This device as the author of input typed on it, once account sync knows its identity. */
  private localAuthor(): SessionInputAuthor | undefined {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    const devices = owner === undefined ? undefined : this.ctx.get('sessionHandoff')?.devicesOf(owner)
    return devices === undefined ? undefined : { device: devices.device, name: devices.name }
  }

  /**
   * Apply an input another device forwarded for a session this device writes, as that device would have applied it.
   * @param sessionId - the session.
   * @param input - the forwarded operation and request.
   * @returns when the input was admitted.
   */
  async applyForwarded(sessionId: SessionId, input: SessionHandoffInput): Promise<void> {
    this.applyingForwarded.set(sessionId, (this.applyingForwarded.get(sessionId) ?? 0) + 1)
    try {
      await this.applyForwardedInput(sessionId, input)
    } finally {
      const left = (this.applyingForwarded.get(sessionId) ?? 1) - 1
      if (left === 0) this.applyingForwarded.delete(sessionId)
      else this.applyingForwarded.set(sessionId, left)
    }
  }

  private async applyForwardedInput(sessionId: SessionId, input: SessionHandoffInput): Promise<void> {
    const request = { ...(input.request as object), sessionId }
    switch (input.operation) {
      // A steer from another device joins the turn running here only when it is the turn that device showed; any other
      // prompt from another device, or one that arrives after that turn ended, becomes its own turn with its own answer.
      case 'prompt': {
        // Account sync marks a prompt it submits a second time; the mark and the shown turn are not part of the client request.
        const { resent, turn, ...prompt } = request as SessionPromptRequest & { readonly resent?: unknown; readonly turn?: unknown }
        const agent = this.ctx.agents.get(sessionId)
        const joins = prompt.mode === 'steer' && resent !== true && typeof turn === 'number'
          && agent?.status === 'running' && currentTurn(agent.session) === turn
        await this.prompt({ ...prompt, mode: joins ? 'steer' : 'queue' }, resent === true, input.author)
        return
      }
      case 'select-model':
        if (!await this.overtaken(sessionId, request, 'select-model')) await this.selectModel(request as SessionSelectModelRequest)
        return
      case 'edit': await this.applyForwardedEdit(request as SessionEditRequest, input.author); return
      case 'rename':
        if (!await this.overtaken(sessionId, request, 'rename')) await this.rename(request as SessionRenameRequest)
        return
      // This device sent input that was never applied.
      case 'failed': {
        const { id, reason, text } = request as unknown as SessionInputNotice
        this.ctx.emit('api-session/input-failed', sessionId, { id, sessionId, reason, text }, this.ctx.get('identityUsers')?.actingUser()?.id)
        return
      }
      case 'share-history': await this.shareHistory(request as SessionShareHistoryRequest); return
      case 'remove-message': await this.removeMessage(request as SessionRemoveMessageRequest); return
      case 'retry': await this.retry(request); return
      case 'queue': await this.updateQueue(request as SessionUpdateQueueRequest); return
      case 'cancel': await this.cancel(request); return
      case 'goal': await this.goal(request as SessionGoalRequest); return
      case 'command':
        // Nothing has run while the session cannot load, so account sync may still apply the command again.
        await this.resolveAgent(sessionId)
        input.started?.()
        await this.command(request as SessionCommandRequest, new AbortController().signal)
        return
      // Routed by the parent Session; the forwarding device validated the request before it travelled.
      case SUBAGENT_PROMPT_OPERATION: {
        const subagents = this.ctx.get('subagents')
        if (subagents === undefined) throw new Error('a forwarded subagent message needs the subagent service')
        await subagents.prompt(input.request as SubagentPromptRequest, new AbortController().signal)
        return
      }
      // A newer device's operation this build does not know is refused rather than guessed.
      default: throw new Error(`unknown forwarded session operation ${JSON.stringify(input.operation)}`)
    }
  }

  /** The setting this device shows, which a forwarded change carries. */
  private async settingSeen(sessionId: SessionId, operation: 'rename' | 'select-model'): Promise<unknown> {
    return settingOf((await this.readSessionState(sessionId)).events, operation)
  }

  /** Whether a change tried again finds the setting changed since its user saw it. */
  private async overtaken(sessionId: SessionId, request: object, operation: 'rename' | 'select-model'): Promise<boolean> {
    const { late, saw } = request as { readonly late?: unknown; readonly saw?: unknown }
    if (late !== true || saw === undefined) return false
    return JSON.stringify(await this.settingSeen(sessionId, operation)) !== JSON.stringify(saw)
  }

  /** What this device shows of a session from an edited message on, and the identity of that message. */
  private async shownForEdit(request: SessionEditRequest): Promise<{ seen: string[]; original?: string }> {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    const { events } = await this.readSessionState(request.sessionId)
    const edited = events[request.messageSeq]
    return {
      seen: [
        ...events.slice(request.messageSeq).flatMap(event => event.type === 'user/message' ? [event.data.id] : []),
        ...owner === undefined ? [] : remoteQueued(this.ctx.get('sessionHandoff')?.liveOf(owner, request.sessionId)),
      ],
      ...edited?.type === 'user/message' ? { original: edited.data.id } : {},
    }
  }

  /** Apply another device's edit; when the message it replaces is gone, its text is asked as a message of its own. */
  private async applyForwardedEdit(request: SessionEditRequest, author: SessionInputAuthor | undefined): Promise<void> {
    try {
      await this.edit(request, author)
    } catch (error) {
      if (remoteErrorOf(error)?.code !== 'session/edit-unavailable') throw error
      const { sessionId, requestId, text, clientTimeZone } = request
      // The edited message stays in the log behind its rewind, and so do its attachments.
      const { original } = request as SessionEditRequest & { readonly original?: unknown }
      const { events } = await this.readSessionState(sessionId)
      const replaced = events.findLast(event => event.type === 'user/message' && event.data.id === original)
      await this.prompt({
        sessionId, requestId, mode: 'queue',
        content: (replaced?.type === 'user/message'
          ? editedContent(replaced.data.content, text)
          : [{ type: 'text', text }]) as SessionPromptRequest['content'],
        ...clientTimeZone === undefined ? {} : { clientTimeZone },
      }, true, author)
    }
  }

  /**
   * Run one change that writes a Session's log on this device: take the acting account's claim, resolve the
   * Session's Agent, run the change, and give the hold back.
   * @param sessionId - the Session to change.
   * @param change - the change, given the live Agent.
   * @returns the change's value, or undefined when another device of the account runs a turn of the Session now.
   * @throws The Session-domain failure when the Agent cannot be resolved, and whatever the change throws.
   */
  async changeLog<T>(sessionId: SessionId, change: (agent: Agent) => Promise<T> | T): Promise<{ value: T } | undefined> {
    if (await this.claimForChange(sessionId) !== undefined) return undefined
    try {
      return { value: await change(await this.resolveAgent(sessionId)) }
    } finally {
      await this.endChange(sessionId)
    }
  }

  /**
   * The signed-in account sending input, with the name and picture its identity authority gives, else those another
   * source of profiles, such as a shared project's member list, gives.
   * @returns the sender, or undefined when nobody is signed in.
   */
  private sender(): MessageSender | undefined {
    const identity = this.ctx.get('identityUsers')
    const user = identity?.actingUser()
    if (identity === undefined || user === undefined) return undefined
    const profile = identity.profileOf(user.id)
    const name = user.displayName ?? profile?.displayName
    const image = user.avatarUrl ?? profile?.avatarUrl
    return { account: user.id, ...name === undefined ? {} : { name }, ...image === undefined ? {} : { image } }
  }

  /**
   * Refuse an edit of another member's message in a shared project's chat: only a message's author edits it.
   * @param header - the edited Session's header.
   * @param message - the message the edit replaces.
   * @param request - the edit.
   */
  /**
   * Change the content of a member's message that did not call Æven, in place: nothing reruns. A copy model history
   * already holds is replaced once no turn runs.
   * @param agent - the Session's Agent.
   * @param group - the `group/message` event.
   * @param request - the edit.
   * @returns the seq of the logged edit.
   */
  private editGroupMessage(agent: Agent, group: SessionEvent<'group/message'>, request: SessionEditRequest): SessionEditValue {
    this.assertAuthor(agent.session.header, group.data, request)
    const events = agent.session.snapshotEvents()
    const current = groupContent(events, group.seq)
    if (current === undefined) {
      throw new RemoteError('session/edit-unavailable', `seq ${String(request.messageSeq)} was deleted`, {
        sessionId: request.sessionId, messageSeq: request.messageSeq,
      })
    }
    const content = editedContent(current, request.text)
    const edited = agent.session.append('group/edit', { seq: group.seq, content })
    const copy = groupCopies([group]).at(0)
    if (copy !== undefined) this.replaceGroupCopy(agent, group.seq, createUserMessage({ content, source: copy.source }))
    return { accepted: true, rewindSeq: edited.seq }
  }

  /**
   * Delete a member's message that did not call Æven: its author, the project's owner or an admin may. A copy model
   * history already holds is replaced by a removal notice once no turn runs.
   * @param agent - the Session's Agent.
   * @param group - the `group/message` event.
   * @param request - the removal.
   * @returns the seq of the logged deletion.
   */
  private deleteGroupMessage(
    agent: Agent, group: SessionEvent<'group/message'>, request: SessionRemoveMessageRequest,
  ): SessionRemoveMessageValue {
    const deletedBy = this.sender()
    const header = agent.session.header
    const author = deletedBy !== undefined && messageSender(group.data.source)?.account === deletedBy.account
    if (deletedBy === undefined || (!author && !this.agents.callerMayManage(header))
      || groupContent(agent.session.snapshotEvents(), group.seq) === undefined) {
      throw new RemoteError('session/remove-unavailable', 'only its author, the owner or an admin deletes a message', {
        sessionId: request.sessionId, messageSeq: request.messageSeq,
      })
    }
    const deleted = agent.session.append('group/delete', { seq: group.seq, deletedBy })
    this.replaceGroupCopy(agent, group.seq, createUserMessage({
      content: [{ type: 'text', text: 'A member\'s message was removed from this chat.' }],
      source: { kind: 'removal', removedBy: deletedBy },
    }))
    return { accepted: true, seq: deleted.seq }
  }

  /**
   * Replace the copy of a member's message in model history, once no turn runs; nothing happens while history holds
   * no copy, since the next call takes the message as it then is.
   * @param agent - the Session's Agent.
   * @param seq - the `group/message` seq.
   * @param replacement - what takes the copy's place.
   */
  private replaceGroupCopy(agent: Agent, seq: SessionSeq, replacement: UserMessage): void {
    if (groupCopySeq(agent.session.snapshotEvents(), seq) === undefined) return
    void agent.whenIdle().then(() => agent.runMaintenance(() => {
      const copy = groupCopySeq(agent.session.snapshotEvents(), seq)
      if (copy !== undefined) {
        agent.session.append('user/message', replacement, { surfaceOp: { op: 'replace', start: copy, end: copy }, sourceEventSeqs: [copy] })
      }
      return Promise.resolve()
    })).catch((error: unknown) => {
      this.ctx.logger('session-controller').warn(`a member's message stays in model history unchanged: ${String(error)}`)
    })
  }

  private assertAuthor(header: SessionHeader, message: UserMessage, request: SessionEditRequest): void {
    const caller = this.ctx.get('identityUsers')?.actingUser()?.id
    if (header.project === undefined || caller === undefined || messageSender(message.source)?.account === caller) return
    throw new RemoteError('session/edit-unavailable', 'only its author edits a message in a shared project\'s chat', {
      sessionId: request.sessionId, messageSeq: request.messageSeq,
    })
  }

  /** Resolve a Session the acting caller drives. */
  private async resolveAgent(sessionId: SessionId): Promise<Agent> {
    const found = await this.agents.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    return found.agent
  }

  private async rejectCreation(sessionId: SessionId, error: unknown): Promise<never> {
    const { SessionPersistenceBusyError } = await import('@aeven/session-persistence')
    if (remoteErrorOf(error) !== undefined) throw error
    if (error instanceof SessionPersistenceBusyError) {
      throw new RemoteError('session/agent-busy', error.message, { reason: error.message })
    }
    if (error instanceof ApiSessionPresetConflict) {
      throw new RemoteError('agent-preset/conflict', error.message, {
        sessionId: error.sessionId,
        requestedPreset: error.requestedPreset,
        ...(error.existingPreset === undefined ? {} : { existingPreset: error.existingPreset }),
      })
    }
    if (error instanceof ApiSessionCwdConflict) {
      throw new RemoteError('session/conflict', error.message, {
        sessionId: error.sessionId,
        requestedCwd: error.requestedCwd ?? null,
        ...(error.existingCwd === undefined ? {} : { existingCwd: error.existingCwd }),
      })
    }
    if (error instanceof ApiSessionSubagentOwnership) {
      throw apiSessionSubagentOwnershipError(error.sessionId)
    }
    if (error instanceof ApiSessionForeign) {
      throw new RemoteError('session/not-found', error.message, { sessionId: error.sessionId })
    }
    throw new RemoteError('gateway/internal', `failed to create session "${sessionId}": ${String(error)}`, {})
  }

  /** Read one Session's log for the acting caller; another account's Session reads as absent. */
  private async readSessionState(sessionId: SessionId): Promise<SessionReadState> {
    const owner = this.ctx.get('identityUsers')?.actingUser()?.id
    if (owner !== undefined) await this.ctx.get('sessionHandoff')?.fetch(owner, sessionId)

    const attached = this.ctx.sessions.get(sessionId)
    const state: SessionReadState = attached !== undefined
      ? { id: attached.id, header: attached.header, events: attached.snapshotEvents() }
      : await inspectApiSession(this.ctx, sessionId)
        .then(inspected => ({ id: inspected.meta.id, header: inspected.meta, events: inspected.events }))
    if (!this.agents.callerMayAccess(state.header)) throw new ApiSessionNotFound(sessionId)
    return state
  }

  /**
   * Read the part of a Session's log the caller may read: from their join on in a shared project's chat that hides its
   * earlier history from members who joined later, otherwise all of it.
   * @param sessionId - the Session.
   * @returns its id, header and readable events.
   * @throws {ApiSessionNotFound} when no Session has the id or the caller may not read it.
   */
  private async readableSessionState(sessionId: SessionId): Promise<SessionReadState> {
    const state = await this.readSessionState(sessionId)
    return { ...state, events: readableEvents(state.events, this.ctx.get('identityUsers')?.historyStart(state.header)) }
  }

  /**
   * Observe the source Session a fork or move copies, mapping a missing Session
   * and any other query failure to the Remote errors both commands report.
   */
  private async observeSource(
    request: { readonly sessionId: SessionId },
    operation: 'fork' | 'move',
  ): Promise<SessionObservation> {
    try {
      return await this.ctx.sessionQuery.observeSession(request.sessionId)
    } catch (error) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, {
          sessionId: request.sessionId,
        })
      }
      throw new RemoteError(
        'gateway/internal',
        `${operation} source unavailable for session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * Create the Session a fork or move produces from the source's log, naming
   * `operation` in the Remote error a creation failure becomes.
   */
  private async createSeededSession(
    request: { readonly sessionId: SessionId },
    operation: 'fork' | 'move',
    source: SessionObservation,
    seeded: {
      readonly sessionId: SessionId
      readonly seed: readonly SessionEvent[]
      readonly inheritedEventCount: ReturnType<typeof SessionLogOffset>
      readonly cwd: string | undefined
      readonly parentSession: SessionId | undefined
      /** The shared project whose members share the new Session; a fork names none. */
      readonly project?: string | undefined
      /** The account the new Session belongs to; the source's owner when absent. */
      readonly owner?: string | undefined
    },
  ): Promise<void> {
    const composition = await this.agents.composeAgent(this.agents.presetForObservation(source))
    try {
      const owner = seeded.owner ?? source.header.owner
      if (owner !== undefined && this.ctx.get('settings')?.accountSections === true) {
        await this.ctx.agentDefaultModel.prepare(owner)
      }
      await this.ctx.llm.prepareAccount()
      const { provider, model } = servedDefault(this.ctx, owner)
      this.agents.own(await this.ctx.agents.create({
        sessionId: seeded.sessionId,
        seed: seeded.seed,
        inheritedEventCount: seeded.inheritedEventCount,
        meta: {
          ...(seeded.cwd === undefined ? {} : { cwd: seeded.cwd }),
          ...(seeded.parentSession === undefined ? {} : { parentSession: seeded.parentSession }),
          isSeeded: true,
          ...(owner === undefined ? {} : { owner }),
          ...(seeded.project === undefined ? {} : { project: seeded.project }),
          ...(composition.agentPreset === undefined
            ? {}
            : { agentPreset: composition.agentPreset }),
        },
        agentOptions: { provider, model },
        setup: composition.setup,
      }))
    } catch (error) {
      throw new RemoteError(
        'gateway/internal',
        `failed to ${operation} session "${request.sessionId}": ${String(error)}`,
        {},
      )
    }
  }

  /**
   * A member's own workspace linked to a shared project here.
   * @param project - the project.
   * @param owner - the member.
   * @returns the workspace, or undefined when the member links none here.
   */
  private memberCopy(project: string | undefined, owner: string | undefined): Workspace | undefined {
    if (project === undefined || owner === undefined) return undefined
    return this.ctx.workspaceRegistry.list().find(workspace => workspace.owner === owner
      && this.ctx.bail('workspace/shared-project', workspace.id) === project)
  }

  private async forkWorkspace(source: SessionHeader): Promise<Workspace | undefined> {
    const workspaces = this.ctx.workspaceRegistry.list()
    const direct = workspaces.find(workspace => workspace.sessionIds.includes(source.id))
    if (direct !== undefined || source.origin !== 'subagent') return direct
    const lineage = await this.ctx.sessionQuery.traceSession(source.id)
    for (const ancestor of lineage.ancestors) {
      const workspace = workspaces.find(candidate => candidate.sessionIds.includes(ancestor.header.id))
      if (workspace !== undefined) return workspace
    }
    return undefined
  }
}

/** Content-block type that can cite an attachment. */
export type AttachmentBlockType = 'image' | 'file'

/** Logged reference carried by each content-block type that can cite an attachment. */
export type AttachmentRefByType = {
  image: ImageAttachmentRef
  file: FileAttachmentRef
}

function attachmentBlockIn<Ref extends { readonly attachmentId: unknown }>(
  content: unknown,
  type: AttachmentBlockType,
  match: (ref: Ref) => boolean,
): Ref | undefined {
  if (!Array.isArray(content)) return undefined
  for (const value of content) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const block = value as { readonly type?: unknown; readonly attachment?: unknown; readonly content?: unknown }
    if (block.type === type && typeof block.attachment === 'object' && block.attachment !== null) {
      const ref = block.attachment as Ref
      if (match(ref)) return ref
    }
    if (block.type === 'tool-result') {
      const nested = attachmentBlockIn(block.content, type, match)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Find a stored file a tool recorded in its result's presentation metadata, such as the film `show_motion` stores
 * for a device that lacks the composition folder: an object carrying a string `attachmentId` and `mediaType`, not
 * an image, and a numeric `bytes`.
 * @param value - the result's `meta`, searched through nested objects and lists.
 * @param match - whether a candidate reference is the requested one.
 * @param depth - nesting levels still searched.
 * @returns the matching reference, or undefined.
 */
function fileRefInMeta<Ref extends { readonly attachmentId: unknown }>(
  value: unknown,
  match: (ref: Ref) => boolean,
  depth = 6,
): Ref | undefined {
  if (depth < 0 || typeof value !== 'object' || value === null) return undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = fileRefInMeta(item, match, depth - 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  if (typeof record.attachmentId === 'string' && typeof record.mediaType === 'string'
    && !record.mediaType.startsWith('image/') && typeof record.bytes === 'number' && match(record as unknown as Ref)) {
    return record as unknown as Ref
  }
  for (const child of Object.values(record)) {
    const found = fileRefInMeta(child, match, depth - 1)
    if (found !== undefined) return found
  }
  return undefined
}

function attachmentInEvent<Ref extends { readonly attachmentId: unknown }>(
  event: SessionEvent,
  type: AttachmentBlockType,
  match: (ref: Ref) => boolean,
): Ref | undefined {
  const data = event.data as {
    readonly content?: unknown
    readonly message?: { readonly content?: unknown }
    readonly inserted?: readonly { readonly content?: unknown }[]
    readonly chunk?: { readonly type?: unknown; readonly block?: unknown }
    readonly meta?: unknown
  }
  const direct = attachmentBlockIn(data.content, type, match)
  if (direct !== undefined) return direct
  const message = attachmentBlockIn(data.message?.content, type, match)
  if (message !== undefined) return message
  if (type === 'file' && event.type === 'tool/result') {
    const recorded = fileRefInMeta(data.meta, match)
    if (recorded !== undefined) return recorded
  }
  // A file added to a settled call after its result is cited by its own event.
  if (type === 'file' && (event.type as string) === 'tool/result-file') {
    const added = fileRefInMeta(event.data, match)
    if (added !== undefined) return added
  }
  for (const inserted of data.inserted ?? []) {
    const found = attachmentBlockIn(inserted.content, type, match)
    if (found !== undefined) return found
  }
  // The stored copy of a local image a reply shows is cited only by the event that recorded it.
  if (type === 'image' && (event.type as string) === 'reply-images/stored') {
    const images = (event.data as { readonly images?: readonly { readonly attachment?: Ref }[] }).images ?? []
    const shown = images.find(image => image.attachment !== undefined && match(image.attachment))
    if (shown?.attachment !== undefined) return shown.attachment
  }
  return event.type === 'assistant/chunk' && data.chunk?.type === 'block-end'
    ? attachmentBlockIn([data.chunk.block], type, match)
    : undefined
}

/**
 * Find the logged reference of one attachment cited by a Session log.
 * @param events - complete Session events.
 * @param type - content-block type carrying the reference.
 * @param attachmentId - opaque attachment identifier.
 * @returns the logged reference, or undefined when the log never cites it.
 */
export function referencedAttachment<T extends AttachmentBlockType>(
  events: readonly SessionEvent[],
  type: T,
  attachmentId: string,
): AttachmentRefByType[T] | undefined {
  for (const event of events) {
    const found = attachmentInEvent<AttachmentRefByType[T]>(event, type, ref => String(ref.attachmentId) === attachmentId)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Whether a Session log already holds the user input one request admitted, queued or run.
 * @param events - the Session's committed events.
 * @param rpcId - the request id the input carries as its source, when the client named one.
 * @returns true when an input with that request id was admitted before.
 */
function loggedRequest(events: readonly SessionEvent[], rpcId: string | undefined): boolean {
  if (rpcId === undefined) return false
  const fromRequest = (message: UserMessage): boolean => isFromRequest(message, rpcId)
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type === 'agent/inbox/spliced' && event.data.inserted.some(fromRequest)) return true
    if ((event?.type === 'user/message' || event?.type === 'group/message') && fromRequest(event.data)) return true
  }
  return false
}

/** The title or model selection a log last set, or null when it set none. */
function settingOf(events: readonly SessionEvent[], operation: 'rename' | 'select-model'): unknown {
  const type: string = operation === 'rename' ? 'session/title' : 'model/selection'
  const data = events.findLast(event => (event.type as string) === type)?.data
  if (data === undefined) return null
  return operation === 'rename' ? (data as { readonly title?: unknown }).title : data
}

/** Whether a request's message ran a step or still waits in the queue. */
function heldRequest(agent: Agent, rpcId: string): boolean {
  const fromRequest = (message: UserMessage): boolean => isFromRequest(message, rpcId)
  return agent.inbox.nextTurn.some(fromRequest) || agent.inbox.nextStep.some(fromRequest)
    || agent.session.snapshotEvents().some(event => (event.type === 'user/message' || event.type === 'group/message') && fromRequest(event.data))
}

function isFromRequest(message: UserMessage, rpcId: string): boolean {
  return message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === rpcId
}

function routeServed(ctx: Context, provider: string): boolean {
  return ctx.llm.listProviders().some(entry => entry.id === provider)
}
