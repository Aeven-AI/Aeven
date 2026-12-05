import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { Agent } from '@aeven/agent'
import { MessageId, type GenerateOptions, type StreamChunk } from '@aeven/llm'
import type { SessionId } from '@aeven/session'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { AsyncQueue } from '../src/queue.ts'

/** The scripted Claude Code CLI each test drives: messages it emits and the interrupts it received. */
interface FakeQuery {
  readonly output: AsyncQueue<SDKMessage>
  readonly interrupt: ReturnType<typeof vi.fn>
  /** The options the runtime started the CLI with. */
  readonly options: Record<string, unknown>
}

const queries: FakeQuery[] = []

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const original = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()
  return {
    ...original,
    query: (params: { options: Record<string, unknown> }) => {
      const output = new AsyncQueue<SDKMessage>()
      const fake: FakeQuery = { output, interrupt: vi.fn(() => Promise.resolve()), options: params.options }
      queries.push(fake)
      return Object.assign(output, {
        interrupt: fake.interrupt,
        setModel: () => Promise.resolve(),
        applyFlagSettings: () => Promise.resolve(),
        setPermissionMode: () => Promise.resolve(),
        close: () => { output.end() },
      })
    },
  }
})

const { ClaudeCodeRuntime } = await import('../src/runtime.ts')

type SessionEventListener = (session: unknown, event: unknown) => void

/** A chat the runtime serves: its registered tools and the session-event listeners its scope holds. */
interface Chat {
  readonly agent: Agent
  readonly tools: Map<string, ToolDefinition>
  readonly listeners: Set<SessionEventListener>
  emit(event: unknown): void
}

function chat(): Chat {
  const tools = new Map<string, ToolDefinition>()
  const listeners = new Set<SessionEventListener>()
  const session = { header: { id: 'session-1', cwd: '/tmp/project' } }
  const agent = {
    id: 'session-1' as SessionId,
    session,
    ctx: {
      on: (name: string, listener: SessionEventListener) => {
        if (name !== 'session/event') throw new Error(`unexpected listener ${name}`)
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      tools: {
        register: (tool: ToolDefinition) => {
          tools.set(tool.name, tool)
          return () => { tools.delete(tool.name) }
        },
      },
    },
  } as unknown as Agent
  return {
    agent,
    tools,
    listeners,
    emit: (event) => { for (const listener of listeners) listener(session, event) },
  }
}

function runtimeFor(served: Chat, services: Record<string, unknown> = {}): InstanceType<typeof ClaudeCodeRuntime> {
  const ctx = {
    agents: { get: (id: SessionId) => (id === served.agent.id ? served.agent : undefined) },
    get: (name: string) => services[name],
  } as unknown as Context
  return new ClaudeCodeRuntime(ctx, {
    route: 'claude-code',
    permissionMode: 'default',
    workspaceWritePermissionMode: 'acceptEdits',
    env: {},
    disposeGraceMs: 1000,
    imagePolicy: { maxPixels: 1_000_000, maxBytes: 1_000_000 },
    handoff: { maxChars: 1000, toolTextMaxChars: 100 },
    bridgeExcludedTools: [],
  })
}

function request(served: Chat, text: string): GenerateOptions {
  return {
    model: 'opus',
    sessionId: served.agent.id,
    messages: [{ id: MessageId(`u-${text}`), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }],
  } as GenerateOptions
}

/** The stream events of one Claude API response that calls one of Claude Code's own tools. */
function toolUseResponse(id: string, name: string): SDKMessage[] {
  const event = (body: unknown): SDKMessage => ({ type: 'stream_event', parent_tool_use_id: null, event: body }) as SDKMessage
  return [
    event({ type: 'message_start', message: {} }),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } }),
    event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' } }),
    event({ type: 'content_block_stop', index: 0 }),
    event({ type: 'message_stop' }),
  ]
}

function toolResult(id: string, text: string): SDKMessage {
  return {
    type: 'user',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
  }
}

async function drain(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function execution(served: Chat, callId: string, name: string): ToolRunContext {
  return { agent: served.agent, callId, name, signal: new AbortController().signal } as unknown as ToolRunContext
}

/** Serve one request whose Claude API response calls Claude Code's own Bash tool as `toolu_1`. */
async function streamBashCall(served: Chat, runtime: InstanceType<typeof ClaudeCodeRuntime>): Promise<ToolDefinition> {
  const stream = runtime.stream(request(served, 'compress the film'))
  const first = stream.next()
  await vi.waitFor(() => { expect(queries).toHaveLength(1) })
  for (const message of toolUseResponse('toolu_1', 'Bash')) queries[0]!.output.push(message)
  const rest = drain({ [Symbol.asyncIterator]: () => stream })
  const chunks = [(await first).value as StreamChunk, ...await rest]
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'tool-calls' } })
  const mirror = served.tools.get('Bash')
  if (mirror === undefined) throw new Error('the Bash mirror was not registered')
  return mirror
}

describe('ClaudeCodeRuntime after a chat switches to another route', () => {
  let served: Chat
  let runtime: InstanceType<typeof ClaudeCodeRuntime>

  beforeEach(() => {
    queries.length = 0
    served = chat()
    runtime = runtimeFor(served)
  })

  afterEach(async () => {
    await runtime.disposeAll()
  })

  it('returns the result Claude Code produced for a call it made itself', async () => {
    const mirror = await streamBashCall(served, runtime)
    const outcome = mirror.execute({ command: 'ls' }, execution(served, 'toolu_1', 'Bash'))
    queries[0]!.output.push(toolResult('toolu_1', 'aeven-demo.mp4'))
    await expect(outcome).resolves.toEqual({ text: 'aeven-demo.mp4' })
  })

  it('refuses at once a mirror call from another model while the Claude Code session still runs', async () => {
    const mirror = await streamBashCall(served, runtime)
    await expect(mirror.execute({ command: 'ffprobe film.mp4' }, execution(served, 'call_00_other', 'Bash')))
      .rejects.toThrow('Only Claude Code can run Bash. Switch this chat back to a Claude Code model.')
  })

  it('refuses a second wait on a call whose result a mirror already took', async () => {
    const mirror = await streamBashCall(served, runtime)
    const outcome = mirror.execute({ command: 'ls' }, execution(served, 'toolu_1', 'Bash'))
    queries[0]!.output.push(toolResult('toolu_1', 'done'))
    await outcome
    await expect(mirror.execute({ command: 'ls' }, execution(served, 'toolu_1', 'Bash')))
      .rejects.toThrow('Only Claude Code can run Bash.')
  })

  it('interrupts the running Claude turn when the chat logs a request header for another route', async () => {
    await streamBashCall(served, runtime)
    served.emit({ type: 'request/header', data: { header: { config: { provider: 'aeven-cloud', model: 'Aeven-1.0-Flash' } } } })
    expect(queries[0]!.interrupt).toHaveBeenCalledTimes(1)
  })

  it('leaves the Claude turn running for a request header of its own route', async () => {
    await streamBashCall(served, runtime)
    served.emit({ type: 'request/header', data: { header: { config: { provider: 'claude-code', model: 'opus' } } } })
    expect(queries[0]!.interrupt).not.toHaveBeenCalled()
  })

  it('stops watching the chat once its Claude Code session is disposed', async () => {
    await streamBashCall(served, runtime)
    await runtime.disposeChat(served.agent.id)
    expect(served.listeners.size).toBe(0)
  })
})

describe('ClaudeCodeRuntime folders a chat writes in without asking', () => {
  let runtime: InstanceType<typeof ClaudeCodeRuntime> | undefined

  beforeEach(() => {
    queries.length = 0
  })

  afterEach(async () => {
    await runtime?.disposeAll()
  })

  /** The additional directories the CLI of a chat under `policy` starts with. */
  async function startedWith(policy: Record<string, unknown> | undefined): Promise<unknown> {
    const served = chat()
    runtime = runtimeFor(served, policy === undefined ? {} : { sandboxPolicy: { resolve: () => policy } })
    // The request never finishes: disposing the runtime ends it with the session's closing error.
    runtime.stream(request(served, 'make an app')).next().catch(() => undefined)
    await vi.waitFor(() => { expect(queries).toHaveLength(1) })
    return queries[0]!.options.additionalDirectories
  }

  it("gives Claude Code the policy's additional writable roots under workspace-write", async () => {
    await expect(startedWith({ mode: 'workspace-write', workspaceRoot: '/tmp/project', additionalWritableRoots: ['/home/me/Aeven'] }))
      .resolves.toEqual(['/home/me/Aeven'])
  })

  it('gives none under a read-only policy, or without a policy service', async () => {
    await expect(startedWith({ mode: 'read-only', workspaceRoot: '/tmp/project', additionalWritableRoots: ['/home/me/Aeven'] }))
      .resolves.toEqual([])
    await runtime?.disposeAll()
    queries.length = 0
    await expect(startedWith(undefined)).resolves.toEqual([])
  })
})
