/**
 * A configuration change Syncthing refused stays wanted: the next change, or a retry after `restartMs`, applies every
 * peer and folder again, and the same change asked for again is not skipped as done.
 */
import { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { FileSyncFolderId } from '@aeven/file-sync'
import SyncthingFileSync, { type Config } from '../src/index.ts'
import { SyncthingRequestError } from '../src/rest.ts'

const FOLDER = 'f1' as FileSyncFolderId
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

/**
 * A provider whose process runs, with one folder of account `o1` shared, and a REST endpoint that refuses the first
 * request matching `refuse`.
 * @param refuse - the method and path refused once.
 * @param restartMs - the retry delay.
 * @returns the provider and the requests it made.
 */
function provider(refuse: string, restartMs = 60_000) {
  const ctx = new Context()
  contexts.push(ctx)
  const sync = new SyncthingFileSync(ctx, { restartMs, ignores: [] } as unknown as Config)
  const configured = new Set<string>([FOLDER])
  /** Directories of folders an earlier run configured, by id. */
  const earlier = new Map<string, string>()
  const requests: string[] = []
  /** The body each request sent last, by its method and path. */
  const bodies = new Map<string, unknown>()
  let refused = false
  const rest = {
    request: vi.fn((method: string, path: string, body?: unknown) => {
      requests.push(`${method} ${path}`)
      bodies.set(`${method} ${path}`, body)
      if (!refused && `${method} ${path}` === refuse) {
        refused = true
        return Promise.reject(new SyncthingRequestError(`${method} ${path} failed`, 500))
      }
      if (method === 'DELETE') configured.delete(decodeURIComponent(path.split('/').at(-1)!))
      return Promise.resolve({})
    }),
    folders: () => Promise.resolve([...configured].map(id => ({ id, label: `aeven:${id}`, path: earlier.get(id) ?? `/folders/${id}`, paused: false }))),
    devices: () => Promise.resolve([]),
    folderStatus: () => Promise.reject(new SyncthingRequestError('no status', 404)),
  }
  const internals = sync as unknown as {
    started: boolean
    ready: Promise<unknown>
    folders: Map<FileSyncFolderId, { id: FileSyncFolderId; owner: string; path: string }>
  }
  internals.started = true
  internals.ready = Promise.resolve({ rest, peer: 'SELF', startedAt: Date.now() })
  internals.folders.set(FOLDER, { id: FOLDER, owner: 'o1', path: '/folders/f1' })
  return { sync, requests, bodies, configured, earlier }
}

it('removes a folder whose removal Syncthing refused once it is unshared again', async () => {
  const { sync, configured } = provider(`DELETE /rest/config/folders/${FOLDER}`)
  await expect(sync.unshare(FOLDER)).rejects.toThrow('failed')
  expect(configured.has(FOLDER)).toBe(true)
  await sync.unshare(FOLDER)
  expect(configured.has(FOLDER)).toBe(false)
})

it('pauses a folder again when the first pause was refused', async () => {
  const { sync, requests } = provider(`PUT /rest/config/folders/${FOLDER}`)
  await expect(sync.setPaused('o1', true)).rejects.toThrow('failed')
  const before = requests.filter(request => request === `PUT /rest/config/folders/${FOLDER}`).length
  await sync.setPaused('o1', true)
  expect(requests.filter(request => request === `PUT /rest/config/folders/${FOLDER}`).length).toBeGreaterThan(before)
})

it('applies a refused change again by itself after restartMs', async () => {
  const { sync, configured } = provider(`DELETE /rest/config/folders/${FOLDER}`, 100)
  await expect(sync.unshare(FOLDER)).rejects.toThrow('failed')
  await vi.waitFor(() => { expect(configured.has(FOLDER)).toBe(false) }, { timeout: 2_000 })
})

it('reports changed ignore patterns Syncthing refuses instead of leaving a rejection', async () => {
  const { sync, requests } = provider(`PUT /rest/config/folders/${FOLDER}`)
  // The settings watcher drops the promise, so a refusal must be reported rather than left as a rejection.
  ;(sync as unknown as { ignoresChanged(): void }).ignoresChanged()
  await vi.waitFor(() => { expect(requests).toContain(`PUT /rest/config/folders/${FOLDER}`) })
  await new Promise<void>((resolve) => { setImmediate(resolve) })
})

it('pauses a folder of an earlier run until it is shared again, and removes one whose directory is gone', async () => {
  const { sync, requests, configured, earlier } = provider('none')
  const kept = await mkdtemp(join(tmpdir(), 'file-sync-kept-'))
  try {
    configured.add('kept').add('gone')
    earlier.set('kept', kept).set('gone', join(kept, 'never-made'))
    // Any change applies the whole configuration while one is outstanding, as at a start.
    ;(sync as unknown as { unapplied: boolean }).unapplied = true
    await sync.setPaused('o1', true)
    // Removing it would drop its file versions, and sharing it again would turn changed files into conflicts.
    expect(requests).toContain('PATCH /rest/config/folders/kept')
    expect(requests).not.toContain('DELETE /rest/config/folders/kept')
    expect(requests).toContain('DELETE /rest/config/folders/gone')
  } finally {
    await rm(kept, { recursive: true, force: true })
  }
})

it('keeps no conflict copy in a folder a Host makes again, removes those left in it, and keeps them elsewhere', async () => {
  const { sync, bodies } = provider('none')
  const path = await mkdtemp(join(tmpdir(), 'file-sync-derived-'))
  try {
    const copy = 'picture.sync-conflict-20261219-110100-ABCDEFG.webp'
    for (const name of ['picture.webp', copy]) await writeFile(join(path, name), name)
    const documents = 'documents' as FileSyncFolderId
    await sync.share({ id: documents, owner: 'o1', path })
    expect((await readdir(path)).sort()).toEqual([copy, 'picture.webp'].sort())
    expect(bodies.get(`PUT /rest/config/folders/${documents}`)).not.toHaveProperty('maxConflicts')

    const pictures = 'pictures' as FileSyncFolderId
    await sync.share({ id: pictures, owner: 'o1', path, derived: true })
    expect(await readdir(path)).toEqual(['picture.webp'])
    expect(bodies.get(`PUT /rest/config/folders/${pictures}`)).toHaveProperty('maxConflicts', 0)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('starts a folder over whose directory was emptied or is another one, and leaves one Syncthing marked', async () => {
  const { sync, requests, earlier } = provider('none')
  const root = await mkdtemp(join(tmpdir(), 'file-sync-replaced-'))
  const removed = `DELETE /rest/config/folders/${FOLDER}`
  try {
    const here = join(root, 'here')
    await mkdir(join(here, '.stfolder'), { recursive: true })
    earlier.set(FOLDER, here)
    await sync.share({ id: FOLDER, owner: 'o1', path: here })
    expect(requests).not.toContain(removed)

    // Syncthing stops a folder without its mark for good, whether Æven, the user, or another program emptied it.
    await rm(here, { recursive: true })
    ;(sync as unknown as { unapplied: boolean }).unapplied = true
    await sync.share({ id: FOLDER, owner: 'o1', path: here })
    expect(requests).toContain(removed)
    expect(requests.lastIndexOf(`PUT /rest/config/folders/${FOLDER}`)).toBeGreaterThan(requests.lastIndexOf(removed))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('starts a folder over that moved to another directory', async () => {
  const { sync, requests, earlier } = provider('none')
  const root = await mkdtemp(join(tmpdir(), 'file-sync-moved-'))
  try {
    for (const name of ['before', 'after']) await mkdir(join(root, name, '.stfolder'), { recursive: true })
    earlier.set(FOLDER, join(root, 'before'))
    await sync.share({ id: FOLDER, owner: 'o1', path: join(root, 'after') })
    expect(requests).toContain(`DELETE /rest/config/folders/${FOLDER}`)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('shares a folder asked for again after its directory could not be created', async () => {
  const { sync, requests } = provider('none')
  const root = await mkdtemp(join(tmpdir(), 'file-sync-blocked-'))
  const folder = { id: 'blocked' as FileSyncFolderId, owner: 'o1', path: join(root, 'drive', 'notes') }
  try {
    // A file where the directory's parent belongs, as a drive that is not mounted yet leaves nothing to create it in.
    await writeFile(join(root, 'drive'), '')
    await expect(sync.share(folder)).rejects.toThrow()
    expect(sync.folderAt(folder.path)).toBeUndefined()
    await rm(join(root, 'drive'))
    await sync.share(folder)
    expect(requests).toContain('PUT /rest/config/folders/blocked')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
