/**
 * A conversation another device ran names its files by that device's absolute paths. This Host opens them from its
 * own copies through one resolver: a path inside any device's Aeven folder reads the account's Aeven folder here, a
 * path under a workspace root the conversation recorded on another device reads the same entry under the root here,
 * and a file this Host does not hold yet asks the workspace syncs to bring the workspace before the read gives up.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { SessionId } from '@aeven/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ENTITY_TAG_HEADER, toLocal, WorkspaceFiles } from '../src/index.ts'

const dirs: string[] = []
afterEach(() => { vi.restoreAllMocks(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** The other device's Aeven folder and project root, as its paths name them. */
const DEVICE_FOLDER = '/Users/someone/Documents/Aeven'
const DEVICE_ROOT = '/Users/someone/Projects/site'
/** A folder the other device registered as another workspace of the account, outside the session's workspace. */
const DEVICE_PROJECT = '/Users/someone/scratch/bakery'

async function harness(options: {
  arriving?: (workspace: string) => void
  confineReads?: boolean
  mode?: 'read-only' | 'workspace-write'
  /** Whether the other workspace has no directory here until a reader asks for its files. */
  projectAway?: boolean
} = {}) {
  const base = mkdtempSync(join(tmpdir(), 'avn-workspace-files-paths-'))
  dirs.push(base)
  const workspace = join(base, 'projects', 'site')
  const folder = join(base, 'accounts', 'owner-1')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(join(folder, 'vase'), { recursive: true })
  writeFileSync(join(folder, 'vase', 'index.html'), '<canvas id="gl"></canvas>\n')
  writeFileSync(join(workspace, 'README.md'), '# site\n')
  const project = join(base, 'projects', 'bakery')
  const bring = (): void => {
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, 'index.html'), '<main>bread</main>\n')
  }
  let projectHere = options.projectAway !== true
  if (projectHere) bring()
  const wanted: string[] = []
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: options.mode ?? 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(TypertRegistry)
  ctx.provide('sessionQuery')
  ctx.provide('aevenFolder')
  ctx.provide('workspaceRegistry')
  ctx.provide('connection')
  // The HTTP routes the service registers, by path, so a spec can ask one as a browser would.
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  ctx.set('connection', {
    fetch: {
      register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => {
        routes.set(route.path, route.fetch)
        return () => { routes.delete(route.path) }
      },
    },
  })
  // An idle conversation the other device recorded: its log names that device's root, and this Host's directory for
  // it is its own copy.
  ctx.set('sessionQuery', {
    observeSession: async () => ({
      header: { id: 's1', cwd: workspace, owner: 'owner-1' },
      projections: { values: { workingDirectory: { cwd: DEVICE_ROOT, root: DEVICE_ROOT, roots: [DEVICE_ROOT] } } },
      [Symbol.dispose]() {},
    }),
  })
  ctx.set('aevenFolder', {
    folderOf: async () => folder,
    localPath: async (_owner: string, path: string) =>
      path.startsWith(`${DEVICE_FOLDER}/`) ? join(folder, path.slice(DEVICE_FOLDER.length + 1)) : undefined,
  })
  ctx.set('workspaceRegistry', {
    wantSessionFiles: async (sessionId: string) => {
      wanted.push(sessionId)
      options.arriving?.(workspace)
    },
    locateRecordedPath: async (owner: string, path: string) => owner === 'owner-1' && path.startsWith(`${DEVICE_PROJECT}/`)
      ? { workspace: { id: 'w-bakery', path: projectHere ? project : undefined }, segments: path.slice(DEVICE_PROJECT.length + 1).split('/') }
      : undefined,
    wantFiles: async (id: string) => {
      wanted.push(id)
      bring()
      projectHere = true
    },
  })
  // The schema fills every field with its default.
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config(
    (options.confineReads === undefined ? {} : { confineReads: options.confineReads }) as Parameters<typeof WorkspaceFiles.Config>[0],
  ))
  const fileRoute = (path: string, headers: Record<string, string> = {}): Promise<Response> => {
    const url = new URL('http://host/api/workspace-file')
    url.searchParams.set('sessionId', 's1')
    url.searchParams.set('path', path)
    return (routes.get('/api/workspace-file') as (request: Request) => Promise<Response>)(new Request(url, { headers }))
  }
  return { ctx, files: ctx.get('workspaceFiles') as WorkspaceFiles, wanted, folder, workspace, fileRoute }
}

const signal = new AbortController().signal

describe('workspace file reads of paths another device recorded', () => {
  it('reads a file another device made in the Aeven folder from the account folder here', async () => {
    const { files } = await harness()
    const page = await files.read(SessionId('s1'), `${DEVICE_FOLDER}/vase/index.html`, signal)
    expect(page.text).toBe('<canvas id="gl"></canvas>')
  })

  it('reads a file under the workspace root another device recorded from the workspace here', async () => {
    const { files } = await harness()
    expect((await files.read(SessionId('s1'), `${DEVICE_ROOT}/README.md`, signal)).text).toBe('# site')
  })

  it('reads a file in another workspace of the account from that workspace here, also when reads are confined', async () => {
    for (const confineReads of [false, true]) {
      const { files, fileRoute } = await harness({ confineReads })
      expect((await files.read(SessionId('s1'), `${DEVICE_PROJECT}/index.html`, signal)).text).toBe('<main>bread</main>')
      expect((await fileRoute(`${DEVICE_PROJECT}/index.html`)).status).toBe(200)
      await expect(files.read(SessionId('s1'), `${DEVICE_PROJECT}/../site/README.md`, signal)).rejects.toBeDefined()
    }
  })

  it('brings another workspace of the account that has no directory here, then reads the file', async () => {
    const { files, wanted } = await harness({ projectAway: true })
    expect((await files.read(SessionId('s1'), `${DEVICE_PROJECT}/index.html`, signal)).text).toBe('<main>bread</main>')
    expect(wanted).toEqual(['s1', 'w-bakery'])
  })

  it('brings the workspace when the file has not arrived yet, then reads it', async () => {
    const { files, wanted } = await harness({ arriving: (workspace) => { writeFileSync(join(workspace, 'late.md'), 'arrived\n') } })
    expect((await files.read(SessionId('s1'), `${DEVICE_ROOT}/late.md`, signal)).text).toBe('arrived')
    expect(wanted).toEqual(['s1'])
  })

  it('waits for the app another device just made in the Aeven folder, whose conversation arrived first', async () => {
    const { ctx, files, folder, fileRoute } = await harness()
    ctx.on('workspace/session-files-missing', async (sessionId) => {
      expect(sessionId).toBe('s1')
      mkdirSync(join(folder, 'salmon-run'), { recursive: true })
      await writeFile(join(folder, 'salmon-run', 'salmon-run.html'), '<h1>Salmon Run</h1>\n')
      return undefined
    })
    const path = `${DEVICE_FOLDER}/salmon-run/salmon-run.html`
    expect((await files.read(SessionId('s1'), path, signal)).text).toBe('<h1>Salmon Run</h1>')
    rmSync(join(folder, 'salmon-run'), { recursive: true })
    expect((await fileRoute(path)).status).toBe(200)
  })

  it('reports a file that is on no copy here as missing after asking for the workspace', async () => {
    const { files, wanted } = await harness()
    await expect(files.read(SessionId('s1'), '/Users/someone/elsewhere/index.html', signal))
      .rejects.toMatchObject({ code: 'workspace-file/not-found' })
    expect(wanted).toEqual(['s1'])
  })

  it('asks for the workspace when the explorer opens, and lists a folder another device named from the copy here', async () => {
    const { files, wanted } = await harness()
    expect((await files.list(SessionId('s1'), '', signal)).entries.map(entry => entry.name)).toContain('README.md')
    expect(wanted).toEqual(['s1'])
    expect((await files.list(SessionId('s1'), DEVICE_ROOT, signal)).entries.map(entry => entry.name)).toContain('README.md')
  })

  it('lists and searches the folder of an app in the Aeven folder, outside the workspace, as reads reach it', async () => {
    const { files } = await harness()
    const listing = await files.list(SessionId('s1'), `${DEVICE_FOLDER}/vase`, signal)
    expect(listing.entries.map(entry => entry.name)).toEqual(['index.html'])
    expect(listing.path).toMatch(/[/\\]accounts[/\\]owner-1[/\\]vase$/)
    const found = await files.search(SessionId('s1'), 'index', `${DEVICE_FOLDER}/vase`, signal)
    expect(found.hits).toEqual([{ path: `${listing.path}/index.html`, type: 'file' }])
  })

  it('keeps listings and searches inside the workspace when reads are confined', async () => {
    const { files } = await harness({ confineReads: true })
    await expect(files.list(SessionId('s1'), '/Users/someone/elsewhere', signal)).rejects.toMatchObject({ code: 'workspace-file/outside-workspace' })
    await expect(files.search(SessionId('s1'), 'x', '/Users/someone/elsewhere', signal)).rejects.toMatchObject({ code: 'workspace-file/outside-workspace' })
    expect((await files.search(SessionId('s1'), 'readme', '', signal)).hits).toEqual([{ path: 'README.md', type: 'file' }])
  })
})

describe('name search', () => {
  it('finds names in walk order, links followed, without reading the metadata of every file', async () => {
    const { files, workspace } = await harness()
    mkdirSync(join(workspace, 'src', 'pages'), { recursive: true })
    mkdirSync(join(workspace, 'node_modules', 'page-kit'), { recursive: true })
    writeFileSync(join(workspace, 'src', 'page.ts'), '')
    writeFileSync(join(workspace, 'src', 'pages', 'home-page.ts'), '')
    symlinkSync(join(workspace, 'src', 'pages'), join(workspace, 'linked-pages'), 'junction')
    const listed = vi.spyOn(LocalFileSystem.prototype, 'listDir')
    expect(await files.search(SessionId('s1'), 'PAGE', '', signal)).toEqual({
      hits: [
        { path: 'linked-pages', type: 'directory' },
        { path: 'linked-pages/home-page.ts', type: 'file' },
        { path: 'src/page.ts', type: 'file' },
        { path: 'src/pages', type: 'directory' },
        { path: 'src/pages/home-page.ts', type: 'file' },
      ],
      truncated: false,
    })
    expect(listed).not.toHaveBeenCalled()
  })
})

describe('editing a file in the Aeven folder', () => {
  it('opens an app the account made in its Aeven folder, outside the workspace, for editing and saves it there', async () => {
    const { files, folder } = await harness()
    const opened = await files.open(SessionId('s1'), `${DEVICE_FOLDER}/vase/index.html`, signal)
    expect(opened.writable).toBe(true)
    await files.write(SessionId('s1'), `${DEVICE_FOLDER}/vase/index.html`, '<canvas id="gl2"></canvas>\n', opened.version, signal)
    expect(readFileSync(join(folder, 'vase', 'index.html'), 'utf8')).toBe('<canvas id="gl2"></canvas>\n')
  })

  it('keeps it read-only for a Session whose file policy is read-only', async () => {
    const { files } = await harness({ mode: 'read-only' })
    const opened = await files.open(SessionId('s1'), `${DEVICE_FOLDER}/vase/index.html`, signal)
    expect(opened.writable).toBe(false)
    await expect(files.write(SessionId('s1'), `${DEVICE_FOLDER}/vase/index.html`, 'x', opened.version, signal))
      .rejects.toMatchObject({ code: 'workspace-file/read-only' })
  })
})

describe('toLocal', () => {
  const place = { root: '/srv/accounts/me/.aeven-projects/site', recorded: ['/Users/me/Projects/site', 'C:\\Users\\me\\site'] }

  it.each([
    ['/Users/me/Projects/site/src/main.js', '/srv/accounts/me/.aeven-projects/site/src/main.js'],
    ['/Users/me/Projects/site', '/srv/accounts/me/.aeven-projects/site'],
    ['C:\\Users\\me\\site\\notes\\a.md', '/srv/accounts/me/.aeven-projects/site/notes/a.md'],
    ['src/main.js', 'src/main.js'],
    ['/Users/me/Projects/site-other/a.js', '/Users/me/Projects/site-other/a.js'],
    ['/Users/me/Projects/site/../secret', '/Users/me/Projects/site/../secret'],
  ])('maps %j to %j', (path, local) => {
    expect(toLocal(place, path)).toBe(local)
  })
})

describe('the file route and a cache that already holds the file', () => {
  it('answers a file with its version as entity tag, 304 for that version, and the new bytes once the file changed', async () => {
    const { fileRoute, workspace } = await harness()
    const first = await fileRoute(`${DEVICE_ROOT}/README.md`)
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe('private, no-cache')
    const etag = first.headers.get('etag') as string
    expect(etag).toMatch(/^".+"$/u)
    // Cloudflare removes the `ETag` of an HTML file, so the tag is also sent under a name it leaves alone.
    expect(first.headers.get(ENTITY_TAG_HEADER)).toBe(etag)
    expect(await first.text()).toBe('# site\n')

    const unchanged = await fileRoute(`${DEVICE_ROOT}/README.md`, { 'If-None-Match': etag })
    expect(unchanged.status).toBe(304)
    expect(await unchanged.text()).toBe('')

    writeFileSync(join(workspace, 'README.md'), '# site, edited and longer\n')
    const changed = await fileRoute(`${DEVICE_ROOT}/README.md`, { 'If-None-Match': etag })
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).not.toBe(etag)
    expect(await changed.text()).toBe('# site, edited and longer\n')
  })
})
