/**
 * Where an idle conversation ran is read from its stored log once per stored revision. The Created page's scans ask
 * for the same conversation once per file it names, so each ask that read the whole log held the Host for as long as
 * that took: a changed or erased log is read again, a failed read is not kept, and every ask still checks the caller.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@aeven/fs-local'
import { SandboxPolicyService } from '@aeven/sandbox-policy'
import { SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import TypertRegistry from '@aeven/typert-registry'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceFiles } from '../src/index.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

const S1 = SessionId('s1')

/**
 * Mount the workspace service over one idle conversation whose stored log this spec controls.
 * @returns the service, the stored log's state, and how many times its whole log was read.
 */
async function harness() {
  const workspace = mkdtempSync(join(tmpdir(), 'avn-stored-place-'))
  dirs.push(workspace)
  writeFileSync(join(workspace, 'index.html'), '<main></main>\n')
  const header = { id: S1, cwd: workspace, owner: 'owner-1' }
  const log = {
    /** The stored log's revision, or undefined once it is erased. */
    revision: 'r1' as string | undefined,
    reads: 0,
    caller: 'owner-1',
    /** Runs during each whole-log read, before it answers. */
    duringRead: (): void | Promise<void> => {},
    failNextRead: false,
  }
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
      return { header, projections: { values: {} }, [Symbol.dispose]() {} }
    },
  })
  ctx.set('sessionPersistence', {
    snapshot: async () => log.revision === undefined ? undefined : { header, revision: log.revision },
  })
  ctx.set('identityUsers', {
    actingUser: () => ({ id: log.caller }),
    mayReach: (state: { owner?: string }) => state.owner === log.caller,
  })
  await ctx.plugin(WorkspaceFiles, WorkspaceFiles.Config({} as Parameters<typeof WorkspaceFiles.Config>[0]))
  const files = ctx.get('workspaceFiles') as WorkspaceFiles
  const locate = (path = 'index.html') => files.locateFile(S1, path, new AbortController().signal, false)
  return { locate, log }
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
