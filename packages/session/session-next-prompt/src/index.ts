/**
 * Next-message suggestion: when a turn the user started has completed and the agent is idle, one auxiliary model call
 * writes the message the user is most likely to send next. The suggestion is logged, so every device that shows the
 * conversation offers the same one, and the next turn clears it.
 * @module @aeven/session-next-prompt
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type {} from '@aeven/agent'
import { BlockAssembler, createUserMessage, ReasoningEffortId } from '@aeven/llm'
import type { ContentBlock, GenerateOptions, Message } from '@aeven/llm'
import type { Session, SessionEvent } from '@aeven/session'
import type { ProjectionDefinition } from '@aeven/session-projection'
import type {} from '@aeven/settings'
import { deadline, MAX_TIMER_DELAY_MS } from '@aeven/timeout'
import type { NextPromptSettings, NextPromptSettingsNamespace } from './types.ts'

export type * from './types.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'session-next-prompt'

/** Services the plugin needs; settings are optional. */
export const inject = ['llm', 'sessions', 'sessionProjections']

/** Timeout reason code of a suggestion call. */
export const NEXT_PROMPT_TIMEOUT_CODE = 'NEXT_PROMPT_TIMEOUT'

/** Settings namespace holding each account's choice. */
export const NEXT_PROMPT_SETTINGS_NAMESPACE: NextPromptSettingsNamespace = 'next-prompt'

/** Schema of one account's choice; suggestions are on until the account turns them off. */
export const NextPromptSettingsSchema: z<NextPromptSettings> = z.object({
  enabled: z.boolean().default(true),
})

/** Plugin configuration; every field is changeable from `cordis.yml`. */
export interface Config {
  /** Latest user messages and replies quoted to the model. */
  maxMessages: number
  /** Cap on the characters quoted from one message; its head and tail are kept. */
  maxMessageChars: number
  /**
   * Cap on the characters quoted from one remembered block; its head is kept. The earliest and the latest block of the
   * conversation are quoted, and 0 quotes none.
   */
  maxRecallChars: number
  /** Word count the model is asked to stay within. */
  maxWords: number
  /** Longest suggestion accepted, in characters; a longer answer is dropped, never cut. */
  maxSuggestionChars: number
  /** Output-token cap of the call. */
  maxOutputTokens: number
  /** Reasoning efforts to request, best first; the first one the route offers is used. */
  reasoningEfforts: string[]
  /** End-to-end deadline of one call in milliseconds. */
  timeoutMs: number
}

/** Validated schema for {@link Config}. */
export const Config: z<Config> = z.object({
  maxMessages: z.natural().min(2).default(4),
  maxMessageChars: z.natural().min(100).default(2000),
  maxRecallChars: z.natural().default(3000),
  maxWords: z.natural().min(1).default(12),
  maxSuggestionChars: z.natural().min(1).default(120),
  maxOutputTokens: z.natural().min(16).default(512),
  reasoningEfforts: z.array(z.string()).default(['off', 'minimal', 'low']),
  timeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(30000),
})

/** The model's answer when no next message is obvious. */
const NOTHING = 'NONE'

/** Tag around what the conversation's requests were told from memory. */
const REMEMBERED = 'remembered'

/** The end of a line that stops before its sentence does: a separator, or an English conjunction with nothing after it. */
const UNFINISHED = /(?:[,;:，、；：]|\b(?:and|but|or|because)|,\s*so)$/iu

const viewSchema = zod.string().min(1).nullable()

/** The suggestion after the last turn and its client view. */
export const nextPromptProjectionDefinition = {
  key: 'nextPrompt',
  stateVersion: 1,
  stateSchema: viewSchema,
  init: () => null,
  apply: (state, event) => {
    switch (event.type) {
      case 'session/next-prompt':
        return event.data.text
      case 'turn/start':
      case 'session/rewind':
        return null
      default:
        // No other event starts a turn, rewinds the history, or suggests a message.
        return state
    }
  },
  wire: { viewSchema, view: state => state },
} satisfies ProjectionDefinition<'nextPrompt', string | null>

/** The system prompt of the call. */
function systemPrompt(config: Config): string {
  return [
    'You predict the next message a user will send in their conversation with an AI assistant.',
    'You receive the end of the conversation as a JSON array; the last entry is the assistant\'s latest reply.',
    `Before it you may receive what the assistant remembers about the user, between <${REMEMBERED}> tags. Use it only to keep names, dates and facts right.`,
    'Write that next message exactly as the user would type it: from the user to the assistant, in the language and tone of the user\'s own messages.',
    'When the reply offers a choice or asks whether to go ahead, answer it the way the user most likely would.',
    `When the reply asks about the user's own life, feelings or opinions, or about a fact only the user knows, answer ${NOTHING}: never state as the user something the conversation and what is remembered do not say.`,
    `When the reply asks nothing, write the most useful next step that follows from it; while the user is telling their own story, answer ${NOTHING}.`,
    `Write a complete message of at most ${String(config.maxWords)} words on one line of plain text, with no quotes, Markdown, or explanation.`,
    `When no next message is clearly likely, such as after a goodbye or a finished request, answer ${NOTHING}.`,
  ].join('\n')
}

/** The text of a message; other blocks are named, not quoted. */
function textOf(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : block.type === 'image' ? ['[image]'] : []).join('\n').trim()
}

/** Keep the head and tail of long text: the subject of a reply opens it and its question closes it. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const half = Math.floor((max - 3) / 2)
  return `${text.slice(0, half)}\n…\n${text.slice(-half)}`
}

/**
 * Quote what the conversation's requests were told from memory: the earliest block, which states who the user is, and
 * the latest, retrieved for the last message.
 * @param messages - the conversation as the model sees it.
 * @param maxChars - the characters kept from the head of each block; 0 quotes none.
 * @returns the quoted blocks, oldest first.
 */
export function quoteRecall(messages: readonly Message[], maxChars: number): string[] {
  if (maxChars === 0) return []
  const blocks = messages
    .filter(message => message.role === 'user' && message.source.kind === 'plugin' && message.source.form === 'recall')
    .map(message => textOf(message.content))
    .filter(text => text !== '')
  const chosen = blocks.length > 2 ? [blocks[0], blocks.at(-1)] : blocks
  return chosen.flatMap(text => text === undefined ? [] : [text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`])
}

/** One quoted message. */
interface Quoted {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/**
 * Quote the end of the conversation: what the user typed, and the last text of each answer.
 * @param messages - the conversation as the model sees it.
 * @param config - the quoting limits.
 * @returns the quoted messages, or undefined when the conversation does not end with a reply's text.
 */
export function quoteConversation(messages: readonly Message[], config: Pick<Config, 'maxMessages' | 'maxMessageChars'>): Quoted[] | undefined {
  const quoted: Quoted[] = []
  for (const message of messages) {
    if (message.role !== 'assistant' && !(message.role === 'user' && message.source.kind === 'user')) continue
    const text = textOf(message.content)
    if (text === '') continue
    if (message.role === 'assistant' && quoted.at(-1)?.role === 'assistant') quoted.pop()
    quoted.push({ role: message.role, text: clip(text, config.maxMessageChars) })
  }
  return quoted.at(-1)?.role === 'assistant' ? quoted.slice(-config.maxMessages) : undefined
}

/**
 * Read the model's answer as one line a composer can hold.
 * @param answer - the model's text.
 * @param maxChars - the longest suggestion accepted.
 * @returns the suggestion, or undefined for no suggestion, one that is too long, one that stops before its sentence
 * does, or one that would run a command.
 */
export function parseSuggestion(answer: string, maxChars: number): string | undefined {
  const line = answer
    .replace(/[\u200B\u202A-\u202E\u2066-\u2069\uFEFF]/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .replace(/^(["'`“«「])(.*)["'`”»」]$/u, '$2')
    .trim()
  if (line === '' || line.replace(/\W+$/u, '').toUpperCase() === NOTHING) return undefined
  return line.length > maxChars || line.startsWith('/') || UNFINISHED.test(line) ? undefined : line
}

/**
 * The turn to suggest after: the last one, when it completed, the user started or steered it, and no suggestion was
 * asked for since.
 * @param events - the session log.
 * @returns the turn number, or undefined.
 */
function suggestibleTurn(events: readonly SessionEvent[]): number | undefined {
  let turn: number | undefined
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event === undefined) break
    if (turn === undefined) {
      if (event.type === 'session/next-prompt-request' || event.type === 'session/rewind') return undefined
      if (event.type !== 'turn/end') continue
      if (event.data.reason.kind !== 'completed') return undefined
      turn = event.data.turn
    } else if (event.type === 'user/message' && event.data.source.kind === 'user') {
      return turn
    } else if (event.type === 'turn/start') {
      return undefined
    }
  }
  return undefined
}

/**
 * Suggest the next message whenever an agent goes idle after a turn the user started.
 * @param ctx - Host context carrying the model runtime, sessions and projections.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const logger = ctx.logger(name)
  const system = systemPrompt(config)
  const active = new Map<Session, AbortController>()
  const inFlight = new Set<Promise<void>>()

  ctx.sessionProjections.register(nextPromptProjectionDefinition)
  ctx.inject(['settings'], (settingsCtx) => {
    // The account's own choice, carried to its other devices.
    settingsCtx.settings.register(NEXT_PROMPT_SETTINGS_NAMESPACE, NextPromptSettingsSchema, { reach: 'account', perAccount: true })
  })

  /** Whether the account the last turn acted for wants suggestions. */
  const wanted = async (session: Session): Promise<boolean> => {
    const value = await ctx.get('settings')?.valueFor(NEXT_PROMPT_SETTINGS_NAMESPACE, session.actor()) as NextPromptSettings | undefined
    return value?.enabled !== false
  }

  /** The first configured reasoning effort the route offers. */
  const effortOf = async (route: { provider: string; model: string }): Promise<ReasoningEffortId | undefined> => {
    try {
      const offered = (await ctx.llm.resolveModelInfo(route.provider, route.model)).reasoning?.efforts
      const effort = config.reasoningEfforts.find(id => offered?.some(entry => entry.id === id) === true)
      return effort === undefined ? undefined : ReasoningEffortId(effort)
    } catch {
      // Only the catalog lookup reaches this: a route the adapter cannot describe is still callable at its own default.
      return undefined
    }
  }

  const suggest = async (session: Session, signal: AbortSignal): Promise<void> => {
    const turn = suggestibleTurn(session.snapshotEvents())
    const header = session.requestHeader()?.config
    if (turn === undefined || header === undefined || !await wanted(session)) return
    const derived = session.deriveMessages()
    const quoted = quoteConversation(derived, config)
    if (quoted === undefined) return
    const remembered = quoteRecall(derived, config.maxRecallChars).map(text => `<${REMEMBERED}>\n${text}\n</${REMEMBERED}>\n\n`).join('')
    const route = { provider: header.provider, model: header.model }
    const effort = await effortOf(route)
    signal.throwIfAborted()
    const messages: Message[] = [createUserMessage({
      content: [{ type: 'text', text: `${remembered}Predict the user's next message after this conversation:\n${JSON.stringify(quoted)}` }],
      source: { kind: 'plugin', plugin: name },
    })]
    using callDeadline = deadline(signal, config.timeoutMs, NEXT_PROMPT_TIMEOUT_CODE)
    const request = {
      system,
      messages,
      maxTokens: config.maxOutputTokens,
      ...effort === undefined ? {} : { reasoningEffort: effort },
    }
    const options: GenerateOptions = { ...route, ...request, sessionId: session.id, signal: callDeadline.signal }
    session.append('session/next-prompt-request', { turn, route, ...request }, { ignorable: true })
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream(options)) {
      callDeadline.signal.throwIfAborted()
      assembler.push(chunk)
    }
    callDeadline.signal.throwIfAborted()
    const { finish } = assembler
    if (finish.kind === 'error' || finish.kind === 'aborted') throw new Error(finish.failure.message)
    if (finish.kind !== 'stop') throw new Error(`the model stopped with ${finish.kind}`)
    const text = parseSuggestion(textOf(assembler.blocks()), config.maxSuggestionChars)
    if (text !== undefined) session.append('session/next-prompt', { turn, text }, { ignorable: true })
  }

  const stop = (session: Session, reason: string): void => {
    active.get(session)?.abort(new Error(reason))
    active.delete(session)
  }

  ctx.on('agent/status', ({ agent, status }) => {
    const { session } = agent
    stop(session, 'the conversation went on')
    if (status !== 'idle' || session.header.origin === 'subagent' || session.header.replica === true) return
    const controller = new AbortController()
    active.set(session, controller)
    const run = suggest(session, controller.signal)
      .catch((error: unknown) => {
        // A suggestion nobody waits for any more is not a failure.
        if (controller.signal.aborted) return
        logger.warn('no suggestion for %s: %s', session.id, error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        inFlight.delete(run)
        if (active.get(session) === controller) active.delete(session)
      })
    inFlight.add(run)
  })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'session/rewind') stop(session, 'the conversation was rewound')
  })
  ctx.on('session/disposed', (session) => { stop(session, 'the session was disposed') })
  ctx.effect(() => async () => {
    for (const session of [...active.keys()]) stop(session, 'session-next-prompt was disposed')
    await Promise.all(inFlight)
  }, 'session-next-prompt: calls in flight')
}
