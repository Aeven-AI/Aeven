import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncthingFileSync from '../../../packages/sync/file-sync-syncthing/src/index.ts'
import {
  createProcessShutdown,
  PROCESS_SHUTDOWN_TIMEOUT_MS,
  watchStopping,
} from '../src/process-shutdown.ts'

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('process shutdown', () => {
  it('leaves the other plugins time to stop after Syncthing is killed', () => {
    const { stopGraceMs } = SyncthingFileSync.Config({ home: '/tmp/syncthing', binary: 'syncthing' } as never)
    expect(stopGraceMs).toBeLessThanOrEqual(PROCESS_SHUTDOWN_TIMEOUT_MS - 2_000)
  })

  it('completes naturally after disposal resolves and forces exit when it rejects', async () => {
    const resolvedExit = vi.fn()
    const resolvedComplete = vi.fn()
    const resolved = createProcessShutdown(() => Promise.resolve(), resolvedExit, resolvedComplete)
    await resolved.shutdown(0)
    expect(resolvedComplete).toHaveBeenCalledOnce()
    expect(resolvedComplete).toHaveBeenCalledWith(0)
    expect(resolvedExit).not.toHaveBeenCalled()

    const rejectedExit = vi.fn()
    const rejectedComplete = vi.fn()
    const rejected = createProcessShutdown(
      () => Promise.reject(new Error('dispose failed')),
      rejectedExit,
      rejectedComplete,
    )
    await rejected.shutdown(1)
    expect(rejectedExit).toHaveBeenCalledOnce()
    expect(rejectedExit).toHaveBeenCalledWith(1)
    expect(rejectedComplete).not.toHaveBeenCalled()
  })

  it('uses process.exitCode for default normal completion', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(_code => undefined as never)
    const originalExitCode = process.exitCode
    process.exitCode = undefined
    const shutdown = createProcessShutdown(() => Promise.resolve())

    try {
      await shutdown.shutdown(7)

      expect(process.exitCode).toBe(7)
      expect(exit).not.toHaveBeenCalled()
    } finally {
      process.exitCode = originalExitCode
    }
  })

  it('forces exit when graceful disposal reaches its bound', async () => {
    vi.useFakeTimers()
    const disposal = deferred()
    const exit = vi.fn()
    const complete = vi.fn()
    const shutdown = createProcessShutdown(() => disposal.promise, exit, complete)
    const pending = shutdown.shutdown(0)

    await vi.advanceTimersByTimeAsync(PROCESS_SHUTDOWN_TIMEOUT_MS - 1)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)

    disposal.resolve()
    await pending
    expect(exit).toHaveBeenCalledOnce()
    expect(complete).not.toHaveBeenCalled()
  })

  it('honors a caller-supplied grace period', async () => {
    vi.useFakeTimers()
    const disposal = deferred()
    const exit = vi.fn()
    const shutdown = createProcessShutdown(() => disposal.promise, exit, vi.fn(), 25)
    const pending = shutdown.shutdown(0)

    await vi.advanceTimersByTimeAsync(24)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledOnce()

    disposal.resolve()
    await pending
  })

  it('lets Ctrl+C force a normal shutdown already stuck in disposal', async () => {
    const disposal = deferred()
    const exit = vi.fn()
    const complete = vi.fn()
    const shutdown = createProcessShutdown(() => disposal.promise, exit, complete)
    const pending = shutdown.shutdown(0)

    shutdown.interrupt(130)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(130)

    disposal.resolve()
    await pending
    expect(exit).toHaveBeenCalledOnce()
    expect(complete).not.toHaveBeenCalled()
  })

  it('exits naturally after signal disposal, and is forced to when something keeps the process running', async () => {
    vi.useFakeTimers()
    const disposal = deferred()
    const exit = vi.fn()
    const complete = vi.fn()
    const warnings: string[] = []
    const shutdown = createProcessShutdown(
      () => disposal.promise, exit, complete, undefined, (message) => { warnings.push(message) }, undefined, () => ['PipeWrap'],
    )

    shutdown.interrupt(143)
    disposal.resolve()
    await shutdown.shutdown(0)

    await vi.advanceTimersByTimeAsync(PROCESS_SHUTDOWN_TIMEOUT_MS - 1)
    expect(exit).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledWith(143)

    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(143)
    expect(warnings).toEqual(['shutdown: the process was still running 5000 ms after it was told to stop, with the application disposed; exiting; still open: PipeWrap'])
  })

  it('lets a process with nothing open exit at once, and ends one whose child left a program holding its pipe', async () => {
    const module = new URL('../src/process-shutdown.ts', import.meta.url).href
    const stop = async (held: boolean): Promise<{ ms: number; code: number | null; said: string }> => {
      const child = spawn(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', [
        `import { createProcessShutdown } from ${JSON.stringify(module)}`,
        'import { spawn } from "node:child_process"',
        ...held ? ['const left = spawn("/bin/sh", ["-c", "sleep 20 & exit 0"], { stdio: ["ignore", "pipe", "ignore"] })', 'left.stdout.resume()'] : [],
        'const shutdown = createProcessShutdown(() => Promise.resolve(), undefined, undefined, 1_000)',
        'process.on("SIGTERM", () => shutdown.interrupt(0))',
        'setTimeout(() => {}, 300)',
        'process.stdout.write("ready")',
      ].join('\n')], { stdio: ['ignore', 'pipe', 'pipe'] })
      let said = ''
      child.stderr.on('data', (part: Buffer) => { said += part.toString() })
      await once(child.stdout, 'data')
      const from = Date.now()
      child.kill('SIGTERM')
      const [code] = await once(child, 'exit') as [number | null]
      return { ms: Date.now() - from, code, said }
    }
    const [free, held] = await Promise.all([stop(false), stop(true)])
    expect(free).toMatchObject({ code: 0, said: '' })
    expect(free.ms).toBeLessThan(1_000)
    expect(held.code).toBe(0)
    expect(held.said).toContain('still open: PipeWrap')
  }, 15_000)

  it('drains on the first signal and forces on the second signal', async () => {
    const disposal = deferred()
    const dispose = vi.fn(() => disposal.promise)
    const exit = vi.fn()
    const shutdown = createProcessShutdown(dispose, exit, vi.fn())

    shutdown.interrupt(143)
    await Promise.resolve()
    expect(dispose).toHaveBeenCalledOnce()
    expect(exit).not.toHaveBeenCalled()

    shutdown.interrupt(130)
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(130)

    disposal.resolve()
    await shutdown.shutdown(0)
    expect(exit).toHaveBeenCalledOnce()
  })

  it('coalesces normal shutdown calls without treating them as escalation', async () => {
    const disposal = deferred()
    const exit = vi.fn()
    const complete = vi.fn()
    const shutdown = createProcessShutdown(() => disposal.promise, exit, complete)

    const first = shutdown.shutdown(0)
    const second = shutdown.shutdown(1)
    expect(second).toBe(first)
    expect(exit).not.toHaveBeenCalled()

    disposal.resolve()
    await first
    expect(complete).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledWith(0)
    expect(exit).not.toHaveBeenCalled()
  })

  it('lets a signal force exit while natural completion drains remaining handles', async () => {
    const exit = vi.fn()
    const complete = vi.fn()
    const shutdown = createProcessShutdown(() => Promise.resolve(), exit, complete)

    await shutdown.shutdown(0)
    shutdown.interrupt(130)

    expect(complete).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(130)
  })

  it('names the plugins that were still stopping when it forces the exit', async () => {
    const ctx = new Context()
    const held = deferred()
    await ctx.plugin({
      name: 'parent',
      apply: async (parent: Context) => {
        await parent.plugin({ name: 'slow', apply: (child: Context) => { child.effect(() => () => held.promise) } })
        await parent.plugin({ name: 'quick', apply: (child: Context) => { child.effect(() => () => Promise.resolve()) } })
      },
    })
    const warnings: string[] = []
    const exited = deferred()
    const stopping = watchStopping(ctx)
    const shutdown = createProcessShutdown(
      () => ctx.fiber.dispose(), () => { exited.resolve() }, vi.fn(), 50, (message) => { warnings.push(message) }, stopping,
    )
    const pending = shutdown.shutdown(0)
    await exited.promise

    expect(warnings).toEqual(['shutdown: the application did not finish disposing within 50 ms; exiting; still stopping: slow'])
    held.resolve()
    await pending
    expect(stopping()).toEqual([])
  })
})
