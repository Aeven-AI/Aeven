/**
 * Long computations that let other work of the process run in between.
 * @module @aeven/concurrency/pausable
 */
import { performance } from 'node:perf_hooks'
import { scheduler } from 'node:timers/promises'

/**
 * A computation written as a generator: each `yield` is a point where it may pause, and its return value is the
 * result. It yields often enough that the work between two points takes well under a millisecond.
 */
export type Pausable<T> = Generator<undefined, T, undefined>

/**
 * How long a computation runs before it lets other work in. A scheduling constant, not deployment configuration: long
 * enough that the turns cost little, short enough that no request waits noticeably for one computation.
 */
const SLICE_MS = 8

/** Measures how long a computation has run and pauses it once a slice is used up. */
export class Slices {
  private deadline = performance.now() + SLICE_MS

  /** Whether the current slice is used up. */
  get due(): boolean {
    return performance.now() >= this.deadline
  }

  /** Let other work of the process run, then begin the next slice. */
  async pause(): Promise<void> {
    await scheduler.yield()
    this.deadline = performance.now() + SLICE_MS
  }
}

/**
 * Run a computation to its end without a pause.
 * @param work - the computation.
 * @returns its result.
 */
export function runAtOnce<T>(work: Pausable<T>): T {
  for (;;) {
    const step = work.next()
    if (step.done === true) return step.value
  }
}

/**
 * Run a computation in slices of a few milliseconds, with other work of the process in between. What the computation
 * reads may change during a pause.
 * @param work - the computation.
 * @returns its result.
 */
export async function runInSlices<T>(work: Pausable<T>): Promise<T> {
  const slices = new Slices()
  for (;;) {
    const step = work.next()
    if (step.done === true) return step.value
    if (slices.due) await slices.pause()
  }
}
