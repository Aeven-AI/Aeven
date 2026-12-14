/**
 * Unbounded single-consumer FIFO queue carrying ACP events between the
 * subprocess reader and the request consuming them.
 *
 * @module @aeven/llm-antigravity/queue
 */

/* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep the same single-consumer queue. */
interface Waiter<T> {
  readonly resolve: (result: IteratorResult<T>) => void
  readonly reject: (error: Error) => void
  readonly detach: () => void
}

/**
 * FIFO queue with one consumer at a time. Items pushed after {@link end} or
 * {@link fail} are dropped; buffered items still drain before the end or
 * failure is reported.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = []
  private waiter: Waiter<T> | undefined
  private ended = false
  private failure: { readonly error: Error } | undefined

  /**
   * Deliver one item to the waiting consumer, or buffer it.
   * @param item - the value to deliver in order.
   */
  push(item: T): void {
    if (this.ended || this.failure !== undefined) return
    const waiter = this.takeWaiter()
    if (waiter === undefined) this.items.push(item)
    else waiter.resolve({ value: item, done: false })
  }

  /** Finish the queue: the consumer reads the buffered items, then `done`. */
  end(): void {
    if (this.ended || this.failure !== undefined) return
    this.ended = true
    this.takeWaiter()?.resolve({ value: undefined, done: true })
  }

  /**
   * Fail the queue: the consumer reads the buffered items, then `error` rejects.
   * @param error - the failure every later read rejects with.
   */
  fail(error: Error): void {
    if (this.ended || this.failure !== undefined) return
    this.failure = { error }
    this.takeWaiter()?.reject(error)
  }

  /**
   * Peek at the next buffered item without removing it.
   * @returns the head of the buffer, or `undefined` when nothing is buffered.
   */
  peek(): T | undefined {
    return this.items[0]
  }

  /**
   * Read the next item.
   * @param signal - aborting rejects a pending read with the signal's reason and leaves later items queued.
   * @returns the next item, or `done` once the queue ended and drained.
   */
  next(signal?: AbortSignal): Promise<IteratorResult<T>> {
    if (this.items.length > 0) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- guarded by the length check
      return Promise.resolve({ value: this.items.shift()!, done: false })
    }
    if (this.failure !== undefined) return Promise.reject(this.failure.error)
    if (this.ended) return Promise.resolve({ value: undefined, done: true })
    if (this.waiter !== undefined) throw new Error('AsyncQueue: a second consumer read while one is pending')
    signal?.throwIfAborted()
    return new Promise<IteratorResult<T>>((resolve, reject) => {
      const onAbort = (): void => {
        this.waiter = undefined
        reject(signal?.reason instanceof Error ? signal.reason : new Error('AsyncQueue: read aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiter = {
        resolve,
        reject,
        detach: () => signal?.removeEventListener('abort', onAbort),
      }
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => this.next(),
      return: () => {
        this.end()
        return Promise.resolve({ value: undefined, done: true })
      },
    }
  }

  private takeWaiter(): Waiter<T> | undefined {
    const waiter = this.waiter
    this.waiter = undefined
    waiter?.detach()
    return waiter
  }
}
/* jscpd:ignore-end */
