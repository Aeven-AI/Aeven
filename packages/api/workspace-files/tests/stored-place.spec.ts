/**
 * Where an idle conversation ran is read from its stored log once per stored revision. The Created page's scans ask
 * for the same conversation once per file it names, so each ask that read the whole log held the Host for as long as
 * that took: a changed or erased log is read again, a failed read is not kept, and every ask still checks the caller.
 * With `placesFile` set, a restarted Host starts with the places it read before.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import { SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceFiles } from '../src/index.ts'

const dirs: string[] = []
// A Host can still be writing its places while the folder is removed, so a folder found filled again is retried.
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })))
})

const S1 = SessionId('s1')
/** The folder the conversation ran in on the desktop, which its log records and this Host does not have. */
const DEVICE_ROOT = '/Users/someone/Projects/site'

/** The stored log one spec controls, shared by the Hosts it starts. */
function storedLog() {
  const workspace = mkdtempSync(join(tmpdir(), 'avn-stored-place-'))
  dirs.push(workspace)
  writeFileSync(join(workspace, 'index.html'), '<main></main>\n')
  return {
    workspace,
    placesFile: join(workspace, '.host', 'places.json'),
    /** The stored log's revision, or undefined once it is erased. */
    revision: 'r1' as string | undefined,
    reads: 0,
    caller: 'owner-1',
    /** Runs during each whole-log read, before it answers. */
    duringRead: (): void | Promise<void> => {},
    failNextRead: false,
  }
}

/**
 * Mount the workspace service over one idle conversation whose stored log this spec controls.
 * @param log - the stored log; a fresh one when absent.
 * @param placesFile - whether the Host keeps places in the log's `placesFile`.
 * @returns the service's file lookup and the stored log's state, with how many times its whole log was read.
 */
async function harness(log = storedLog(), placesFile = false) {
  const { workspace } = log
  const header = { id: S1, cwd: workspace, owner: 'owner-1' }
  const ctx = new Context()
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await ctx.plugin(TypertRegistry)
  for (const name of ['sessionQuery', 'sessionPersistence', 'identityUsers']) ctx.provide(name)
  ctx.set('sessionQuery', {
    observeSession: async () => {
      log.reads += 1
      await log.duringRead()
      if (log.failNextRead) {
        log.failNextRead = false
        throw new Error('log unreadable')
      }
      if (log.revision === undefined) throw Object.assign(new Error('gone'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      return {
        header,
        projections: { values: { workingDirectory: { cwd: null, root: null, roots: [DEVICE_ROOT] } } },
        [Symbol.dispose]() {},
      }
    },
  })
  ctx.set('sessionPersistence', {
    snapshot: async () => log.revision === undefined ? undefined : { header, revision: log.revision },
  })
  ctx.set('identityUsers', {
    actingUser: () => ({ id: log.caller }),
    mayReach: (state: { owner?: string }) => state.owner === log.caller,
  })
  const config = placesFile ? { placesFile: log.placesFile } : {}
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config(config as Parameters<typeof WorkspaceFiles.Config>[0]))
  const files = ctx.get('workspaceFiles') as WorkspaceFiles
  const locate = (path = 'index.html') => files.locateFile(S1, path, new AbortController().signal, false)
  return { locate, log }
}

/**
 * Wait until the places file names exactly these Sessions.
 * @param file - the places file.
 * @param ids - the Session ids it should hold.
 */
async function savedIds(file: string, ids: readonly string[]): Promise<void> {
  await vi.waitFor(() => {
    expect(existsSync(file)).toBe(true)
    expect(Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { places: object }).places)).toEqual(ids)
  })
}

describe('the place of an idle conversation', () => {
  it('is read from its log once while the stored log is unchanged', async () => {
    const { locate, log } = await harness()
    for (let ask = 0; ask < 5; ask += 1) expect(await locate()).toBeDefined()
    expect(log.reads).toBe(1)
  })

  it('is read once for asks that arrive together', async () => {
    const { locate, log } = await harness()
    const found = await Promise.all([locate(), locate('missing.html'), locate(), locate()])
    expect(found.map(entry => entry !== undefined)).toEqual([true, false, true, true])
    expect(log.reads).toBe(1)
  })

  it('is read again once the stored log changes', async () => {
    const { locate, log } = await harness()
    await locate()
    log.revision = 'r2'
    await locate()
    await locate()
    expect(log.reads).toBe(2)
  })

  it('is read again when the log changed while it was read', async () => {
    const { locate, log } = await harness()
    log.duringRead = () => { log.revision = 'r2' }
    await locate()
    log.duringRead = () => {}
    await locate()
    await locate()
    expect(log.reads).toBe(2)
  })

  it('keeps no failed read', async () => {
    const { locate, log } = await harness()
    log.failNextRead = true
    await expect(locate()).rejects.toThrow('log unreadable')
    expect(await locate()).toBeDefined()
    expect(log.reads).toBe(2)
  })

  it('answers an erased conversation as absent', async () => {
    const { locate, log } = await harness()
    await locate()
    log.revision = undefined
    await expect(locate()).rejects.toMatchObject({ code: 'session/not-found' })
  })

  it('still refuses a caller who may not open the conversation', async () => {
    const { locate, log } = await harness()
    await locate()
    log.caller = 'stranger'
    await expect(locate()).rejects.toMatchObject({ code: 'session/not-found' })
    expect(log.reads).toBe(1)
  })
})

describe('the places a restarted Host starts with', () => {
  it('reads no log for a conversation whose stored log is unchanged, and maps its recorded folder as before', async () => {
    const first = await harness(storedLog(), true)
    expect(await first.locate(`${DEVICE_ROOT}/index.html`)).toBeDefined()
    await savedIds(first.log.placesFile, ['s1'])
    const restarted = await harness(first.log, true)
    expect(await restarted.locate(`${DEVICE_ROOT}/index.html`)).toBeDefined()
    expect(restarted.log.reads).toBe(1)
  })

  it('reads the log again when it changed while the Host was down', async () => {
    const first = await harness(storedLog(), true)
    await first.locate()
    await savedIds(first.log.placesFile, ['s1'])
    first.log.revision = 'r2'
    const restarted = await harness(first.log, true)
    await restarted.locate()
    expect(restarted.log.reads).toBe(2)
  })

  it('drops an erased conversation from the file', async () => {
    const first = await harness(storedLog(), true)
    await first.locate()
    await savedIds(first.log.placesFile, ['s1'])
    first.log.revision = undefined
    await expect(first.locate()).rejects.toMatchObject({ code: 'session/not-found' })
    await savedIds(first.log.placesFile, [])
  })

  it('reads every log again from a file of another directory state version or an entry that does not validate', async () => {
    const log = storedLog()
    const keep = (file: object): void => {
      rmSync(log.placesFile, { force: true })
      mkdirSync(dirname(log.placesFile), { recursive: true })
      writeFileSync(log.placesFile, JSON.stringify(file))
    }
    const valid = { revision: 'r1', workingDirectory: { cwd: null, root: null, roots: [DEVICE_ROOT] } }
    // Each Host that reads the log writes the file again; the spec waits for that write before replacing the file.
    keep({ version: 1, stateVersion: -1, places: { s1: valid } })
    await (await harness(log, true)).locate()
    await savedIds(log.placesFile, ['s1'])
    keep({ version: 1, stateVersion: 3, places: { s1: { revision: 'r1', workingDirectory: { roots: 'not a list' } } } })
    await (await harness(log, true)).locate()
    await savedIds(log.placesFile, ['s1'])
    keep({ version: 1, stateVersion: 3, places: { s1: valid } })
    await (await harness(log, true)).locate()
    expect(log.reads).toBe(2)
  })
})
