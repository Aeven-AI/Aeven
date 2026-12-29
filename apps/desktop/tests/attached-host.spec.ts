import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOST_LEASE_VERSION, hostLeasePath, tryAcquireFileLock } from '@aeven/home-paths'
import { planDesktopBackend } from '../src/attached-host.ts'

const homes: string[] = []
const locks: (() => void)[] = []

async function makeHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'avn-attach-'))
  homes.push(home)
  return home
}

/** Write a Host's record. A Host holds the kernel lock while it lives; `gone` leaves the lock free, as an ended Host does. */
async function advertise(home: string, pid: number, url?: string, gone = false, lifetime?: 'leased' | 'foreground'): Promise<void> {
  await mkdir(join(home, 'runtime'), { recursive: true })
  if (!gone) {
    const release = await tryAcquireFileLock(join(home, 'runtime', 'host.lock'))
    if (release !== undefined) locks.push(release)
  }
  await writeFile(hostLeasePath(home), JSON.stringify({
    version: HOST_LEASE_VERSION,
    pid,
    startedAt: '2026-09-14T00:00:00.000Z',
    ...(url === undefined ? {} : { url }),
    ...(lifetime === undefined ? {} : { lifetime }),
  }), 'utf8')
}

afterEach(async () => {
  for (const release of locks.splice(0)) release()
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

describe('desktop backend selection', () => {
  it('starts its own Host when the home advertises nothing', async () => {
    const home = await makeHome()
    const probe = vi.fn(async () => true)
    expect(await planDesktopBackend({ home, probe })).toMatchObject({ kind: 'spawn' })
    // Nothing to probe means no network work on the ordinary path.
    expect(probe).not.toHaveBeenCalled()
  })

  it('adopts a live Host that answers on its advertised URL', async () => {
    const home = await makeHome()
    // A live pid that is not ours, so the lease reads as a peer's.
    await advertise(home, process.pid === 1 ? 2 : process.pid, 'http://127.0.0.1:3080')
    const plan = await planDesktopBackend({
      home,
      ownPid: -1,
      probe: async () => true,
    })
    expect(plan).toEqual({ kind: 'attach', url: 'http://127.0.0.1:3080' })
  })

  it('refuses a competing Host when a terminal\'s Host no longer answers, and leaves that Host running', async () => {
    const home = await makeHome()
    await advertise(home, process.pid === 1 ? 2 : process.pid, 'http://127.0.0.1:3080', false, 'foreground')
    const end = vi.fn()
    await expect(planDesktopBackend({ home, ownPid: -1, waitMs: 0, probe: async () => false, end }))
      .rejects.toThrow('did not become ready')
    expect(end).not.toHaveBeenCalled()
  })

  it('ends a desktop-started Host that does not answer and starts its own', async () => {
    const home = await makeHome()
    // A real process stands for the hung Host; this test process holds the Host lock in its place.
    const hung = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      await advertise(home, hung.pid ?? -1, 'http://127.0.0.1:3080', false, 'leased')
      const exited = new Promise<void>((resolve) => { hung.once('exit', () => { resolve() }) })
      const plan = planDesktopBackend({
        home,
        ownPid: -1,
        waitMs: 0,
        pollMs: 10,
        probe: async () => false,
        end: (pid) => {
          process.kill(pid, 'SIGKILL')
          // The ended Host's lock goes with its process.
          void exited.then(() => { for (const release of locks.splice(0)) release() })
        },
      })
      await expect(plan).resolves.toEqual({ kind: 'spawn', reason: `the Host (pid ${String(hung.pid)}) did not answer and was ended` })
      expect(hung.signalCode).toBe('SIGKILL')
    } finally {
      hung.kill('SIGKILL')
    }
  })

  it('refuses a competing Host when the ended Host does not disappear', async () => {
    const home = await makeHome()
    await advertise(home, process.pid === 1 ? 2 : process.pid, 'http://127.0.0.1:3080', false, 'leased')
    const end = vi.fn()
    await expect(planDesktopBackend({ home, ownPid: -1, waitMs: 0, endWaitMs: 0, probe: async () => false, end }))
      .rejects.toThrow('did not become ready')
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('ignores a lease whose process is gone, without probing it', async () => {
    const home = await makeHome()
    await advertise(home, 2 ** 30, 'http://127.0.0.1:3080')
    const probe = vi.fn(async () => true)
    expect(await planDesktopBackend({ home, ownPid: -1, probe })).toMatchObject({ kind: 'spawn' })
    expect(probe).not.toHaveBeenCalled()
  })

  it('starts its own Host over the record of an ended Host whose process id another program has', async () => {
    const home = await makeHome()
    // After a restart of the machine the record is still there and its process id names some other program.
    await advertise(home, process.pid === 1 ? 2 : process.pid, 'http://127.0.0.1:3080', true)
    const probe = vi.fn(async () => false)
    expect(await planDesktopBackend({ home, ownPid: -1, waitMs: 0, probe })).toMatchObject({ kind: 'spawn' })
    expect(probe).not.toHaveBeenCalled()
  })

  it('refuses a competing Host when the live incumbent advertises no URL', async () => {
    const home = await makeHome()
    // A carrier-only Host has no HTTP surface, so it cannot be rendered here.
    await advertise(home, process.pid === 1 ? 2 : process.pid, undefined, false, 'foreground')
    const probe = vi.fn(async () => true)
    await expect(planDesktopBackend({ home, ownPid: -1, waitMs: 0, probe })).rejects.toThrow('did not become ready')
    expect(probe).not.toHaveBeenCalled()
  })

  it('never adopts the shell\'s own lease', async () => {
    const home = await makeHome()
    await advertise(home, 4242, 'http://127.0.0.1:3080')
    const probe = vi.fn(async () => true)
    expect(await planDesktopBackend({ home, ownPid: 4242, probe })).toMatchObject({ kind: 'spawn' })
    expect(probe).not.toHaveBeenCalled()
  })

  it('refuses a competing Host when the live incumbent probe fails', async () => {
    const home = await makeHome()
    await advertise(home, process.pid === 1 ? 2 : process.pid, 'http://127.0.0.1:3080', false, 'foreground')
    await expect(planDesktopBackend({
      home,
      ownPid: -1,
      waitMs: 0,
      probe: async () => { throw new Error('connection refused') },
    })).rejects.toThrow('did not become ready')
  })
})
