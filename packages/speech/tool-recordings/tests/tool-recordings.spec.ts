/** The recording tools: per-step registration by account, list/read/rename results, and fiber-owned registration. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents, type Agent } from '@aeven/agent'
import { ToolCallId } from '@aeven/llm'
import Recordings, { LOCAL_OWNER, recordingId, type RecordingSegment } from '@aeven/recordings'
import { Session, SessionId } from '@aeven/session'
import SystemPrompt from '@aeven/system-prompt'
import ToolRuntime from '@aeven/tools'
import { afterEach, beforeEach, expect, it } from 'vitest'
import * as toolRecordings from '../src/index.ts'

const TOOLS = ['recording_list', 'recording_read', 'recording_rename']
const ORIGINAL_TIME_ZONE = process.env['TZ']
const roots: Context[] = []
const dirs: string[] = []
let counter = 0

beforeEach(() => { process.env['TZ'] = 'UTC' })

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => root.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  if (ORIGINAL_TIME_ZONE === undefined) delete process.env['TZ']
  else process.env['TZ'] = ORIGINAL_TIME_ZONE
})

/**
 * Mount the tool registry, the plugin under test, and, unless left out, a real recordings store.
 * @param withRecordings - whether the Host composes `ctx.recordings`.
 * @returns the root context and the plugin's fiber.
 */
async function mounted(withRecordings = true) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  if (withRecordings) {
    const dataRoot = await mkdtemp(join(tmpdir(), 'avn-tool-recordings-'))
    dirs.push(dataRoot)
    await ctx.plugin(Recordings, { dataRoot })
  }
  const fiber = ctx.plugin(toolRecordings)
  await fiber
  return { ctx, fiber }
}

/**
 * An agent whose session belongs to `owner`, or to nobody.
 * @param owner - the session's signed-in owner.
 * @returns the agent the pre-step and tool calls carry.
 */
function agentOf(owner?: string): Agent {
  const id = SessionId(`recordings-${String(++counter)}`)
  const session = Session.create(id, [], { version: 0, id, createdAt: 1, isSeeded: false, ...owner === undefined ? {} : { owner } })
  return { id, session, options: {}, status: 'running', ctx: new Context() } as unknown as Agent
}

/** Run the pre-step hook the agent loop runs before each model request. */
async function step(ctx: Context, agent: Agent): Promise<void> {
  await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { messages: [], turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
}

/** Run one tool call for `agent` through the registry's validation and execution path. */
async function call(ctx: Context, agent: Agent, name: string, args: unknown) {
  return await ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(`call-${String(++counter)}`),
    name,
    arguments: args,
    agent,
  })
}

/** The text of a settled call. */
function textOf(result: { content: readonly { type: string; text?: string }[] }): string {
  return result.content.map(block => block.text ?? '').join('')
}

/** Save one recording for `owner` and return its id. */
async function save(ctx: Context, owner: string, title: string, segments: RecordingSegment[], startedAt = Date.parse('2026-11-13T09:23:26Z'), durationMs = 65_000) {
  const id = recordingId(randomUUID())
  await ctx.recordings.save(owner, { id, title, startedAt, durationMs, segments })
  return id
}

const registered = (ctx: Context): string[] => TOOLS.filter(name => ctx.tools.get(name) !== undefined)

it('exports a function plugin with the tool injection and no default export', () => {
  expect('default' in toolRecordings).toBe(false)
  expect(toolRecordings.name).toBe('tool-recordings')
  expect(toolRecordings.inject).toEqual(['tools'])
})

it('registers nothing where the Host composes no recordings store', async () => {
  const { ctx } = await mounted(false)
  await step(ctx, agentOf('user-a'))
  expect(registered(ctx)).toEqual([])
})

it('registers the tools once the account has a recording and withdraws them after its last is deleted', async () => {
  const { ctx } = await mounted()
  const agent = agentOf('user-a')
  await step(ctx, agent)
  expect(registered(ctx)).toEqual([])
  const id = await save(ctx, 'user-a', 'Standup', [{ speaker: 'me', offsetMs: 0, text: 'Hello.' }])
  await step(ctx, agent)
  expect(registered(ctx)).toEqual(TOOLS)
  await ctx.recordings.remove('user-a', id)
  await step(ctx, agent)
  expect(registered(ctx)).toEqual([])
})

it('reads only the session account’s recordings, and the local owner’s for a session without one', async () => {
  const { ctx } = await mounted()
  await save(ctx, 'user-a', 'Private to A', [{ speaker: 'me', offsetMs: 0, text: 'A only.' }])
  await step(ctx, agentOf('user-b'))
  expect(registered(ctx)).toEqual([])
  await save(ctx, LOCAL_OWNER, 'Signed out', [{ speaker: 'me', offsetMs: 0, text: 'Local.' }])
  const local = agentOf()
  await step(ctx, local)
  const listed = textOf(await call(ctx, local, 'recording_list', {}))
  expect(listed).toContain('Signed out')
  expect(listed).not.toContain('Private to A')
})

it('lists newest first and filters by title or transcript text', async () => {
  const { ctx } = await mounted()
  const agent = agentOf('user-a')
  const older = await save(ctx, 'user-a', 'Budget review', [{ speaker: 'them', voice: 1, offsetMs: 0, text: 'The Q4 numbers are in.' }], Date.parse('2026-11-12T08:00:00Z'), 9_000)
  const newer = await save(ctx, 'user-a', 'Design sync', [{ speaker: 'me', offsetMs: 0, text: 'Let us ship the sidebar.' }], Date.parse('2026-11-13T09:23:26Z'), 192_000)
  await step(ctx, agent)
  const all = textOf(await call(ctx, agent, 'recording_list', {}))
  expect(all).toBe([
    `- Design sync — 2026-11-13T09:23+00:00, 3 min 12 s (id ${newer})\n  Let us ship the sidebar.`,
    `- Budget review — 2026-11-12T08:00+00:00, 9 s (id ${older})\n  The Q4 numbers are in.`,
  ].join('\n'))
  expect(textOf(await call(ctx, agent, 'recording_list', { query: 'budget' }))).toContain(older)
  const byTranscript = textOf(await call(ctx, agent, 'recording_list', { query: 'SIDEBAR' }))
  expect(byTranscript).toContain(newer)
  expect(byTranscript).not.toContain(older)
  expect(textOf(await call(ctx, agent, 'recording_list', { limit: 1 }))).not.toContain(older)
  expect(textOf(await call(ctx, agent, 'recording_list', { query: 'roadmap' }))).toBe('No saved recording contains “roadmap”.')
})

it('reads a transcript with offsets and speaker names', async () => {
  const { ctx } = await mounted()
  const agent = agentOf('user-a')
  const id = await save(ctx, 'user-a', 'Weekly', [
    { speaker: 'me', offsetMs: 0, text: ' Morning, everyone. ' },
    { speaker: 'them', voice: 2, offsetMs: 12_400, text: 'Hi.' },
    { speaker: 'them', offsetMs: 61_000, text: 'Unlabelled audio.' },
    { speaker: 'me', offsetMs: 70_000, text: '   ' },
    { speaker: 'them', voice: 2, offsetMs: 3_725_000, text: 'Wrapping up.' },
  ], Date.parse('2026-11-13T09:23:26Z'), 3_840_000)
  await step(ctx, agent)
  const result = await call(ctx, agent, 'recording_read', { id })
  expect(result.isError).toBe(false)
  expect(textOf(result)).toBe([
    '# Weekly',
    'Recorded 2026-11-13T09:23+00:00, 1 h 4 min. Speakers: You, Speaker 2, Others.',
    '',
    '[00:00] You: Morning, everyone.',
    '[00:12] Speaker 2: Hi.',
    '[01:01] Others: Unlabelled audio.',
    '[1:02:05] Speaker 2: Wrapping up.',
  ].join('\n'))
})

it('refuses to read an unknown or malformed id', async () => {
  const { ctx } = await mounted()
  const agent = agentOf('user-a')
  await save(ctx, 'user-a', 'Kept', [{ speaker: 'me', offsetMs: 0, text: 'Hi.' }])
  await step(ctx, agent)
  const missing = await call(ctx, agent, 'recording_read', { id: randomUUID() })
  expect(missing.isError).toBe(true)
  expect(textOf(missing)).toContain('call recording_list for the current ids')
  expect((await call(ctx, agent, 'recording_read', { id: '../recordings' })).isError).toBe(true)
})

it('renames a recording and refuses an empty title or an unknown id', async () => {
  const { ctx } = await mounted()
  const agent = agentOf('user-a')
  const id = await save(ctx, 'user-a', 'Meeting transcript', [{ speaker: 'me', offsetMs: 0, text: 'Hi.' }])
  await step(ctx, agent)
  const renamed = await call(ctx, agent, 'recording_rename', { id, title: '  Q4 planning  ' })
  expect(textOf(renamed)).toBe('Renamed the recording to “Q4 planning”.')
  expect((await ctx.recordings.get('user-a', id))?.title).toBe('Q4 planning')
  expect((await call(ctx, agent, 'recording_rename', { id, title: '   ' })).isError).toBe(true)
  expect((await call(ctx, agent, 'recording_rename', { id: randomUUID(), title: 'Ghost' })).isError).toBe(true)
  expect(await ctx.recordings.list('user-a')).toHaveLength(1)
})

it('withdraws the tools with the fiber that registered them', async () => {
  const { ctx, fiber } = await mounted()
  const agent = agentOf('user-a')
  await save(ctx, 'user-a', 'Standup', [{ speaker: 'me', offsetMs: 0, text: 'Hello.' }])
  await step(ctx, agent)
  expect(registered(ctx)).toEqual(TOOLS)
  await fiber.dispose()
  expect(registered(ctx)).toEqual([])
})
