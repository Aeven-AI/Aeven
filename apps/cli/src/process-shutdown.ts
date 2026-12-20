/** Bounded, escalating process shutdown for the long-lived CLI surfaces. */

import { spawn } from 'node:child_process'
import { Socket } from 'node:net'
import { WriteStream } from 'node:tty'
import { FiberState, type Context, type Fiber } from '@deepseek-ai/cordis'

/** Maximum time from a stop request to process exit: disposing the application tree, and what stays open after it. */
export const PROCESS_SHUTDOWN_TIMEOUT_MS = 5_000

/** How long a stopped process runs on for nothing but timers: no plugin is left that a timer could serve. */
export const TIMERS_ONLY_GRACE_MS = 1_000

/** How often a disposed process looks at what still keeps it running. */
const OPEN_CHECK_MS = 100

/** The resource kinds Node reports for timers that are due later or at once. */
const TIMER_KINDS: ReadonlySet<string> = new Set(['Timeout', 'Immediate'])

/** How long a forced `process.exit` may take before the process is killed. */
export const FORCED_EXIT_GRACE_MS = 2_000

/**
 * The watchdog a forced exit starts: given the process id and a grace in ms, it SIGKILLs that process once the grace
 * passes, and ends at once when the process is gone, which it reads as its own parent changing. A detached process
 * keeps its parent's pid as `ppid` until that parent exits, so the pid it kills is never a reused one.
 */
const WATCHDOG = [
  'const [pid, grace] = process.argv.slice(1).map(Number)',
  'const parent = process.ppid',
  'const deadline = Date.now() + grace',
  'setInterval(() => {',
  '  if (process.ppid !== parent) process.exit(0)',
  '  if (Date.now() < deadline) return',
  '  try { process.kill(pid, "SIGKILL") } catch { /* ESRCH: the process ended meanwhile */ }',
  '  process.exit(0)',
  '}, 50)',
].join('\n')

/**
 * Exit now with `code`. `process.exit` waits for every worker thread to stop, and a worker inside a native call, such
 * as a SQLite query or a model inference, stops only when that call returns, so the exit can take as long as the
 * call. A detached watchdog therefore kills the process if the exit has not finished after `graceMs`. Windows does
 * not reparent an orphan, so the watchdog could not tell its parent left; there the exit runs without one.
 * @param code - the exit code.
 * @param graceMs - how long the exit may take before the watchdog kills the process.
 */
export function exitNow(code: number, graceMs = FORCED_EXIT_GRACE_MS): void {
  if (process.platform !== 'win32') {
    spawn(process.execPath, ['-e', WATCHDOG, String(process.pid), String(graceMs)], { detached: true, stdio: 'ignore' }).unref()
  }
  process.exit(code)
}

/**
 * Note every plugin of an application, to name the ones that hold up its disposal. Call it before disposal starts: a
 * plugin leaves the registry as soon as it begins to stop.
 * @param ctx - the application's root context.
 * @returns a function that lists the plugins still stopping; a plugin that only waits for another one is left out.
 */
export function watchStopping(ctx: Context): () => string[] {
  const fibers = [...ctx.registry.values()].flatMap(runtime => [...runtime.fibers])
  return () => {
    const stopping = fibers.filter(fiber => fiber.state === FiberState.UNLOADING)
    const waiting = new Set<Fiber>(stopping.map(fiber => fiber.parent.fiber))
    return [...new Set(stopping.filter(fiber => !waiting.has(fiber)).map(fiber => fiber.name))].sort()
  }
}

/**
 * The kinds of resources that can keep this process running. Node lists a pipe or terminal behind standard output or
 * standard error as well, although neither keeps a process running.
 * @returns the kinds, sorted, each once.
 */
function openKinds(): string[] {
  const kinds = process.getActiveResourcesInfo()
  for (const stream of [process.stdout, process.stderr]) {
    if (!(stream instanceof Socket) || stream.destroyed) continue
    const at = kinds.indexOf(stream instanceof WriteStream ? 'TTYWrap' : 'PipeWrap')
    if (at >= 0) kinds.splice(at, 1)
  }
  return [...new Set(kinds)].sort()
}

/** Process-exit controller shared by normal completion and Unix signal handlers. */
export interface ProcessShutdown {
  /** Start or join graceful disposal before allowing natural completion with `code`. */
  shutdown(code: number): Promise<void>
  /**
   * Start graceful disposal followed by a natural exit with `code`; force exit at once when shutdown is already running.
   */
  interrupt(code: number): void
}

/**
 * Create one process-exit controller around an application disposer.
 * @param dispose - Whole-application teardown that resolves at quiescence.
 * @param forceExit - Function that exits the process immediately, replaceable by tests.
 * @param complete - Function that records the natural completion code, replaceable by tests.
 * @param timeoutMs - Grace before forced exit, replaceable by tests. After a signal it also bounds the natural exit: a
 *   handle a plugin left open, such as the pipe of a program that outlives it, would otherwise keep the process running.
 *   A process that only timers keep running ends after {@link TIMERS_ONLY_GRACE_MS}.
 * @param warn - Reports why the process is forced to exit, replaceable by tests.
 * @param stopping - Names what disposal still waits for, for the warning before a forced exit.
 * @param open - Names the kinds of handles still open, for the warning after disposal, replaceable by tests.
 * @returns A controller whose normal calls coalesce and whose repeated signal call escalates.
 */
export function createProcessShutdown(
  dispose: () => Promise<void>,
  forceExit: (code: number) => void = exitNow,
  complete: (code: number) => void = (code) => { process.exitCode = code },
  timeoutMs = PROCESS_SHUTDOWN_TIMEOUT_MS,
  warn: (message: string) => void = (message) => { process.stderr.write(`${message}\n`) },
  stopping: () => readonly string[] = () => [],
  open: () => readonly string[] = openKinds,
): ProcessShutdown {
  let pending: Promise<void> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let completed = false
  let forceExited = false
  let interrupted = false

  const clearExitTimeout = (): void => {
    /* v8 ignore else -- shutdown() arms the timer before any asynchronous exit path can run. */
    if (timeout !== undefined) clearTimeout(timeout)
  }

  const forceExitOnce = (code: number): void => {
    if (forceExited) return
    forceExited = true
    clearExitTimeout()
    forceExit(code)
  }

  const endWithTimersOnly = (code: number): void => {
    let since: number | undefined
    const check = setInterval(() => {
      const kinds = open()
      if (kinds.length === 0 || !kinds.every(kind => TIMER_KINDS.has(kind))) {
        since = undefined
        return
      }
      since ??= Date.now()
      if (Date.now() - since < TIMERS_ONLY_GRACE_MS) return
      clearInterval(check)
      if (forceExited) return
      warn('shutdown: only timers kept the process running after the application was disposed; exiting')
      forceExitOnce(code)
    }, OPEN_CHECK_MS)
    // The check itself must not keep a process up that could leave.
    check.unref()
  }

  const completeOnce = (code: number): void => {
    if (completed || forceExited) return
    completed = true
    // After a signal the limit stays, without keeping the process up itself, until the process is gone.
    if (interrupted) {
      timeout?.unref()
      endWithTimersOnly(code)
    } else clearExitTimeout()
    complete(code)
  }

  const start = (code: number): Promise<void> => {
    if (pending !== undefined) return pending
    timeout = setTimeout(() => {
      if (completed) {
        warn(`shutdown: the process was still running ${String(timeoutMs)} ms after it was told to stop, with the application disposed; exiting; still open: ${open().join(', ')}`)
        forceExitOnce(code)
        return
      }
      const names = stopping().join(', ')
      warn(`shutdown: the application did not finish disposing within ${String(timeoutMs)} ms; exiting${names === '' ? '' : `; still stopping: ${names}`}`)
      forceExitOnce(code)
    }, timeoutMs)
    pending = Promise.resolve().then(dispose).then(
      () => {
        completeOnce(code)
      },
      (error: unknown) => {
        warn(`shutdown: disposing the application failed; exiting: ${String(error)}`)
        forceExitOnce(code)
      },
    )
    return pending
  }

  return {
    shutdown(code) {
      return start(code)
    },
    interrupt(code) {
      if (pending !== undefined) {
        forceExitOnce(code)
        return
      }
      interrupted = true
      void start(code)
    },
  }
}
