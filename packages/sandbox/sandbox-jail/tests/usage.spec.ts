import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SandboxUnavailableError } from '@aeven/sandbox'
import JailSandboxProvider from '@aeven/sandbox-jail'
import type { Config } from '@aeven/sandbox-jail'
import { AccountCgroups } from '../src/cgroup.ts'

const LIMITS = { memoryMax: 'max', pidsMax: 'max', cpuMax: 'max 100000', cpuWeight: '100' }

function scratch(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

/** A stand-in for a program the provider probes at startup, answering success. */
function succeeding(name: string, output = ''): string {
  const path = join(scratch('avn-jail-bin-'), name)
  writeFileSync(path, `#!/bin/sh\necho "${output}"\nexit 0\n`, { mode: 0o755 })
  return path
}

function writeCpu(group: string, usec: number): void {
  writeFileSync(join(group, 'cpu.stat'), `usage_usec ${usec}\nuser_usec ${usec}\nsystem_usec 0\n`)
}

describe('AccountCgroups.cpuUsec', () => {
  it('reads the CPU time of each account group created in this lifetime, skipping a removed or unreadable one', () => {
    const root = scratch('avn-cgroup-')
    const cgroups = new AccountCgroups(root, LIMITS, LIMITS, undefined, scratch('avn-accounts-'))
    const alice = cgroups.groupOf('alice')
    const bob = cgroups.groupOf('bob')
    cgroups.groupOf('carol')
    // A group from an earlier lifetime is on disk but was not created by this instance.
    mkdirSync(join(root, 'jail', 'acct-dave'))
    writeCpu(join(root, 'jail', 'acct-dave'), 9)
    writeCpu(alice, 1_500_000)
    writeFileSync(join(bob, 'cpu.stat'), 'user_usec 4\n')

    expect([...cgroups.cpuUsec()]).toEqual([['alice', 1_500_000]])
  })
})

describe('sandbox-jail usage reports and admission', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  let ctx: Context | undefined

  beforeAll(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', platform)
  })

  let fiber: { dispose: () => unknown } | undefined

  afterEach(async () => {
    vi.useRealTimers()
    await stop()
  })

  async function stop() {
    await fiber?.dispose()
    fiber = undefined
    ctx = undefined
  }

  /**
   * Start the provider with every field its schema would default stated, inside a plugin so stopping it disposes its
   * effects; `ctx.plugin(JailSandboxProvider)` would also demand the optional `commandUser` and `cgroup` blocks.
   */
  async function start(config: Partial<Config> & { accountsRoot: string }): Promise<JailSandboxProvider> {
    ctx = new Context()
    let sandbox: JailSandboxProvider | undefined
    const full = {
      bwrap: succeeding('bwrap'),
      launcher: succeeding('landlock-run', 'landlock: fully enforced'),
      readOnlyPaths: [],
      symlinks: {},
      env: {},
      tmpSizeMb: 64,
      hostname: 'jail',
      probeTimeoutMs: 5000,
      unlimitedAccounts: [],
      sessionAttachments: false,
      usageIntervalMs: 60_000,
      ...config,
    } as Config
    fiber = ctx.plugin({ name: 'jail-under-test', apply: (inner: Context) => { sandbox = new JailSandboxProvider(inner, full) } })
    await (fiber as unknown as { then: (f: () => void) => Promise<void> })
    return sandbox as JailSandboxProvider
  }

  async function setup(extra: Partial<Config> = {}) {
    const accountsRoot = scratch('avn-jail-accounts-')
    const cgroupRoot = scratch('avn-jail-cgroup-')
    mkdirSync(join(accountsRoot, 'alice'))
    const usage: { account: string; cpuSeconds: number }[] = []
    const sandbox = await start({ accountsRoot, cgroup: { root: cgroupRoot, total: LIMITS, account: LIMITS }, ...extra })
    ctx?.on('sandbox-jail/usage', (report) => { usage.push(report) })
    const confine = () => sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: join(accountsRoot, 'alice') })
    return { usage, confine, group: join(cgroupRoot, 'jail', 'acct-alice'), accountsRoot }
  }

  it('reports the CPU seconds an account used since its previous report, and once more on stop', async () => {
    vi.useFakeTimers()
    const { usage, confine, group } = await setup({ usageIntervalMs: 1000 })
    confine()
    writeCpu(group, 2_000_000)

    vi.advanceTimersByTime(1000)
    expect(usage).toEqual([{ account: 'alice', cpuSeconds: 2 }])

    // No new CPU time, no report.
    vi.advanceTimersByTime(1000)
    expect(usage).toHaveLength(1)

    writeCpu(group, 2_500_000)
    await stop()
    expect(usage).toEqual([{ account: 'alice', cpuSeconds: 2 }, { account: 'alice', cpuSeconds: 0.5 }])
  })

  it('reports what an account used so far when asked, and only once', async () => {
    const { usage, confine, group } = await setup()
    confine()
    writeCpu(group, 1_500_000)

    ctx?.emit('sandbox-jail/report-usage')
    ctx?.emit('sandbox-jail/report-usage')
    await stop()
    expect(usage).toEqual([{ account: 'alice', cpuSeconds: 1.5 }])
  })

  it('confines a command no admit listener refuses, and refuses one with the listener\'s reason', async () => {
    const { confine } = await setup()
    expect(confine().argv.length).toBeGreaterThan(1)

    expect(() => (ctx?.sandbox as JailSandboxProvider).confine(['true'], { mode: 'workspace-write', workspaceRoot: tmpdir() }))
      .toThrow('is not inside one account directory')

    ctx?.on('sandbox-jail/admit', account => account === 'alice' ? 'credit is used up' : undefined)
    expect(confine).toThrow(SandboxUnavailableError)
    expect(confine).toThrow('credit is used up')
  })

  it('mounts the owner\'s other workspace folders and shared projects read-only, and none of another account, a project of others, or around the workspace', async () => {
    const { accountsRoot } = await setup()
    const now = join(accountsRoot, 'alice', '.aeven-projects', 'now')
    const earlier = join(accountsRoot, 'alice', '.aeven-projects', 'earlier')
    const foreign = join(accountsRoot, 'bob', 'site')
    const project = join(accountsRoot, '.projects', '0123456789abcdef0123456789abcdef')
    const others = join(accountsRoot, '.projects', 'fedcba9876543210fedcba9876543210')
    for (const folder of [now, earlier, foreign, project, others]) mkdirSync(folder, { recursive: true })
    ctx?.provide('sync')
    ctx?.set('sync', { projectMembers: (id: string) => new Set(id === '0123456789abcdef0123456789abcdef' ? ['alice', 'bob'] : ['bob']) } as never)
    const { argv } = (ctx?.sandbox as JailSandboxProvider).confine(['true'], {
      mode: 'workspace-write', workspaceRoot: now,
      additionalReadableRoots: [earlier, foreign, project, others, join(project, 'inside'), join(accountsRoot, 'alice'), now],
    })

    expect(argv.flatMap((arg, i) => arg === '--ro-bind-try' ? [argv[i + 2]] : [])).toEqual([earlier, project])
    expect(argv.flatMap((arg, i) => arg === '--bind' ? [argv[i + 2]] : [])).toEqual([now])
  })

  it('runs a command in a shared project\'s folder for the member who started the turn', async () => {
    const { accountsRoot } = await setup()
    const projectId = '0123456789abcdef0123456789abcdef'
    const project = join(accountsRoot, '.projects', projectId)
    mkdirSync(project, { recursive: true })
    // Each session's turn acts for this account; `s-alice-bob` is alice's chat whose current turn bob started.
    const actors = new Map([['s-alice', 'alice'], ['s-bob', 'bob'], ['s-carol', 'carol'], ['s-alice-bob', 'bob']])
    const members = new Set(['alice', 'bob'])
    ctx?.provide('agents')
    ctx?.provide('sync')
    ctx?.set('agents', { get: (id: string) => actors.has(id) ? { session: { header: { owner: 'alice' }, actor: () => actors.get(id) } } : undefined } as never)
    ctx?.set('sync', { projectMembers: (id: string) => id === projectId ? members : new Set() } as never)
    const admitted: string[] = []
    ctx?.on('sandbox-jail/admit', (account) => { admitted.push(account) })
    const sandbox = ctx?.sandbox as JailSandboxProvider
    const confine = (sessionId?: string) =>
      sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: project, ...sessionId === undefined ? {} : { sessionId: sessionId as never } }).argv
    const bindsOf = (argv: readonly string[]) => argv.flatMap((arg, i) => argv[i + 1] === project && argv[i + 2] === project ? [arg] : [])

    expect(bindsOf(confine('s-alice'))).toEqual(['--bind'])
    // Every member's commands work in the project's folder, so none of them keeps its home there.
    const homeOf = (argv: readonly string[]) => argv[argv.findIndex((arg, i) => arg === '--setenv' && argv[i + 1] === 'HOME') + 2]
    const bob = confine('s-bob')
    expect(homeOf(bob)).toBe('/tmp')
    expect(bindsOf(bob)).toEqual(['--bind'])
    expect(bindsOf(confine('s-alice-bob'))).toEqual(['--bind'])
    expect(admitted).toEqual(['alice', 'bob', 'bob'])

    // The member who started the turn reads their own other folders beside the project, and no other member's.
    const mine = join(accountsRoot, 'bob', '.aeven-projects', 'site')
    const alices = join(accountsRoot, 'alice', '.aeven-projects', 'studio')
    for (const folder of [mine, alices]) mkdirSync(folder, { recursive: true })
    const reading = sandbox.confine(['true'], {
      mode: 'workspace-write', workspaceRoot: project, sessionId: 's-alice-bob' as never, additionalReadableRoots: [mine, alices],
    }).argv
    expect(reading.flatMap((arg, i) => arg === '--ro-bind-try' ? [reading[i + 2]] : [])).toEqual([mine])

    expect(() => confine('s-carol')).toThrow(SandboxUnavailableError)
    expect(() => confine()).toThrow('is a shared project this session\'s account does not work on here')

    // A terminal alice opens in her chat whose current turn bob started runs as alice, the person at the keyboard,
    // and one she opens before the chat's agent loaded is not refused; one naming a non-member is.
    admitted.length = 0
    const asAccount = (account: string, sessionId?: string) => sandbox.confine(['true'], {
      mode: 'workspace-write', workspaceRoot: project, account, ...sessionId === undefined ? {} : { sessionId: sessionId as never },
    })
    asAccount('alice', 's-alice-bob')
    asAccount('alice', 's-unloaded')
    expect(admitted).toEqual(['alice', 'alice'])
    expect(() => asAccount('carol', 's-alice')).toThrow(SandboxUnavailableError)
    members.delete('alice')
    expect(() => confine('s-alice')).toThrow(SandboxUnavailableError)
  })

  it('runs the Host\'s upkeep of a shared project as the project, at no member\'s cost or credentials', async () => {
    const { accountsRoot, usage, group } = await setup()
    const projectId = '0123456789abcdef0123456789abcdef'
    const project = join(accountsRoot, '.projects', projectId)
    const otherProject = join(accountsRoot, '.projects', 'fedcba9876543210fedcba9876543210')
    for (const folder of [project, otherProject]) mkdirSync(folder, { recursive: true })
    const members = new Set(['alice', 'bob'])
    ctx?.provide('sync')
    ctx?.set('sync', { projectMembers: (id: string) => id === projectId ? members : new Set() } as never)
    const admitted: string[] = []
    ctx?.on('sandbox-jail/admit', (account) => {
      admitted.push(account)
      return 'credit is used up'
    })
    const sandbox = ctx?.sandbox as JailSandboxProvider
    const upkeep = (workspaceRoot: string, additionalWritableRoots: string[] = []) =>
      sandbox.confine(['git', 'status'], { mode: 'workspace-write', workspaceRoot, additionalWritableRoots, upkeep: true }).argv

    const argv = upkeep(project, [join(project, '.transfer'), join(accountsRoot, 'alice'), otherProject])
    const projectGroup = join(group, '..', `acct-project-${projectId}`)
    expect(argv).toContain(projectGroup)
    // Its view is the project's folder alone: no member's folder, and no other project's.
    const bound = argv.flatMap((arg, i) => arg === '--bind' ? [argv[i + 2]] : [])
    expect(bound).toEqual([project, join(project, '.transfer')])
    expect(admitted).toEqual([])

    writeCpu(projectGroup, 3_000_000)
    ctx?.emit('sandbox-jail/report-usage')
    expect(usage).toEqual([])

    // Upkeep of an account's own folder stays the account's, and a project nobody here syncs stays closed.
    expect(() => upkeep(join(accountsRoot, 'alice'))).toThrow('credit is used up')
    expect(() => upkeep(otherProject)).toThrow(SandboxUnavailableError)
    members.clear()
    expect(() => upkeep(project)).toThrow(SandboxUnavailableError)
  })

  it('reports nothing without cgroups', async () => {
    const accountsRoot = scratch('avn-jail-accounts-')
    const usage: unknown[] = []
    await start({ accountsRoot })
    ctx?.on('sandbox-jail/usage', (report) => { usage.push(report) })
    await stop()
    rmSync(accountsRoot, { recursive: true, force: true })
    expect(usage).toEqual([])
  })
})
