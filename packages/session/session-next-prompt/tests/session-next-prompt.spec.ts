import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@aeven/agent-loop'
import { mountAgentLoopTestDependencies } from '@aeven/agent-loop-testkit'
import { createAssistantMessage, createUserMessage, ReasoningEffortId } from '@aeven/llm'
import type { MessageSource } from '@aeven/llm'
import { SessionId } from '@aeven/session'
import type { SessionEventMap } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import { MemorySettings } from '../../../settings/settings/tests/memory.ts'
import { maxTokensResponse, MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as nextPrompt from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const reasoning = {
  efforts: [{ id: ReasoningEffortId('off'), name: 'Off' }, { id: ReasoningEffortId('high'), name: 'High' }],
  default: ReasoningEffortId('high'),
}

/** The real agent loop with the plugin mounted over a scripted model. */
async function mount(
  script: ConstructorParameters<typeof MockAdapter>[0],
  options: { enabled?: boolean; config?: Partial<nextPrompt.Config> } = {},
) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  if (options.enabled !== undefined) await ctx.plugin(MemorySettings, { doc: { 'next-prompt': { enabled: options.enabled } } })
  const adapter = new MockAdapter(script, reasoning)
  ctx.llm.registerAdapter(['mock'], adapter)
  const fiber = await ctx.plugin(nextPrompt, Object.assign(nextPrompt.Config(), options.config))
  const agent = ctx.agentLoop.create(SessionId('s'), { provider: 'mock', model: 'mock' })
  const say = async (text: string, source: MessageSource = { kind: 'user' }) => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source }))
    await agent.whenIdle()
  }
  const logged = (type: keyof SessionEventMap) => agent.session.snapshotEvents().filter(event => event.type === type)
  const suggestion = () => ctx.sessionProjections.stateOf(agent.session, 'nextPrompt')
  const calls = async (count: number) => { await vi.waitFor(() => { expect(adapter.requests).toHaveLength(count) }) }
  /** Unloading waits for the calls in flight, so nothing can follow what the log holds afterwards. */
  const settle = async () => { await fiber.dispose() }
  return { adapter, agent, calls, ctx, fiber, logged, say, settle, suggestion }
}

describe('session-next-prompt', () => {
  it('suggests the next message after a completed turn and clears it when the next turn starts', async () => {
    const h = await mount([textResponse('Shall I deploy it?'), textResponse('"Yes, deploy it"'), textResponse('Deployed.'), textResponse('NONE')])
    await h.say('build it')
    await vi.waitFor(() => { expect(h.suggestion()).toBe('Yes, deploy it') })
    const request = h.adapter.requests[1]!
    expect(request).toMatchObject({ provider: 'mock', model: 'mock', reasoningEffort: 'off', maxTokens: 512 })
    expect(JSON.stringify(request.messages)).toContain('Shall I deploy it?')

    await h.say('yes')
    expect(h.suggestion()).toBeNull()
    await h.calls(4)
    await h.settle()
    // The second answer was NONE, so only the first turn has a suggestion.
    expect(h.logged('session/next-prompt')).toHaveLength(1)
  })

  it('logs the exact request and the suggestion as events other builds may ignore, outside the conversation', async () => {
    const h = await mount([textResponse('Shall I deploy it?'), textResponse('Yes, deploy it')])
    await h.say('build it')
    await vi.waitFor(() => { expect(h.logged('session/next-prompt')).toHaveLength(1) })
    const [request] = h.logged('session/next-prompt-request')
    const { system, messages } = h.adapter.requests[1]!
    expect(request).toMatchObject({ ignorable: true, data: { turn: 1, route: { provider: 'mock', model: 'mock' }, system, messages } })
    expect(h.logged('session/next-prompt')[0]).toMatchObject({ ignorable: true, data: { turn: 1, text: 'Yes, deploy it' } })
    expect(JSON.stringify(h.agent.session.deriveMessages())).not.toContain('Yes, deploy it')
  })

  it('quotes what the conversation was told from memory, and asks for no answer the user alone can give', async () => {
    const h = await mount([textResponse('noted'), textResponse('What year was that?'), textResponse('NONE')])
    await h.say('<memory_profile>\nBorn 27 October 1977', { kind: 'plugin', plugin: 'memory-context', form: 'recall' })
    await h.say('we had a talk once')
    await h.calls(3)
    await h.settle()
    const { system, messages } = h.adapter.requests[2]!
    expect(messages).toHaveLength(1)
    expect(JSON.stringify(messages)).toContain('<remembered>\\n<memory_profile>\\nBorn 27 October 1977\\n</remembered>\\n\\nPredict the user\'s next message')
    expect(system).toContain('Before it you may receive what the assistant remembers about the user, between <remembered> tags. Use it only to keep names, dates and facts right.')
    expect(system).toContain('When the reply asks about the user\'s own life, feelings or opinions, or about a fact only the user knows, answer NONE: never state as the user something the conversation and what is remembered do not say.')
    expect(system).toContain('while the user is telling their own story, answer NONE.')
    expect(h.logged('session/next-prompt-request')[0]).toMatchObject({ data: { system, messages } })
    expect(h.logged('session/next-prompt')).toHaveLength(0)
  })

  it('cancels the call when the user goes on, and suggests after the later turn only', async () => {
    const h = await mount([textResponse('one'), 'hang', textResponse('two'), textResponse('go on')])
    await h.say('a')
    await h.calls(2)
    await h.say('b')
    expect(h.adapter.requests[1]!.signal?.aborted).toBe(true)
    await vi.waitFor(() => { expect(h.suggestion()).toBe('go on') })
    expect(h.logged('session/next-prompt')).toHaveLength(1)
  })

  it.each([
    { turn: 'nobody typed', reply: textResponse('done'), source: { kind: 'plugin', plugin: 'automations' } as const },
    { turn: 'was cut off', reply: maxTokensResponse('cut'), source: { kind: 'user' } as const },
  ])('makes no call after a turn that $turn', async ({ reply, source }) => {
    const h = await mount([reply, textResponse('other'), textResponse('other next')])
    await h.say('go', source)
    // Another conversation's suggestion arrives after any call this turn could have made.
    const other = h.ctx.agentLoop.create(SessionId('other'), { provider: 'mock', model: 'mock' })
    other.followup(createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }))
    await vi.waitFor(() => { expect(h.ctx.sessionProjections.stateOf(other.session, 'nextPrompt')).toBe('other next') })
    expect(h.adapter.requests).toHaveLength(3)
    expect(h.logged('session/next-prompt-request')).toHaveLength(0)
  })

  it.each([{ enabled: true, requests: 2 }, { enabled: false, requests: 1 }])('follows the account\'s choice: $enabled', async ({ enabled, requests }) => {
    const h = await mount([textResponse('done'), textResponse('next')], { enabled })
    await h.say('go')
    await h.calls(requests)
    if (enabled) await vi.waitFor(() => { expect(h.suggestion()).toBe('next') })
    await h.settle()
    expect(h.adapter.requests).toHaveLength(requests)
  })

  it('gives up at the deadline without a suggestion', async () => {
    const h = await mount([textResponse('done'), 'hang'], { config: { timeoutMs: 20 } })
    await h.say('go')
    await h.calls(2)
    await vi.waitFor(() => { expect(h.adapter.requests[1]!.signal?.aborted).toBe(true) })
    await h.settle()
    expect(h.logged('session/next-prompt')).toHaveLength(0)
  })

  it('unloading cancels the call in flight and removes the projection', async () => {
    const h = await mount([textResponse('done'), 'hang'])
    await h.say('go')
    await h.calls(2)
    await h.fiber.dispose()
    expect(h.adapter.requests[1]!.signal?.aborted).toBe(true)
    expect(() => h.ctx.sessionProjections.register(nextPrompt.nextPromptProjectionDefinition)).not.toThrow()
  })
})

describe('parseSuggestion', () => {
  it.each([
    ['«Sí,\n publícalo»', 'Sí, publícalo'],
    ['好的，发布吧', '好的，发布吧'],
    [' None. ', undefined],
    ['', undefined],
    ['/compact', undefined],
    ['x'.repeat(120), 'x'.repeat(120)],
    ['x'.repeat(121), undefined],
    ['And I was right about him and the ward, so', undefined],
    ['Yes, and', undefined],
    ['Deploy it because', undefined],
    ['好的，', undefined],
    ['I think so', 'I think so'],
    ['Yes, please', 'Yes, please'],
  ])('reads %j as %j', (answer, expected) => {
    expect(nextPrompt.parseSuggestion(answer, 120)).toBe(expected)
  })
})

describe('quoteRecall', () => {
  const told = (text: string, form: 'recall' | 'notice' = 'recall') => createUserMessage({
    content: [{ type: 'text', text }],
    source: form === 'recall' ? { kind: 'plugin', plugin: 'memory-context', form } : { kind: 'plugin', plugin: 'clock', form, summary: 'time' },
  })
  const typed = createUserMessage({ content: [{ type: 'text', text: 'typed' }], source: { kind: 'user' } })

  it('keeps the earliest and the latest remembered block, oldest first', () => {
    expect(nextPrompt.quoteRecall([told('profile'), typed, told('second'), told('now is noon', 'notice'), told('latest')], 100)).toEqual(['profile', 'latest'])
    expect(nextPrompt.quoteRecall([typed, told('only')], 100)).toEqual(['only'])
  })

  it('keeps the head of a long block within the limit, and quotes none at 0', () => {
    const [block] = nextPrompt.quoteRecall([told(`born 1977 ${'x'.repeat(500)}`)], 100)
    expect(block).toHaveLength(100)
    expect(block).toMatch(/^born 1977 x+…$/u)
    expect(nextPrompt.quoteRecall([told('profile')], 0)).toEqual([])
  })
})

describe('quoteConversation', () => {
  const user = (text: string, source: MessageSource = { kind: 'user' }) => createUserMessage({ content: [{ type: 'text', text }], source })
  const reply = (text: string) => createAssistantMessage({
    content: [{ type: 'text', text }], source: { provider: 'mock', model: 'mock' },
  })
  const limits = { maxMessages: 2, maxMessageChars: 100 }

  it('keeps what the user typed and the last text of each answer, newest last', () => {
    const quoted = nextPrompt.quoteConversation(
      [user('first'), reply('old'), user('second'), user('injected', { kind: 'plugin', plugin: 'context' }), reply('working'), reply('done')], limits)
    expect(quoted).toEqual([{ role: 'user', text: 'second' }, { role: 'assistant', text: 'done' }])
  })

  it('keeps the head and tail of a long message within the limit', () => {
    const [, last] = nextPrompt.quoteConversation([user('go'), reply(`start ${'x'.repeat(500)} end?`)], limits)!
    expect(last!.text.length).toBeLessThanOrEqual(100)
    expect(last!.text).toMatch(/^start [\s\S]* end\?$/u)
  })

  it('has nothing to quote when the conversation does not end with a reply', () => {
    expect(nextPrompt.quoteConversation([reply('done'), user('and?')], limits)).toBeUndefined()
  })
})
