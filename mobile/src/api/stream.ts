/**
 * Multiplexed WebSocket stream client for Æven's `/api/remote.mux` gateway.
 *
 * Maintains one persistent WebSocket with automatic exponential-backoff reconnection and multiplexes logical streams
 * (`workspace/follow`, `session/control`, `session/follow`) over it.
 */

import * as Crypto from 'expo-crypto'
import { APP_ORIGIN } from '../config'
import { trace } from '../trace'
import type { AuthManager } from './auth'

const STREAM_PATH = '/api/remote.mux'
const SUBPROTOCOL = 'avn.remote'
const BEARER_PREFIX = 'avn.bearer.'

interface ActiveStream {
  readonly id: string
  readonly endpoint: string
  readonly args: Record<string, unknown>
  readonly onItem: (value: unknown) => void
  readonly onError?: (error: Error) => void
  readonly onEnd?: () => void
  openedOnSocket: WebSocket | null
}

type ServerMessage =
  | { readonly type: 'item'; readonly streamId: string; readonly value?: unknown }
  | { readonly type: 'error'; readonly streamId: string; readonly error: { readonly code: string; readonly message: string } }
  | { readonly type: 'end'; readonly streamId: string }

function streamSocketUrl(): string {
  const url = new URL(STREAM_PATH, APP_ORIGIN)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}

/** Connection status of the multiplexed stream socket. */
export type SocketStatus = 'disconnected' | 'connecting' | 'connected'

/** Multiplexed WebSocket manager for all live Host streams. */
export class StreamMux {
  private readonly auth: AuthManager
  private readonly streams = new Map<string, ActiveStream>()
  private readonly statusListeners = new Set<() => void>()
  private socket: WebSocket | null = null
  private status: SocketStatus = 'disconnected'
  private retryMs = 1000
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private running = false

  constructor(auth: AuthManager) {
    this.auth = auth
  }

  getStatus(): SocketStatus {
    return this.status
  }

  subscribeStatus(listener: () => void): () => void {
    this.statusListeners.add(listener)
    return () => { this.statusListeners.delete(listener) }
  }

  private setStatus(next: SocketStatus): void {
    if (this.status === next) return
    this.status = next
    for (const listener of this.statusListeners) listener()
  }

  /** Start maintaining the WebSocket connection. */
  start(): void {
    if (this.running) return
    this.running = true
    void this.connect()
  }

  /** Stop the WebSocket and cancel all retries. */
  stop(): void {
    this.running = false
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const current = this.socket
    this.socket = null
    if (current !== null) {
      try { current.close(1000, 'client stopped') } catch { /* socket already closing */ }
    }
    this.setStatus('disconnected')
  }

  /**
   * Open a logical stream and automatically re-open it across reconnects until the returned disposer is called.
   * @param endpoint - e.g. `workspace/follow`, `session/follow`.
   * @param args - wire arguments map.
   * @param handlers - item, error, and end callbacks.
   * @returns disposer that cancels the logical stream.
   */
  open(
    endpoint: string,
    args: Record<string, unknown>,
    handlers: {
      readonly onItem: (value: unknown) => void
      readonly onError?: (error: Error) => void
      readonly onEnd?: () => void
    },
  ): () => void {
    const id = Crypto.randomUUID()
    const entry: ActiveStream = {
      id,
      endpoint,
      args,
      onItem: handlers.onItem,
      onError: handlers.onError,
      onEnd: handlers.onEnd,
      openedOnSocket: null,
    }
    this.streams.set(id, entry)
    if (this.socket !== null && this.socket.readyState === WebSocket.OPEN) {
      this.sendOpen(this.socket, entry)
    } else if (this.running && this.socket === null && this.retryTimer === null) {
      void this.connect()
    }
    return () => {
      this.streams.delete(id)
      const current = this.socket
      if (current !== null && current.readyState === WebSocket.OPEN && entry.openedOnSocket === current) {
        try {
          current.send(JSON.stringify({ type: 'cancel', streamId: id }))
        } catch {
          // Socket already closed.
        }
      }
    }
  }

  private sendOpen(socket: WebSocket, entry: ActiveStream): void {
    entry.openedOnSocket = socket
    socket.send(JSON.stringify({
      type: 'open',
      streamId: entry.id,
      endpoint: entry.endpoint,
      payload: { args: entry.args },
    }))
  }

  private async connect(): Promise<void> {
    if (!this.running || this.socket !== null) return
    this.setStatus('connecting')
    const bearer = await this.auth.getBearer()
    if (!this.running) return
    const protocols = bearer === null ? [SUBPROTOCOL] : [SUBPROTOCOL, `${BEARER_PREFIX}${bearer}`]
    const socket = new WebSocket(streamSocketUrl(), protocols)
    this.socket = socket

    socket.onopen = () => {
      if (this.socket !== socket) return
      this.retryMs = 1000
      this.setStatus('connected')
      trace('stream socket connected')
      for (const entry of this.streams.values()) this.sendOpen(socket, entry)
    }

    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== 'string') return
      let msg: ServerMessage
      try {
        msg = JSON.parse(event.data) as ServerMessage
      } catch {
        return
      }
      const entry = this.streams.get(msg.streamId)
      if (entry === undefined) return
      if (msg.type === 'item') {
        try {
          entry.onItem(msg.value)
        } catch (err) {
          trace('stream item handler failed', entry.endpoint, String(err))
        }
      }
      else if (msg.type === 'error') {
        entry.openedOnSocket = null
        entry.onError?.(new Error(`${msg.error.code}: ${msg.error.message}`))
      } else if (msg.type === 'end') {
        entry.openedOnSocket = null
        entry.onEnd?.()
      }
    }

    socket.onerror = () => {
      // onclose follows and schedules reconnection.
    }

    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      for (const entry of this.streams.values()) entry.openedOnSocket = null
      this.setStatus('disconnected')
      if (!this.running) return
      const delay = this.retryMs
      this.retryMs = Math.min(this.retryMs * 2, 15_000)
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        void this.connect()
      }, delay)
    }
  }
}
