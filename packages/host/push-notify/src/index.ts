/**
 * Tells the Aeven API when a conversation this Host runs wants its owner's attention, so the API can notify the
 * owner's devices: a run that finished or stopped with an error, a request only a person can answer, and a bot run
 * with something to report.
 *
 * The API decides delivery: it holds each device's push registration and holds a notification back while the owner
 * looks at that conversation on one of their devices. This plugin only reports moments, under the conversation
 * owner's Aeven credential, presented in `credentialRefs` order until the API stops answering 401. A report carries a
 * plain-text preview: the start of the last reply for finished and bot-finished, the first question or the approval's
 * reason for needs-input.
 *
 * Moments:
 *
 * - **finished** / **failed**: the agent goes idle after a turn that ended `completed` or `max-tokens` (finished),
 *   or `error` or `blocked` (failed). A turn the reader stopped, or one closed after a crash, reports nothing, and so
 *   does any other turn-end kind a plugin adds.
 * - **needs-input**: an approval, question, or location request stays unanswered for `inputGraceMs`. Answers a
 *   policy gives settle inside that time; only a request waiting on a person reports.
 * - **bot-finished** / **failed**: a bot run settles (`automations/run/settled`). A run with nothing to report
 *   (`quiet`) and a run its owner stopped report nothing. While a run executes in a conversation, that
 *   conversation's own idle moment is left to the run's settlement.
 *
 * Replicas of another device's conversations and subagent conversations never report: the device or parent that
 * runs them does.
 *
 * @module @aeven/push-notify
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@aeven/credentials'
import type { Agent } from '@aeven/agent'
import type { AutomationRun } from '@aeven/automations'
import type { Session, SessionEventMap, SessionId, TurnEndReason } from '@aeven/session'
import type {} from '@aeven/session-title'
import type {} from '@aeven/tool-location'
import type {} from '@aeven/user-approval'
import type {} from '@aeven/user-questions'

export const name = 'push-notify'

/** The longest preview the Aeven API accepts. */
const MAX_PREVIEW_CHARS = 300
export const inject = ['credentials']

/** Where moments are reported and how long a request may wait before it counts as waiting on a person. */
export interface Config {
  /** Aeven API origin, e.g. `https://aeven.io`. */
  apiUrl: string
  /**
   * Credentials holding each owner's Aeven session, presented in order until the API accepts one; defaults to
   * `['AEVEN_TOKEN']`. A Host that stores each account's refresh token names it first, so moments still reach the
   * API after the account's last page has closed and its access token has expired.
   */
  credentialRefs?: string[]
  /** Milliseconds an approval, question, or location request stays unanswered before it reports needs-input. */
  inputGraceMs?: number
  /** Milliseconds one report may take before it is abandoned. */
  requestTimeoutMs?: number
  /** Most characters of a report's preview, at most the API's 300. */
  previewChars?: number
}

export const Config: z<Config> = z.object({
  apiUrl: z.string().required(),
  credentialRefs: z.array(z.string()).default(['AEVEN_TOKEN']),
  inputGraceMs: z.natural().default(3_000),
  requestTimeoutMs: z.natural().default(10_000),
  previewChars: z.natural().min(1).max(MAX_PREVIEW_CHARS).default(180),
})

/** What a report tells the API; the API words the line it shows. */
export type PushMoment = 'finished' | 'needs-input' | 'failed' | 'bot-finished'

/** Body of `POST /api/cloud/push/notify`. */
export interface PushNotification {
  /** Unique per moment; the API sends a repeated id once. */
  readonly id: string
  readonly sessionId: SessionId
  readonly kind: PushMoment
  /** Conversation title, or the bot's name; empty when none exists yet. */
  readonly title: string
  /** Plain-text start of the reply, the question, or the approval's reason; absent when there is none. */
  readonly preview?: string
}

/**
 * Plain text of Markdown for a notification line: code blocks, images and markup dropped, links reduced to their text,
 * lines joined as sentences, and cut at a word boundary with an ellipsis past `max` characters.
 * @param markdown - the source text.
 * @param max - the most characters returned, ellipsis included.
 * @returns the text; empty when nothing readable remains.
 */
export function previewText(markdown: string, max: number): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/gu, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gmu, '')
    .replace(/(\*\*|__|~~|`)/gu, '')
    .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/gu, '$1$2')
    // A heading or list item that ends without punctuation reads as its own sentence on one line.
    .replace(/([^\s.!?:;,…。！？：；，])[ \t]*\n\s*(?=\S)/gu, '$1. ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/u, '')}…`
}

/**
 * The text blocks of an assistant message, joined.
 * @param message - the message.
 * @returns the text; empty for a message of only tool calls or reasoning.
 */
function replyText(message: SessionEventMap['assistant/message']['message']): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/**
 * The moment a turn's end reports once its agent is idle.
 * @param reason - kind of the last turn's end.
 * @returns the moment, or undefined for an end that reports nothing.
 */
function momentOfEnd(reason: TurnEndReason['kind']): PushMoment | undefined {
  switch (reason) {
    case 'completed':
    case 'max-tokens':
      return 'finished'
    case 'error':
    case 'blocked':
      return 'failed'
    case 'aborted':
    case 'interrupted':
      return undefined
    // Turn-end kinds other plugins merge into the map report nothing.
    default:
      return undefined
  }
}

/**
 * Whether a conversation's moments are this Host's to report.
 * @param session - the conversation.
 * @returns false for a replica of another device's log and for a subagent conversation.
 */
function reports(session: Session): boolean {
  return session.header.replica !== true && session.header.origin !== 'subagent'
}

/**
 * Report attention moments of this Host's conversations to the Aeven API.
 * @param ctx - Host context carrying credentials; session titles and automations are read when present.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const apiUrl = config.apiUrl.replace(/\/+$/u, '')
  const refs = (config.credentialRefs as string[]).map(ref => credentialRef(ref))
  const credentials = ctx.credentials
  const logger = ctx.logger('push-notify')
  const stop = new AbortController()
  ctx.effect(() => () => { stop.abort() }, 'push-notify: abort pending reports')

  /**
   * Send one report under the owner's credentials; failures are logged and dropped.
   * @param owner - the conversation owner, or undefined on a Host that authenticates nobody.
   * @param notification - the report.
   */
  const send = async (owner: string | undefined, notification: PushNotification): Promise<void> => {
    const bearers: string[] = []
    for (const ref of refs) {
      const value = (await credentials.resolve(ref, owner).catch(() => undefined))?.value
      if (value !== undefined && !bearers.includes(value)) bearers.push(value)
    }
    // An owner who never signed in to Aeven has no devices to notify.
    if (bearers.length === 0) return
    for (const bearer of bearers) {
      const response = await fetch(`${apiUrl}/api/cloud/push/notify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
        body: JSON.stringify(notification),
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(config.requestTimeoutMs as number)]),
      })
      await response.body?.cancel()
      if (response.status === 401) continue
      if (!response.ok) logger.warn(`the Aeven API refused a ${notification.kind} notification: ${String(response.status)}`)
      return
    }
  }

  /**
   * Report one moment of a conversation without waiting on the API.
   * @param session - the conversation.
   * @param kind - the moment.
   * @param id - the moment's unique id.
   */
  const report = (session: Session, kind: PushMoment, id: string, source?: string): void => {
    const title = ctx.get('sessionTitle')?.get(session)?.title ?? ''
    const preview = source === undefined ? '' : previewText(source, config.previewChars as number)
    const notification: PushNotification = preview === ''
      ? { id, sessionId: session.id, kind, title }
      : { id, sessionId: session.id, kind, title, preview }
    send(session.header.owner, notification).catch((error: unknown) => {
      if (stop.signal.aborted) return
      logger.warn(`a ${kind} notification did not reach the Aeven API: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** Kind and seq of each conversation's last turn end since its agent last went idle. */
  const ends = new Map<SessionId, { kind: TurnEndReason['kind']; seq: number }>()
  /** Text of each conversation's last reply in its current or last turn. */
  const replies = new Map<SessionId, string>()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') replies.delete(session.id)
    if (event.type === 'turn/end') ends.set(session.id, { kind: event.data.reason.kind, seq: event.seq })
    if (event.type === 'assistant/message') {
      const text = replyText(event.data.message)
      if (text.trim() !== '') replies.set(session.id, text)
    }
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    const session = agent.session
    const end = ends.get(session.id)
    ends.delete(session.id)
    if (end === undefined || !reports(session)) return
    if (ctx.get('automations')?.executesRun(session.id) === true) return
    const kind = momentOfEnd(end.kind)
    if (kind === 'finished') report(session, kind, `${session.id}:end:${String(end.seq)}`, replies.get(session.id))
    else if (kind !== undefined) report(session, kind, `${session.id}:end:${String(end.seq)}`)
  })
  ctx.on('session/disposed', (session) => {
    ends.delete(session.id)
    replies.delete(session.id)
  })

  /**
   * Wrap one request waterfall: the request reports needs-input when no answer settles within the grace period.
   * @param agent - the agent whose conversation asks, when the request names one.
   * @param asked - the request's own words for the preview, when it has any.
   * @param next - the rest of the answerer chain.
   * @returns the chain's answer, unchanged.
   */
  const awaitPerson = async <T>(agent: Agent | undefined, asked: string | undefined, next: () => Promise<T>): Promise<T> => {
    const session = agent?.session
    const timer = session === undefined || !reports(session)
      ? undefined
      : setTimeout(() => { report(session, 'needs-input', `${session.id}:input:${randomUUID()}`, asked) }, config.inputGraceMs)
    try {
      return await next()
    } finally {
      clearTimeout(timer)
    }
  }
  ctx.on('approval/request', (req, next) => awaitPerson(req.agent, req.reason, next), { prepend: true })
  ctx.on('user-questions/request', (request, next) => awaitPerson(request.agent, request.questions[0]?.question, next), { prepend: true })
  ctx.on('location/request', (request, next) => awaitPerson(request.agent, undefined, next), { prepend: true })

  ctx.on('automations/run/settled', (run: AutomationRun) => {
    if (run.sessionId === null || run.quiet === true) return
    if (run.status !== 'succeeded' && run.status !== 'failed') return
    const kind: PushMoment = run.status === 'succeeded' ? 'bot-finished' : 'failed'
    const reply = kind === 'bot-finished' ? replies.get(run.sessionId) : undefined
    const preview = reply === undefined ? '' : previewText(reply, config.previewChars as number)
    const base = { id: `bot:${run.id}`, sessionId: run.sessionId, kind, title: run.definition.name }
    send(run.definition.owner, preview === '' ? base : { ...base, preview }).catch((error: unknown) => {
      if (stop.signal.aborted) return
      logger.warn(`a ${kind} notification did not reach the Aeven API: ${error instanceof Error ? error.message : String(error)}`)
    })
  })
}
