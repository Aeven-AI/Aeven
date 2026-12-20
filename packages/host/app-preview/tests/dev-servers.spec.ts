/**
 * How long a project's dev server runs: a card picture and a closed preview leave it for the next opening of the app,
 * only so many wait at once, and one whose project's settings changed while it waited is started anew.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { DevServers, type DevProject } from '../src/dev-server.ts'

const IDLE_MS = 600_000
/** Past the pause an opened page may make, after which its server counts as idle. */
const PAUSED_MS = 15_001

let root: string
let servers: DevServers
/** Project folders whose dev server runs now, and every start in order. */
let running: Set<string>
let starts: string[]
/** Holds the answers of every dev server back while set. */
let held: Promise<void> | undefined
let site: Server

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  root = await mkdtemp(join(tmpdir(), 'avn-dev-servers-'))
  running = new Set()
  starts = []
  held = undefined
  servers = new DevServers({
    spawn, resolve: command => Promise.resolve(command), report: () => {},
    startTimeoutMs: IDLE_MS, installTimeoutMs: IDLE_MS, idleMs: IDLE_MS, maxIdle: 2, graceMs: 10, outputBytes: 1024,
  })
  site = createServer((req, res) => {
    const app = (req.url ?? '/').split('/')[1] as string
    void servers.forward(app, project(app), req, res, html => html, new Set())
  })
  await new Promise<void>((resolve) => { site.listen(0, '127.0.0.1', resolve) })
})

afterEach(async () => {
  await servers.stopAll()
  vi.useRealTimers()
  site.closeAllConnections()
  await new Promise<void>((resolve) => { site.close(() => { resolve() }) })
  await rm(root, { recursive: true, force: true })
})

/** A dev server on the port its command line names, which prints its address as Vite does. */
function spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
  const app = spec.cwd.slice(root.length + 1)
  starts.push(app)
  running.add(app)
  const stdout = new PassThrough()
  const server = createServer((_req, res) => { void Promise.resolve(held).then(() => { res.end(app) }) })
  const port = Number(spec.argv[spec.argv.indexOf('--port') + 1])
  server.listen(port, '127.0.0.1', () => { stdout.write(`Local: http://127.0.0.1:${String(port)}/\n`) })
  let exit: (outcome: { exitCode: number; signal: null }) => void
  const done = new Promise<{ exitCode: number; signal: null }>((resolve) => { exit = resolve })
  const terminate = (): void => {
    server.closeAllConnections()
    server.close(() => { running.delete(app); exit({ exitCode: 0, signal: null }) })
  }
  return { done, stdout, stderr: new PassThrough(), collected: {}, terminate, waitForExit: () => done } as unknown as SubprocessHandle
}

const project = (app: string): DevProject => ({ root: join(root, app), manager: 'npm', kind: 'vite', script: 'dev', builds: true })

/** Load an app's page through its preview. */
const load = (app: string): Promise<string> => new Promise((resolve, reject) => {
  request({ host: '127.0.0.1', port: (site.address() as AddressInfo).port, path: `/${app}/`, agent: false }, (res) => {
    let body = ''
    res.setEncoding('utf8').on('data', (chunk: string) => { body += chunk }).on('end', () => { resolve(body) })
  }).on('error', reject).end()
})

/** Draw an app's card picture from its dev server. */
const draw = async (app: string): Promise<void> => { (await servers.lend(project(app), 'picture'))?.release() }
const gone = async (...apps: string[]): Promise<void> => {
  await vi.waitFor(() => { for (const app of apps) expect(running.has(app)).toBe(false) })
}

describe('a dev server nothing uses', () => {
  it('serves the app a person opens after its card picture was drawn, without a second start', async () => {
    await draw('a')
    expect(await load('a')).toBe('a')
    expect(starts).toEqual(['a'])
  })

  it('waits for the next opening, and stops once the idle time passes', async () => {
    await load('a')
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1)
    expect(await load('a')).toBe('a')
    expect(starts).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    await gone('a')
  })

  it('makes room for others: those only a picture used stop first, then the least recently opened', async () => {
    await load('a')
    await vi.advanceTimersByTimeAsync(PAUSED_MS)
    await load('b')
    await vi.advanceTimersByTimeAsync(PAUSED_MS)
    await draw('picture')
    await gone('picture')
    expect([...running].sort()).toEqual(['a', 'b'])
    await load('a')
    await load('c')
    await vi.advanceTimersByTimeAsync(PAUSED_MS)
    await gone('b')
    expect([...running].sort()).toEqual(['a', 'c'])
  })

  it('never makes room with an app that is still loading', async () => {
    let answer = (): void => {}
    held = new Promise((resolve) => { answer = resolve })
    const slow = load('slow')
    await vi.waitFor(() => { expect(running.has('slow')).toBe(true) })
    for (const app of ['a', 'b', 'c']) await draw(app)
    await gone('a')
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    answer()
    expect(await slow).toBe('slow')
  })

  it('is started anew for an app whose settings changed meanwhile', async () => {
    await mkdir(join(root, 'a'))
    await writeFile(join(root, 'a/package.json'), '{}')
    await draw('a')
    await writeFile(join(root, 'a/main.ts'), 'a source file, which the server follows itself')
    await draw('a')
    expect(starts).toEqual(['a'])
    await writeFile(join(root, 'a/.env'), 'KEY=value')
    expect(await load('a')).toBe('a')
    expect(starts).toEqual(['a', 'a'])
  })

  it('stops with the preview, after which none starts', async () => {
    for (const app of ['a', 'b']) await draw(app)
    await servers.stopAll()
    expect([...running]).toEqual([])
    servers.warm(project('a'))
    expect(await servers.lend(project('b'), 'person')).toBeUndefined()
    expect(starts).toEqual(['a', 'b'])
  })
})
