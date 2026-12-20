/**
 * Client side of the relay protocol, JSON text messages over one WebSocket per account, authenticated with the
 * account's Aeven access token. Requests carry `rid` and receive `ok` or `error` with the same `rid`; the relay
 * also pushes `frame` messages, and `projects` when the account's devices should read its shared projects now. Frames
 * and the account key travel as base64url.
 *
 * Requests:
 * - `key.get` → `{ key }`; the account key, created by the relay on first use
 * - `publish { frame, covers? }` → `{ seq }`; `covers` marks a snapshot that replaces the id's frames up to it
 * - `sync { since, limit? }` → pushes stored document frames after `since`, at most `limit` of them, then answers
 *   `{ seq, more? }`; `more` asks for the next page, and its absence subscribes the socket to new frames
 * - `stream.get { id, after? }` → `{ frames, more }`
 * - `lease.acquire { name, device, ttlMs }` / `lease.release { name, device }`
 */
import WebSocket from 'ws'

/** The deployed relay admits 4 MiB encrypted frames, base64url-encoded inside a JSON request. */
export const RELAY_MAX_FRAME_BYTES = 4 * 1024 * 1024
/** Maximum JSON message admitted by the relay's WebSocket transport. */
export const RELAY_MAX_MESSAGE_BYTES = Math.ceil((RELAY_MAX_FRAME_BYTES * 4) / 3) + 1024

/** One frame in a publish request. */
export interface PublishFrame {
  frame: string
  covers?: number
}

/**
 * Measure a complete publish request, reserving the longest supported request id.
 * @param frames - encoded frames and snapshot pruning positions.
 * @returns maximum UTF-8 request bytes.
 */
export function publishRequestBytes(frames: readonly PublishFrame[]): number {
  return Buffer.byteLength(JSON.stringify({ frames, rid: Number.MAX_SAFE_INTEGER, t: 'publish' }), 'utf8')
}

/**
 * Compute a frame limit that includes base64url, JSON, and snapshot metadata in the publish budget.
 * @param bytes - complete request limit.
 * @returns maximum encrypted frame bytes.
 */
export function publishFrameLimit(bytes: number): number {
  const overhead = publishRequestBytes([{ frame: '', covers: Number.MAX_SAFE_INTEGER }])
  return Math.min(RELAY_MAX_FRAME_BYTES, Math.floor((bytes - overhead) / 4) * 3)
}

/** Listener for socket errors whose `close` that follows is handled. */
function ignore(): void {}

/** The HTTP status the relay refuses a connection's credential with. */
const UNAUTHORIZED = 401

/**
 * A relay `error` answer, or a connection the relay did not open: `refused` when it did not accept the credential,
 * `unavailable` when it, or a proxy in front of it, answered anything else, which says nothing about the credential.
 */
export class RelayError extends Error {
  override name = 'RelayError'

  /**
   * @param code - the relay's error code.
   * @param message - the relay's description.
   */
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

/** The header naming the relay scope a connection syncs instead of its account's. */
const SCOPE_HEADER = 'x-aeven-sync-scope'

/** Callbacks for relay pushes. */
/**
 * What a device presents to open its account's relay connection: the signed-in user's Aeven access token, or a
 * sync grant the relay issued earlier over a connection opened with such a token.
 */
export interface RelayCredential {
  readonly scheme: 'Bearer' | 'Grant'
  readonly token: string
  /**
   * The relay scope the connection syncs instead of its account's, sent as `x-aeven-sync-scope`: a shared project's
   * `project-<project id>`, which the relay admits only for a member account.
   */
  readonly scope?: string
}

/** What one relay connection reports back to the account that opened it. */
export interface RelayHandlers {
  /**
   * A stored frame, in sequence order.
   * @param seq - the relay sequence number.
   * @param frame - the sealed frame.
   */
  frame(seq: number, frame: Uint8Array): void
  /** The account's shared projects changed and its devices should read them now; absent on a project's own connection. */
  projects?(): void
  /**
   * What the relay's clock read when it accepted the connection; not called for a relay that states no time.
   * @param serverTime - milliseconds since the Unix epoch, in whole seconds.
   */
  time?(serverTime: number): void
  /** The connection closed, for any reason. */
  closed(): void
}

interface Pending {
  resolve(value: Record<string, unknown>): void
  reject(error: Error): void
  /** What {@link RelayConnection.takeTraffic} counts the answer under: the request type, and the stream for `stream.get`. */
  label: string
}

/** Messages and bytes the relay sent over one connection under one label. */
export interface RelayTraffic {
  messages: number
  bytes: number
}

/** One open relay connection. */
export class RelayConnection {
  private nextRid = 1
  private readonly pending = new Map<number, Pending>()
  /** What the relay sent since the last {@link takeTraffic}, by request label; pushed frames count as `frame`. */
  private traffic = new Map<string, RelayTraffic>()
  /** When anything last arrived from the relay: a message, a pong, or the relay's own ping. */
  private lastInbound = Date.now()
  /** Set by {@link close}; frames that still arrive are dropped. */
  private closing = false
  /** Settles once the connection has closed, for any reason. */
  readonly closed: Promise<void>

  private constructor(
    private readonly socket: WebSocket,
    private readonly handlers: RelayHandlers,
    private readonly requestMs: number,
    heartbeatMs: number,
    silenceMs: number,
  ) {
    // The socket keeps ws's default `nodebuffer` binary type, so every message arrives as one Buffer.
    socket.on('message', (data: Buffer) => {
      this.lastInbound = Date.now()
      this.receive(data.toString('utf8'), data.length)
    })
    socket.on('pong', () => { this.lastInbound = Date.now() })
    socket.on('ping', () => { this.lastInbound = Date.now() })
    // A NAT or captive gateway that forgets an idle connection drops its packets without a reset, so the socket
    // stays open with nothing behind it. The pings keep such a mapping fresh. Only silence decides: a ping queues
    // behind a large outgoing publish on a slow uplink, but the relay's own pings still arrive meanwhile.
    const heartbeat = heartbeatMs === 0 ? undefined : setInterval(() => {
      if (Date.now() - this.lastInbound >= silenceMs) {
        socket.terminate()
        return
      }
      socket.ping()
    }, heartbeatMs)
    heartbeat?.unref()
    this.closed = new Promise((resolve) => {
      socket.on('close', () => {
        clearInterval(heartbeat)
        for (const request of this.pending.values()) request.reject(new RelayError('closed', 'relay connection closed'))
        this.pending.clear()
        handlers.closed()
        resolve()
      })
    })
  }

  /**
   * Connect to the relay.
   * @param url - the relay's WebSocket URL.
   * @param credential - the access token or sync grant the connection authenticates with.
   * @param handlers - push callbacks.
   * @param timeoutMs - longest the opening handshake may take.
   * @param requestMs - longest a request may wait for its answer before the connection is closed.
   * @param heartbeatMs - ping interval, which is also how often silence is checked. `0` sends no pings and never
   * closes a silent connection.
   * @param silenceMs - longest the relay may send nothing at all, its own pings included, before the connection is
   * closed.
   * @returns the open connection.
   */
  static open(
    url: string,
    credential: RelayCredential,
    handlers: RelayHandlers,
    timeoutMs: number,
    requestMs: number,
    heartbeatMs: number,
    silenceMs: number,
  ): Promise<RelayConnection> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { authorization: `${credential.scheme} ${credential.token}` }
      if (credential.scope !== undefined) headers[SCOPE_HEADER] = credential.scope
      const socket = new WebSocket(url, { headers, handshakeTimeout: timeoutMs })
      const fail = (error: Error): void => {
        socket.removeAllListeners()
        // Terminating a connecting socket emits one more `error`; without a listener it would be unhandled.
        socket.on('error', ignore)
        socket.terminate()
        reject(error)
      }
      socket.once('error', fail)
      socket.once('unexpected-response', (_request, response) => {
        fail(response.statusCode === UNAUTHORIZED
          ? new RelayError('refused', 'relay refused the credential')
          : new RelayError('unavailable', `relay did not open the connection (HTTP ${String(response.statusCode)})`))
      })
      socket.once('upgrade', (response) => {
        const serverTime = Date.parse(response.headers.date ?? '')
        if (!Number.isNaN(serverTime)) handlers.time?.(serverTime)
      })
      socket.once('open', () => {
        socket.removeAllListeners()
        // A protocol error ends the connection; `close` follows and fails pending requests.
        socket.on('error', ignore)
        resolve(new RelayConnection(socket, handlers, requestMs, heartbeatMs, silenceMs))
      })
    })
  }

  private count(label: string, bytes: number): void {
    const counted = this.traffic.get(label) ?? { messages: 0, bytes: 0 }
    counted.messages += 1
    counted.bytes += bytes
    this.traffic.set(label, counted)
  }

  /**
   * Read and reset what the relay sent over this connection since the last call.
   * @returns messages and bytes by label: the request type an answer belongs to (`stream.get <stream id>` for stream
   * reads), or `frame` for frames the relay pushed.
   */
  takeTraffic(): ReadonlyMap<string, RelayTraffic> {
    const taken = this.traffic
    this.traffic = new Map()
    return taken
  }

  private receive(text: string, bytes: number): void {
    let message: Record<string, unknown>
    try {
      message = JSON.parse(text) as Record<string, unknown>
    } catch {
      // A relay message that is not JSON breaks the protocol; dropping the connection lets the owner reconnect.
      this.socket.terminate()
      return
    }
    switch (message.t) {
      case 'ok':
      case 'error': {
        const request = this.pending.get(message.rid as number)
        if (request === undefined) return
        this.pending.delete(message.rid as number)
        this.count(request.label, bytes)
        if (message.t === 'ok') request.resolve(message)
        else request.reject(new RelayError(String(message.code), String(message.message)))
        return
      }
      case 'frame':
        this.count('frame', bytes)
        // The owner may have dropped earlier frames when it closed: a later one would move its cursor past them.
        if (this.closing) return
        this.handlers.frame(message.seq as number, new Uint8Array(Buffer.from(message.frame as string, 'base64url')))
        return
      case 'projects':
        this.handlers.projects?.()
        return
      default:
        // Messages this build does not know are ignored so the relay can add push types.
        return
    }
  }

  /**
   * Send one request and wait for its answer.
   * @param type - the request type.
   * @param fields - the request's fields.
   * @returns the `ok` answer's fields.
   * @throws {RelayError} on an `error` answer or a closed connection. An answer that does not arrive in time closes
   * the connection, which fails this and every other waiting request, so the connection loop starts over.
   */
  request(type: string, fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new RelayError('closed', 'relay connection closed'))
    const rid = this.nextRid++
    const message = JSON.stringify({ ...fields, rid, t: type })
    if (Buffer.byteLength(message, 'utf8') > RELAY_MAX_MESSAGE_BYTES) {
      return Promise.reject(new RelayError('too-large', 'sync request exceeds the relay message limit'))
    }
    const timer = setTimeout(() => {
      if (this.pending.has(rid)) this.socket.terminate()
    }, this.requestMs)
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const label = type === 'stream.get' && typeof fields.id === 'string' ? `${type} ${fields.id}` : type
      this.pending.set(rid, { resolve, reject, label })
      this.socket.send(message)
    }).finally(() => { clearTimeout(timer) })
  }

  /** Close the connection; no frame is delivered after the call. */
  close(): void {
    this.closing = true
    this.socket.close()
  }
}
