/** A phone app opened on a device: what runs first where its packages are missing, and what its dev server's refusal says. */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceService, DeviceSession } from '@aeven/device'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { DevServers, type DevProject } from '../src/dev-server.ts'
import { PhoneDevices } from '../src/phone-devices.ts'

let root: string
let commands: string[][]
let reports: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'avn-phone-'))
  commands = []
  reports = []
})

afterEach(async () => { await rm(root, { recursive: true, force: true }) })

/** Dev servers whose package manager writes `node_modules` and ends with the given status. */
function setUp(exitCode: number): { phones: PhoneDevices; project: DevProject } {
  const servers = new DevServers({
    spawn: (spec: SubprocessSpawnSpec) => {
      commands.push([...spec.argv])
      const done = mkdir(join(root, 'node_modules')).then(() => ({ exitCode, signal: null }))
      return { done, collected: {}, terminate: () => {}, waitForExit: () => done } as unknown as SubprocessHandle
    },
    resolve: command => Promise.resolve(`/bin/${command}`),
    startTimeoutMs: 1000, installTimeoutMs: 1000, idleMs: 1000, maxIdle: 2, graceMs: 10, outputBytes: 1024,
    report: (message) => { reports.push(message) },
  })
  return {
    phones: new PhoneDevices({ devices: () => ({}) as DeviceService, servers, openTimeoutMs: 1000 }),
    project: { root, manager: 'npm', kind: 'expo', script: 'dev', builds: true },
  }
}

describe('a phone app without its packages', () => {
  it('installs them once for callers at the same moment, and not again', async () => {
    const { phones, project } = setUp(0)
    expect(await Promise.all([phones.prepare(project), phones.prepare(project)])).toEqual([undefined, undefined])
    expect(await phones.prepare(project)).toBeUndefined()
    expect(commands).toEqual([['/bin/npm', 'install', '--no-audit', '--no-fund', '--prefer-offline']])
  })

  it('refuses when they cannot be installed, reports it, and leaves no part of them', async () => {
    const { phones, project } = setUp(1)
    expect(await phones.prepare(project)).toBe('not-installed')
    expect(existsSync(join(root, 'node_modules'))).toBe(false)
    expect(reports).toHaveLength(1)
  })
})

describe('a phone app whose device is starting', () => {
  it("has the device's own code compiled, and the dev server given back", async () => {
    const asked: string[] = []
    const metro = createServer((request, response) => {
      asked.push(`${String(request.headers['expo-platform'])} ${request.url ?? ''}`)
      if (request.url === '/') response.end(JSON.stringify({ launchAsset: { url: 'http://192.168.1.2:8081/entry.bundle?platform=ios' } }))
      else response.end('code')
    })
    await new Promise<void>((resolve) => { metro.listen(0, '127.0.0.1', resolve) })
    const release = vi.fn()
    const servers = {
      install: () => Promise.resolve(true),
      lend: () => Promise.resolve({ origin: `http://127.0.0.1:${String((metro.address() as AddressInfo).port)}`, release }),
    } as unknown as DevServers
    try {
      const phones = new PhoneDevices({ devices: () => ({}) as DeviceService, servers, openTimeoutMs: 1000 })
      const project: DevProject = { root, manager: 'npm', kind: 'expo', script: 'dev', builds: true }
      await phones.compile(project, 'ios', new AbortController().signal)
      expect(asked).toEqual(['ios /', 'undefined /entry.bundle?platform=ios'])
      expect(release).toHaveBeenCalledOnce()
      // A device that did not open leaves nothing to do, and no failure.
      await phones.compile(project, 'ios', AbortSignal.abort())
      expect(asked).toHaveLength(2)
    } finally {
      metro.closeAllConnections()
      await new Promise<void>((resolve) => { metro.close(() => { resolve() }) })
    }
  })
})

describe('a dev server that does not open the app on a device', () => {
  it.each([
    ['a page', '<html>Cannot POST</html>', 'the dev server answered 500'],
    ['nothing', '', 'the dev server answered 500'],
    ['an empty JSON value', 'null', 'the dev server answered 500'],
    ['its reason', '{"error":"No simulator is booted."}', 'No simulator is booted.'],
  ])('is told by its status where it answers with %s, else by its reason', async (_, body, detail) => {
    const metro = createServer((_request, response) => { response.writeHead(500).end(body) })
    await new Promise<void>((resolve) => { metro.listen(0, '127.0.0.1', resolve) })
    const release = vi.fn()
    const servers = {
      install: () => Promise.resolve(true),
      lend: () => Promise.resolve({ origin: `http://127.0.0.1:${String((metro.address() as AddressInfo).port)}`, release }),
    } as unknown as DevServers
    try {
      const phones = new PhoneDevices({ devices: () => ({}) as DeviceService, servers, openTimeoutMs: 1000 })
      const told = await phones.open(
        { platform: 'ios' } as DeviceSession, { root, manager: 'npm', kind: 'expo', script: 'dev', builds: true }, new AbortController().signal,
      )
      expect(told).toEqual({ kind: 'failed', detail })
      expect(release).toHaveBeenCalledOnce()
    } finally {
      metro.closeAllConnections()
      await new Promise<void>((resolve) => { metro.close(() => { resolve() }) })
    }
  })
})
