/**
 * A file a conversation names that is on no copy here opens from the copy the conversation stored of it: a file
 * another device made and copied into the attachment store, read on a Host that holds the conversation's log but not
 * the file. The file here wins while it exists, the newest copy wins over older ones, and another account's
 * conversation answers as absent whatever it stored. A shared project's chat opens for every member, each reading the
 * copies logged in the part of the chat that member may read.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceFiles } from '../src/index.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** The desktop's folder of the conversation, and a file a turn there edited. */
const DEVICE_ROOT = '/Users/someone/Projects/website'
const EDITED = `${DEVICE_ROOT}/site/src/app/com/navigation/Navigation.jsx`

/** A copy the conversation's log stores of a file it names by path. */
function copyEvent(seq: number, path: string, attachmentId: string) {
  return { type: 'tool/result-file', seq, time: seq, data: { turn: 1, path, version: `v${String(seq)}`, file: { attachmentId, mediaType: 'text/plain', bytes: 1, name: 'Navigation.jsx' } } }
}

async function harness(options: {
  /** Copies the log stores, oldest first, as `[path, attachment id]`. */
  copies?: ReadonlyArray<readonly [string, string]>
  /** Whether the caller may open the conversation. */
  mayAccess?: boolean
  /** Whether this Host has no folder for the conversation's workspace. */
  unbound?: boolean
  /** The shared project the conversation belongs to, read by the caller `member-2`, and the chat's group events. */
  project?: { readonly events?: readonly object[]; readonly joinedAt?: number }
} = {}) {
  const base = mkdtempSync(join(tmpdir(), 'avn-workspace-files-stored-'))
  dirs.push(base)
  const workspace = join(base, 'projects', 'website')
  const store = join(base, 'attachments')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(store, { recursive: true })
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(TypertRegistry)
  for (const name of ['sessionQuery', 'connection', 'sessionPersistence', 'attachments', 'identityUsers', 'workspaceRegistry', 'workingDirectory']) ctx.provide(name)
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  ctx.set('connection', {
    fetch: {
      register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => {
        routes.set(route.path, route.fetch)
        return () => { routes.delete(route.path) }
      },
    },
  })
  const header = { id: 's1', cwd: DEVICE_ROOT, owner: 'owner-1', ...options.project === undefined ? {} : { project: 'project-1' } }
  ctx.set('sessionQuery', {
    observeSession: async () => ({
      header,
      projections: { values: { workingDirectory: { cwd: DEVICE_ROOT, root: DEVICE_ROOT, roots: [DEVICE_ROOT] } } },
      [Symbol.dispose]() {},
    }),
  })
  // This Host's folder for the workspace, or none when another device's workspace has not reached it.
  ctx.set('workingDirectory', {
    observed: () => options.unbound === true
      ? { state: 'unresolved', reason: 'workspace-not-here' }
      : { state: 'local', cwd: workspace, root: workspace },
  })
  ctx.set('workspaceRegistry', { wantSessionFiles: async () => {}, locateRecordedPath: async () => undefined })
  // The caller is the owner, or `member-2` of the shared project; `mayAccess: false` makes it another account.
  const caller = options.mayAccess === false ? 'stranger' : options.project === undefined ? 'owner-1' : 'member-2'
  ctx.set('identityUsers', {
    actingUser: () => ({ id: caller }),
    mayAccess: (owner: string | undefined) => owner === caller,
    mayReach: (state: { owner?: string; project?: string }) => state.project === undefined
      ? state.owner === caller
      : caller === 'owner-1' || caller === 'member-2',
    historyStart: () => options.project?.joinedAt,
  })
  const events = [
    ...options.project?.events ?? [],
    ...(options.copies ?? []).map(([path, id], index) => copyEvent(index + 10, path, id)),
  ]
  ctx.set('sessionPersistence', { inspect: async () => ({ meta: header, inheritedEventCount: 0, events }), snapshot: async () => undefined })
  ctx.set('attachments', { fileHostPath: (ref: { attachmentId: string }) => join(store, ref.attachmentId.replace(':', '-')) })
  const keep = (id: string, text: string): void => { writeFileSync(join(store, id.replace(':', '-')), text) }
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config({ arrivalWaitMs: 0 } as Parameters<typeof WorkspaceFiles.Config>[0]))
  const fileRoute = (path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Response> => {
    const url = new URL('http://host/api/workspace-file')
    url.searchParams.set('sessionId', 's1')
    url.searchParams.set('path', path)
    url.searchParams.set('download', '1')
    return (routes.get('/api/workspace-file') as (request: Request) => Promise<Response>)(new Request(url, { headers, method }))
  }
  return { fileRoute, keep, workspace }
}

const A = `sha256:${'a'.repeat(64)}`
const B = `sha256:${'b'.repeat(64)}`

describe('a file on no copy here', () => {
  it('opens from the copy the conversation stored of it', async () => {
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A]] })
    keep(A, 'export const Navigation = 2\n')
    const response = await fileRoute(EDITED)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('export const Navigation = 2\n')
    expect(response.headers.get('content-disposition')).toContain('attachment; filename="Navigation.jsx"')
    expect(response.headers.get('etag')).toBe(JSON.stringify(A))
    expect((await fileRoute(EDITED, { 'If-None-Match': JSON.stringify(A) })).status).toBe(304)
  })

  it('sends a stored copy with its byte length, so a player that needs the length reads it whole', async () => {
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A]] })
    const text = `${'é'.repeat(70_000)}\n`
    keep(A, text)
    const response = await fileRoute(EDITED)
    const bytes = Buffer.byteLength(text)
    expect(response.headers.get('content-length')).toBe(String(bytes))
    expect((await response.arrayBuffer()).byteLength).toBe(bytes)
    const head = await fileRoute(EDITED, {}, 'HEAD')
    expect(head.headers.get('content-length')).toBe(String(bytes))
    expect(await head.text()).toBe('')
  })

  it('opens from the newest of several copies', async () => {
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A], [EDITED, B]] })
    keep(A, 'old\n')
    keep(B, 'new\n')
    expect(await (await fileRoute(EDITED)).text()).toBe('new\n')
  })

  it('opens from its copy where the conversation\'s workspace has no folder on this Host', async () => {
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A]], unbound: true })
    keep(A, 'export const Navigation = 2\n')
    expect((await fileRoute(EDITED)).status).toBe(200)
  })

  it('is not found when the conversation stored no copy, or this Host does not hold its bytes yet', async () => {
    expect((await (await harness()).fileRoute(EDITED)).status).toBe(404)
    expect((await (await harness({ copies: [[EDITED, A]] })).fileRoute(EDITED)).status).toBe(404)
  })

  it('answers for another account\'s conversation as for one that does not exist', async () => {
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A]], mayAccess: false })
    keep(A, 'secret\n')
    const response = await fileRoute(EDITED)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('not found')
  })
})

describe('a shared project\'s chat', () => {
  it('opens a stored copy for a member who did not start the chat', async () => {
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A]], project: {} })
    keep(A, 'export const Navigation = 2\n')
    const response = await fileRoute(EDITED)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('export const Navigation = 2\n')
  })

  it('opens for a member who joined later only the copies logged since the join, while the chat hides earlier history', async () => {
    const hidden = { type: 'group/history', seq: 1, time: 1, data: { shared: false } }
    const { fileRoute, keep } = await harness({ copies: [[EDITED, A], [EDITED, B]], project: { events: [hidden], joinedAt: 11 } })
    keep(A, 'before the join\n')
    keep(B, 'after the join\n')
    expect(await (await fileRoute(EDITED)).text()).toBe('after the join\n')
    const early = await harness({ copies: [[EDITED, A]], project: { events: [hidden], joinedAt: 11 } })
    early.keep(A, 'before the join\n')
    expect((await early.fileRoute(EDITED)).status).toBe(404)
  })
})

describe('a HEAD request', () => {
  it('answers whether a file opens, with its size and no bytes, from the folder here or a stored copy', async () => {
    const { fileRoute, keep, workspace } = await harness({ copies: [[EDITED, A]] })
    keep(A, 'export const Navigation = 2\n')
    const stored = await fileRoute(EDITED, {}, 'HEAD')
    expect(stored.status).toBe(200)
    expect(stored.headers.get('content-length')).toBe('28')
    expect(await stored.text()).toBe('')
    writeFileSync(join(workspace, 'here.txt'), 'here\n')
    const here = await fileRoute('here.txt', {}, 'HEAD')
    expect(here.status).toBe(200)
    expect(here.headers.get('content-length')).toBe('5')
    expect(await here.text()).toBe('')
    expect((await fileRoute('absent.txt', {}, 'HEAD')).status).toBe(404)
  })
})

describe('a file here', () => {
  it('opens from the folder here rather than from an older stored copy', async () => {
    const { fileRoute, keep, workspace } = await harness({ copies: [[EDITED, A]] })
    keep(A, 'old\n')
    mkdirSync(join(workspace, 'site', 'src', 'app', 'com', 'navigation'), { recursive: true })
    writeFileSync(join(workspace, 'site', 'src', 'app', 'com', 'navigation', 'Navigation.jsx'), 'here\n')
    expect(await (await fileRoute(EDITED)).text()).toBe('here\n')
  })
})

describe('produced file copies and moved paths', () => {
  it('serves a stored copy from tool/result producedFiles when requested by a foreign absolute path', async () => {
    const produced = {
      type: 'tool/result',
      seq: 12,
      time: 12,
      data: {
        turn: 1,
        step: 1,
        message: { source: { kind: 'tool', callId: 'c1' }, content: [{ type: 'tool-result', toolCallId: 'c1', content: [{ type: 'text', text: 'OK' }], isError: false }] },
        meta: { producedFiles: [{ path: 'shots/clients-book.png', created: true, attachmentId: A }] },
      },
    }
    const { fileRoute, keep } = await harness({ unbound: true, project: { events: [produced] } })
    keep(A, 'png-bytes')
    const response = await fileRoute('/datadrive/apps/aeven-hosted/home/sandbox/accounts/owner-1/chats/shots/clients-book.png')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('png-bytes')
  })
})
