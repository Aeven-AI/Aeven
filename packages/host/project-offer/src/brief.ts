/**
 * The project brief a copy carries: `PROJECT-BRIEF.md`, written by the sender's model from the project's chats, so the
 * recipient's Æven knows the project from its first turn without the chats.
 * @module @aeven/host-project-offer/brief
 */

import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage } from '@aeven/llm'
import type { SessionId } from '@aeven/session/types'

/** The brief's file name in the project folder. */
export const BRIEF_FILE = 'PROJECT-BRIEF.md'

/** The instruction the brief is written under. */
export const BRIEF_SYSTEM = [
  `You write ${BRIEF_FILE}, the file a person reads first after receiving a copy of a project. They have not seen the`,
  'chats below, in which the project was made. Under short Markdown headings, cover: what the project is and who it is',
  'for; how it is built and where things are in its folder; how to run, build and preview it, and its app\'s database and',
  'functions if it has them; the decisions taken and why; what works now and what is still open. Name people by their',
  'role, such as the owner or a client. The copy carries no passwords, API keys or other secret values, so name such a',
  'value only by what it is for. Write in the language of the chats, in at most 600 words, and answer with the file\'s',
  'text only.',
].join('\n')

/** The model route and limits one brief is written with. */
export interface BriefRequest {
  readonly provider: string
  readonly model: string
  /** The chats' text, from {@link import('./chats.ts').briefSource}. */
  readonly source: string
  /** The newest chat, which the call is made for. */
  readonly sessionId: SessionId
  readonly maxTokens: number
  readonly signal: AbortSignal
}

/**
 * Write a project brief with one model call.
 * @param llm - the model service.
 * @param request - the route, the chats' text and the limits.
 * @returns the brief's Markdown.
 * @throws when the call fails, stops early, or answers with no text.
 */
export async function writeBrief(llm: Pick<Context['llm'], 'stream'>, request: BriefRequest): Promise<string> {
  const assembler = new BlockAssembler()
  for await (const chunk of llm.stream({
    provider: request.provider,
    model: request.model,
    system: BRIEF_SYSTEM,
    messages: [createUserMessage({
      content: [{ type: 'text', text: `The project's chats, newest first:\n\n${request.source}` }],
      source: { kind: 'plugin', plugin: 'project-offer' },
    })],
    maxTokens: request.maxTokens,
    sessionId: request.sessionId,
    purpose: 'project-brief',
    signal: request.signal,
  })) {
    request.signal.throwIfAborted()
    assembler.push(chunk)
  }
  const finish = assembler.finish
  if (finish.kind !== 'stop') throw new Error(`project brief: the model stopped with ${finish.kind}`)
  const text = assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('').trim()
  if (text === '') throw new Error('project brief: the model wrote no text')
  return `${text}\n`
}
