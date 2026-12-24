/**
 * Files a confined command created without group permission: the repair opens them to the users the folder's ACL
 * names, leaves key folders private, and runs as a jailed command when the turn that wrote them ends.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@aeven/agent'
import { SessionId } from '@aeven/session'
import JailSandboxProvider from '@aeven/sandbox-jail'
import type { Config } from '@aeven/sandbox-jail'
import LocalSubprocess from '@aeven/subprocess-local'
import { hostAccessArgv } from '../src/host-access.ts'

const scratches: string[] = []
function scratch(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratches.push(path)
  return path
}
afterAll(() => {
  for (const path of scratches) rmSync(path, { recursive: true, force: true })
})

const mode = (path: string): number => statSync(path).mode & 0o777

describe('hostAccessArgv', () => {
  it('gives group read to private files and group access to private folders, and leaves key folders closed', () => {
    const root = scratch('avn-host-access-')
    mkdirSync(join(root, 'previews'), { mode: 0o700 })
    writeFileSync(join(root, 'previews', 'page.png'), 'png', { mode: 0o600 })
    writeFileSync(join(root, 'photo.jpg'), 'jpg', { mode: 0o600 })
    writeFileSync(join(root, 'notes.md'), 'notes', { mode: 0o644 })
    mkdirSync(join(root, '.ssh'), { mode: 0o700 })
    writeFileSync(join(root, '.ssh', 'id_ed25519'), 'key', { mode: 0o600 })
    // `mkdirSync` and `writeFileSync` apply the umask; the modes under test are set exactly.
    chmodSync(join(root, 'notes.md'), 0o644)

    const [program, ...args] = hostAccessArgv([root])
    execFileSync(program as string, args)

    expect(mode(join(root, 'previews'))).toBe(0o770)
    expect(mode(join(root, 'previews', 'page.png'))).toBe(0o640)
    expect(mode(join(root, 'photo.jpg'))).toBe(0o640)
    expect(mode(join(root, 'notes.md'))).toBe(0o644)
    expect(mode(join(root, '.ssh'))).toBe(0o700)
    expect(mode(join(root, '.ssh', 'id_ed25519'))).toBe(0o600)
  })
})

describe('the repair after a turn', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  let fiber: { dispose: () => unknown } | undefined
  let ctx: Context | undefined

  beforeAll(() => { Object.defineProperty(process, 'platform', { value: 'linux' }) })
  afterAll(() => { Object.defineProperty(process, 'platform', platform) })
  afterEach(async () => {
    await fiber?.dispose()
    fiber = undefined
  })

  /** A stand-in program that answers its startup probe with success. */
  function program(name: string, body: string): string {
    const path = join(scratch('avn-jail-bin-'), name)
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return path
  }

  /** The provider with a command user whose helper records each argv it is started with instead of running it. */
  async function start(): Promise<{ sandbox: JailSandboxProvider; workspace: string; record: string }> {
    const accountsRoot = scratch('avn-jail-accounts-')
    const workspace = join(accountsRoot, 'alice', 'chats')
    mkdirSync(workspace, { recursive: true })
    const record = join(scratch('avn-jail-record-'), 'argv')
    const config = {
      accountsRoot,
      bwrap: program('bwrap', 'exit 0'),
      launcher: program('landlock-run', 'echo "landlock: fully enforced"'),
      readOnlyPaths: [], symlinks: {}, env: {}, tmpSizeMb: 64, hostname: 'jail', probeTimeoutMs: 5000,
      unlimitedAccounts: [], sessionAttachments: false, usageIntervalMs: 60_000,
      commandUser: { exec: program('sandbox-exec', `printf '%s\\n' "$@" >> ${record}`), group: 'unused', accountsPath: accountsRoot },
    } as Config
    ctx = new Context()
    await ctx.plugin(LocalSubprocess)
    let sandbox: JailSandboxProvider | undefined
    fiber = ctx.plugin({ name: 'jail-under-test', inject: ['subprocess'], apply: (inner: Context) => { sandbox = new JailSandboxProvider(inner, config) } })
    await (fiber as unknown as { then: (f: () => void) => Promise<void> })
    return { sandbox: sandbox as JailSandboxProvider, workspace, record }
  }

  const turnEnds = (sessionId: SessionId): unknown =>
    (ctx as Context).serial('agent/turn-stopping', { agent: { session: { id: sessionId } } as Agent, turn: 1, signal: new AbortController().signal })

  /** The argv the helper recorded, once its last argument (the workspace root) is written; the helper writes line by line. */
  async function recorded(record: string, last: string): Promise<string> {
    const complete = (): boolean => existsSync(record) && readFileSync(record, 'utf8').trimEnd().endsWith(`\n${last}`)
    for (let waited = 0; waited < 5_000 && !complete(); waited += 20) await new Promise((resolve) => { setTimeout(resolve, 20) })
    return existsSync(record) ? readFileSync(record, 'utf8') : ''
  }

  it('runs the repair in the workspace a session\'s command could write, once its turn ends', async () => {
    const { sandbox, workspace, record } = await start()
    const sessionId = SessionId('session-11111111-1111-4111-8111-111111111111')
    sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: workspace, sessionId })
    expect(existsSync(record)).toBe(false)

    const spawn = vi.spyOn((ctx as Context).subprocess, 'spawn')
    await turnEnds(sessionId)
    // The Host forks for no turn's repair: the subprocess provider owns how it starts.
    expect(spawn).toHaveBeenCalledTimes(1)
    const argv = await recorded(record, workspace)
    expect(argv).toContain('chmod g+rwx')
    expect(argv.trimEnd().split('\n').at(-1)).toBe(workspace)
  })

  it('runs nothing for a session whose turn only read', async () => {
    const { sandbox, workspace, record } = await start()
    const sessionId = SessionId('session-22222222-2222-4222-8222-222222222222')
    sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: workspace, sessionId })
    await turnEnds(sessionId)
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    expect(existsSync(record)).toBe(false)
  })
})
