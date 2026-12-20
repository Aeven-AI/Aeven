/** A phone app whose folder lacks its packages, opened on a device: what runs before the device shows it. */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DeviceService } from '@aeven/device'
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
