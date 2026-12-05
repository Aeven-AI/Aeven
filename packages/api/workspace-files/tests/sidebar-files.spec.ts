/**
 * The model drives the Files sidebar beside its chat through `sidebar_files`, and each turn's first step tells it
 * what that sidebar shows. A stand-in window answers the `workspace-files/explorer` waterfall the way the client
 * displaying the Session does.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { agentEvents, Inbox, type Agent } from '@aeven/agent'
import LocalFileSystem from '@aeven/fs-local'
import { ToolCallId } from '@aeven/llm'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import { Session, SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import SystemPrompt from '@aeven/system-prompt'
import ToolRuntime from '@aeven/tools'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceFiles } from '../src/index.ts'
import type { Config } from '../src/index.ts'
import type {
  WorkspaceExplorerAction, WorkspaceExplorerPane, WorkspaceExplorerRequestEvent, WorkspaceExplorerResult, WorkspaceExplorerWindowId,
} from '../src/types.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const WINDOW = 'window-1' as WorkspaceExplorerWindowId

/** The status the stand-in window answers. */
const status = (panes: readonly WorkspaceExplorerPane[]): WorkspaceExplorerResult => ({ kind: 'status', window: WINDOW, activeAt: 1, panes })

const FILM: WorkspaceExplorerPane = {
  file: 'motion/film/index.html',
  view: 'film',
  playback: { seconds: 31.4, duration: 100, playing: false },
  tree: false,
  query: '',
  expanded: [],
  onScreen: true,
}

/**
 * Mount the workspace service with the tool runtime over a temporary workspace holding `motion/film/index.html`.
 * @param window - answers each explorer request, or leaves it pending when it returns undefined; `seen` records each
 * request's action and the window it names.
 * @param config - fields that override the schema defaults.
 */
async function harness(
  window: (request: WorkspaceExplorerRequestEvent) => Promise<WorkspaceExplorerResult> | undefined,
  config: Partial<Config> = {},
) {
  const workspace = mkdtempSync(join(tmpdir(), 'avn-sidebar-files-'))
  dirs.push(workspace)
  mkdirSync(join(workspace, 'motion', 'film'), { recursive: true })
  writeFileSync(join(workspace, 'motion', 'film', 'index.html'), '<html></html>\n')
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  ctx.provide('sessionQuery')
  ctx.set('sessionQuery', {
    observeSession: async () => ({ header: { id: 's1', cwd: workspace }, projections: { values: {} }, [Symbol.dispose]() {} }),
  })
  const seen: Array<{ action: WorkspaceExplorerAction; window: WorkspaceExplorerWindowId | undefined }> = []
  ctx.on('workspace-files/explorer', (request) => {
    // The gateway forwards only lossless JSON, so an `undefined` field would refuse the request before any window.
    expect(JSON.parse(JSON.stringify(request.action))).toStrictEqual(request.action)
    seen.push({ action: request.action, window: request.window })
    return window(request) ?? new Promise<never>(() => {})
  })
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config({ ...config } as Parameters<typeof WorkspaceFiles.Config>[0]))
  return { ctx, seen, workspace }
}

function sessionAgent(): Agent {
  const session = Session.create(SessionId('s1'))
  return {
    id: SessionId('s1'),
    options: {},
    session,
    inbox: new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} }),
    status: 'running',
    ctx: new Context(),
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => { throw new Error('the Files context must arrive through the decision') },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

/** Run `sidebar_files` as the Session's agent and read the text the model gets. */
async function call(ctx: Context, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId('call-files'),
    name: 'sidebar_files',
    arguments: args,
    agent: sessionAgent(),
  })
  const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  return { text, isError: result.isError }
}

async function firstStep(ctx: Context, step = 1) {
  const decision = await agentEvents(ctx, sessionAgent()).waterfall(
    'agent/pre-step',
    { messages: [], turn: 1, step, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
  return decision.kind === 'enter' ? decision.messages : []
}

describe('sidebar_files', () => {
  it('reads what each Files tab shows', async () => {
    const { ctx, seen } = await harness(() => Promise.resolve(status([FILM])))
    expect(await call(ctx, { action: 'status' })).toEqual({
      text: '- On screen: motion/film/index.html, shown as a Motion film, paused at 0:31.4 of 1:40.0',
      isError: false,
    })
    expect(seen).toEqual([{ action: { operation: 'status' }, window: undefined }])
  })

  it('sends a change only to the window the status named', async () => {
    const { ctx, seen } = await harness(request => Promise.resolve(request.action.operation === 'status' ? status([FILM]) : { kind: 'done' }))
    await call(ctx, { action: 'close', path: 'motion/film/index.html' })
    expect(seen).toEqual([
      { action: { operation: 'status' }, window: undefined },
      { action: { operation: 'close', path: 'motion/film/index.html' }, window: WINDOW },
    ])
  })

  it('opens a folder as its workspace-relative path and a file as given', async () => {
    const { ctx, seen } = await harness(request => Promise.resolve(request.action.operation === 'status' ? status([FILM]) : { kind: 'done' }))
    expect((await call(ctx, { action: 'open', path: 'motion' })).text).toBe('Showing the folder "motion" in the Files sidebar.')
    expect((await call(ctx, { action: 'open', path: 'motion/film/index.html' })).text).toBe('Showing "motion/film/index.html" in the Files sidebar.')
    expect(seen.filter(entry => entry.action.operation !== 'status').map(entry => entry.action)).toEqual([
      { operation: 'open', path: 'motion', type: 'directory' },
      { operation: 'open', path: 'motion/film/index.html', type: 'file' },
    ])
  })

  it('opens the index page of a folder that holds a package.json and no such file', async () => {
    const { ctx, seen, workspace } = await harness(request => Promise.resolve(request.action.operation === 'status' ? status([FILM]) : { kind: 'done' }))
    mkdirSync(join(workspace, 'start'))
    writeFileSync(join(workspace, 'start', 'package.json'), '{}\n')
    expect((await call(ctx, { action: 'open', path: 'start/index.html' })).text).toBe('Showing "start/index.html" in the Files sidebar.')
    expect(seen.at(-1)?.action).toEqual({ operation: 'open', path: 'start/index.html', type: 'file' })
    expect(await call(ctx, { action: 'open', path: 'motion/index.html' })).toMatchObject({ isError: true })
  })

  it('refuses a path that does not exist without asking the window', async () => {
    const { ctx, seen } = await harness(request => Promise.resolve(request.action.operation === 'status' ? status([FILM]) : { kind: 'done' }))
    expect(await call(ctx, { action: 'open', path: 'missing.md' })).toMatchObject({ isError: true })
    expect(seen).toEqual([])
  })

  it('sends close, search, and view changes, with an omitted path naming every file or the tab on screen', async () => {
    const { ctx, seen } = await harness(request => Promise.resolve(request.action.operation === 'status' ? status([FILM]) : { kind: 'done' }))
    await call(ctx, { action: 'close' })
    await call(ctx, { action: 'search', query: 'hero' })
    expect((await call(ctx, { action: 'view', seconds: 31.4, playing: false })).text)
      .toBe('Updated the Files tab on screen: playhead at 0:31.4, paused.')
    expect(seen.filter(entry => entry.action.operation !== 'status').map(entry => entry.action)).toEqual([
      { operation: 'close', path: null },
      { operation: 'search', query: 'hero' },
      { operation: 'view', path: null, seconds: 31.4, playing: false },
    ])
  })

  it('refuses a view without a change and a search without a query before asking the window', async () => {
    const { ctx, seen } = await harness(request => Promise.resolve(request.action.operation === 'status' ? status([FILM]) : { kind: 'done' }))
    const failed1 = await call(ctx, { action: 'view' })
    expect(failed1.isError).toBe(true)
    expect(failed1.text).toContain('at least one of html, tree, seconds, or playing')
    const failed2 = await call(ctx, { action: 'search' })
    expect(failed2.isError).toBe(true)
    expect(failed2.text).toContain('query is required')
    expect(seen).toEqual([])
  })

  it('fails once showTimeoutMs passes with no window answering', async () => {
    const { ctx } = await harness(() => undefined, { showTimeoutMs: 20 })
    const failed3 = await call(ctx, { action: 'status' })
    expect(failed3.isError).toBe(true)
    expect(failed3.text).toContain('No window is showing this chat')
  })
})

describe('Files sidebar first-step context', () => {
  it('tells the first step what the Files sidebar shows, as a logged plugin message', async () => {
    const { ctx } = await harness(() => Promise.resolve(status([FILM])))
    const [message, ...rest] = await firstStep(ctx)
    expect(rest).toEqual([])
    expect(message?.source).toMatchObject({ kind: 'plugin', plugin: 'sidebar-files', form: 'snapshot' })
    expect(message?.content).toEqual([{
      type: 'text',
      text: [
        'The user has the Files sidebar open beside this chat, showing workspace files:',
        '- On screen: motion/film/index.html, shown as a Motion film, paused at 0:31.4 of 1:40.0',
        'When the user refers to what they see in the sidebar, this is it. sidebar_files reads it again (status) and opens, closes, searches, seeks, or switches what it shows.',
      ].join('\n'),
    }])
  })

  it('adds nothing while no Files tab is open, on later steps, or when no window answers in time', async () => {
    const empty = await harness(() => Promise.resolve(status([])))
    expect(await firstStep(empty.ctx)).toEqual([])
    const open = await harness(() => Promise.resolve(status([FILM])))
    expect(await firstStep(open.ctx, 2)).toEqual([])
    expect(open.seen).toEqual([])
    const silent = await harness(() => undefined, { statusTimeoutMs: 20 })
    expect(await firstStep(silent.ctx)).toEqual([])
  })
})

describe('the reader\'s saves in the next turn', () => {
  const signal = new AbortController().signal
  const textOf = (messages: Awaited<ReturnType<typeof firstStep>>) =>
    messages.flatMap(message => message.content.flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')

  it('tells the next turn\'s first step which files the reader saved, once', async () => {
    const { ctx } = await harness(() => Promise.resolve(status([])))
    const files = ctx.get('workspaceFiles') as WorkspaceFiles
    const doc = await files.open(SessionId('s1'), 'motion/film/index.html', signal)
    await files.write(SessionId('s1'), 'motion/film/index.html', '<html>edited</html>\n', doc.version, signal)
    const [message] = await firstStep(ctx)
    expect(message?.source).toMatchObject({ kind: 'plugin', plugin: 'sidebar-files', sections: [{ name: 'sidebar-files-edits' }] })
    expect(textOf([message!])).toBe([
      'Since your last turn, the user edited and saved these files themselves in the Files sidebar:',
      '- motion/film/index.html',
      'Read a file again before you change it, so their edits are kept.',
    ].join('\n'))
    expect(await firstStep(ctx)).toEqual([])
  })

  it('keeps the saves for the next step that goes ahead when a step is rejected', async () => {
    const { ctx } = await harness(() => Promise.resolve(status([])))
    const files = ctx.get('workspaceFiles') as WorkspaceFiles
    const doc = await files.open(SessionId('s1'), 'motion/film/index.html', signal)
    await files.write(SessionId('s1'), 'motion/film/index.html', 'x\n', doc.version, signal)
    const rejected = await agentEvents(ctx, sessionAgent()).waterfall(
      'agent/pre-step',
      { messages: [], turn: 1, step: 1, signal },
      () => Promise.resolve({ kind: 'reject' as const }),
    )
    expect(rejected).toEqual({ kind: 'reject' })
    expect(textOf(await firstStep(ctx))).toContain('- motion/film/index.html')
  })
})
