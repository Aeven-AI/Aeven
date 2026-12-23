/** The environment a pooled launcher gives its command, and what of it other users could read meanwhile. */
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { Executor } from '../src/executor.ts'

const WORKER = fileURLToPath(new URL('../src/worker.ts', import.meta.url))
const options = (env: Record<string, string>): SpawnOptions => ({ cwd: '/', env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
const ENV = { PATH: '/usr/bin:/bin', PWD: '/elsewhere', GOOGLE_WORKSPACE_CLI_TOKEN: 'it\'s\na secret', DISCORD_AUTHORIZATION: 'Bearer hidden', PLAIN: 'a b' }

describe.skipIf(process.platform === 'win32')('a launched command\'s environment', () => {
  it('is exactly the one it was given', async () => {
    const executor = new Executor({
      startHelper: () => spawn(process.execPath, [WORKER, '1'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }),
      fallback: () => { throw new Error('no launcher is ready') },
      warn: () => {},
    })
    try {
      const print = ['-e', 'console.log(JSON.stringify(process.env))']
      const child = await vi.waitFor(() => executor.spawnProcess(process.execPath, print, options(ENV)), { interval: 20, timeout: 10_000 })
      const seen = JSON.parse(await text(child.stdout as NodeJS.ReadableStream)) as Record<string, string>
      // macOS adds this to every process that starts without it.
      Reflect.deleteProperty(seen, '__CF_USER_TEXT_ENCODING')
      expect(seen).toEqual(ENV)
    } finally {
      executor.close()
    }
  }, 20_000)

  it('keeps credentials out of every argument list', async () => {
    const helper = Object.assign(new EventEmitter(), {
      connected: true, send: () => true, kill: () => true, ref: () => {}, disconnect: () => {}, exitCode: 0, signalCode: null,
    })
    const executor = new Executor({ startHelper: () => helper as unknown as ChildProcess, fallback: () => { throw new Error('no launcher is ready') }, warn: () => {} })
    const control = new PassThrough()
    for (const which of ['stdin', 'stdout', 'stderr', 'control'] as const) helper.emit('message', { t: 'handle', id: 1, which }, which === 'control' ? control : new PassThrough())
    helper.emit('message', { t: 'ready', id: 1, pid: 1 })
    executor.spawnProcess(process.execPath, [], options(ENV))
    const script = await text(control)
    const argumentList = script.slice(script.indexOf('exec /usr/bin/env'))
    expect(argumentList).toContain('PLAIN=a b')
    expect(argumentList).not.toContain('secret')
    expect(argumentList).not.toContain('hidden')
    executor.close()
  })
})
