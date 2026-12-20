import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ExecutorSubprocessRuntime } from '../src/index.ts'
import { Executor } from '../src/executor.ts'

const WORKER = fileURLToPath(new URL('../src/worker.ts', import.meta.url))
const OPTIONS: SpawnOptions = { cwd: '/', env: { PATH: process.env.PATH }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] }

/** Helpers and commands a test started, killed when it ends. */
const started: ChildProcess[] = []
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL')
})

describe.skipIf(process.platform === 'win32')('stopping the executor', () => {
  // Node closes a channel that is reading a message only after the next message, which a helper may never send.
  it('ends the helper and settles its commands when the channel stays open', async () => {
    const helper = spawn(process.execPath, [WORKER, '2'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    started.push(helper)
    helper.disconnect = () => {}
    const executor = new Executor({
      startHelper: () => helper,
      fallback: () => { throw new Error('no launcher is ready') },
      warn: () => {},
    })
    const command = await vi.waitFor(() => executor.spawnProcess('/bin/sleep', ['100'], OPTIONS), { interval: 20, timeout: 10_000 })
    started.push(command)
    const exited = new Promise<string>((resolve) => { command.once('exit', () => { resolve('exited') }) })

    executor.close()
    process.kill(-(command.pid ?? 0), 'SIGTERM')

    const late = new Promise<string>((resolve) => { setTimeout(() => { resolve('still waiting') }, 3_000) })
    expect(await Promise.race([exited, late])).toBe('exited')
    expect(helper.exitCode ?? helper.signalCode).not.toBeNull()
  }, 20_000)

  it('kills a helper that ignores the request to end', async () => {
    const helper = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); process.send("up"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    started.push(helper)
    await new Promise((resolve) => { helper.once('message', resolve) })
    const exited = new Promise((resolve) => { helper.once('exit', (_code, signal) => { resolve(signal) }) })
    new Executor({ startHelper: () => helper, fallback: spawn, warn: () => {} }).close()
    expect(await exited).toBe('SIGKILL')
  }, 20_000)

  it('ends the helper quietly when a message finds the Host gone', async () => {
    // What Node does with a message to a peer that has left before the disconnection was noticed.
    const gone = `const send = process.send.bind(process); process.send = (message, handle, options, done) => {
      if (message.t !== 'gone') return send(message, handle, options, done)
      const error = new Error('write EPIPE')
      process.nextTick(() => { if (typeof done === 'function') done(error); else process.emit('error', error) })
      return false
    }`
    const helper = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(gone)}`, WORKER, '1'], { stdio: ['ignore', 'inherit', 'pipe', 'ipc'] })
    started.push(helper)
    let complaint = ''
    helper.stderr?.on('data', (chunk: Buffer) => { complaint += chunk.toString() })
    const exited = new Promise<number | null>((resolve) => { helper.once('exit', (code) => { resolve(code) }) })
    const launcher = await new Promise<number>((resolve) => {
      helper.on('message', (message: { t: string; pid?: number }) => { if (message.t === 'ready') resolve(message.pid ?? 0) })
    })
    process.kill(-launcher, 'SIGKILL')
    expect(await exited).toBe(0)
    expect(complaint).toBe('')
  }, 20_000)

  it('disposes the runtime with a command still running well within the Host\'s shutdown window', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(ExecutorSubprocessRuntime, { poolSize: 4 })
    await fiber
    const outcomes: unknown[] = []
    for (let i = 0; i < 6; i += 1) {
      const output = { maxBytes: 1_000 }
      const handle = ctx.subprocess.spawn({ argv: ['/bin/sleep', '100'], cwd: '/', stdio: { stdin: 'ignore', stdout: output, stderr: output }, graceMs: 1_000 })
      void handle.done.then((outcome) => { outcomes.push(outcome) })
      // Some commands start in launchers and some, while the pool is empty, with ordinary spawns.
      if (i === 2) await new Promise((resolve) => { setTimeout(resolve, 500) })
    }
    const from = Date.now()
    await fiber.dispose()
    expect(Date.now() - from).toBeLessThan(3_000)
    expect(outcomes).toHaveLength(6)
  }, 20_000)
})
