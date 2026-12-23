/**
 * MCP stdio transport over a process the subprocess capability starts. The MCP
 * SDK's own stdio transport forks the Host for every server; in a large Host
 * that copy holds the event loop for tens of milliseconds, once per server.
 * Starting through `ctx.subprocess` leaves how a process is started to the
 * mounted provider, which may start it without forking the Host, and ends the
 * server's whole process tree instead of its direct child.
 *
 * @module
 */

import type { Readable, Writable } from 'node:stream'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { SubprocessHandle, SubprocessRuntime } from '@aeven/subprocess'

/** How long a server may take to end after its input closes, and again after SIGTERM: what the SDK's stdio transport allows. */
const CLOSE_GRACE_MS = 2_000

/** The server program one transport runs. */
export interface ManagedServerSpec {
  /** Executable, then its arguments. */
  argv: readonly string[]
  /** Working directory of the server. */
  cwd: string
  /** Entries merged over the provider's scrubbed parent environment. */
  env: Record<string, string>
}

/** MCP transport that exchanges newline-delimited JSON-RPC with one managed process. */
export class ManagedStdioTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  private readonly readBuffer = new ReadBuffer()
  private handle: SubprocessHandle | undefined
  private closed = false

  /**
   * @param subprocess - the capability that starts and owns the process.
   * @param spec - the server program.
   * @param onStderr - receives the server's stderr stream once it runs.
   */
  constructor(
    private readonly subprocess: Pick<SubprocessRuntime, 'spawn'>,
    private readonly spec: ManagedServerSpec,
    private readonly onStderr: (stderr: Readable) => void,
  ) {}

  /**
   * Start the server.
   * @returns when the process runs; rejects with the spawn failure when it could not start.
   */
  async start(): Promise<void> {
    if (this.handle !== undefined) throw new Error('ManagedStdioTransport already started')
    let handle: SubprocessHandle
    try {
      handle = this.subprocess.spawn({
        argv: this.spec.argv, cwd: this.spec.cwd, env: this.spec.env,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: CLOSE_GRACE_MS,
      })
    } catch (error) {
      this.ended()
      throw error
    }
    this.handle = handle
    // A pid of -1 is a process that never started; its `done` rejects with the reason.
    if (handle.pid === -1) {
      try {
        await handle.done
      } finally {
        this.ended()
      }
    }
    const { stdout, stderr } = handle
    const stdin = this.input()
    if (stdout === undefined || stderr === undefined) throw new Error('mcp-client: subprocess implementation dropped a piped stream')
    void handle.done.catch((error: unknown) => { this.onerror?.(asError(error)) }).then(() => { this.ended() })
    stdin.on('error', (error) => { this.onerror?.(error) })
    stdout.on('error', (error) => { this.onerror?.(error) })
    stdout.on('data', (chunk: Buffer) => { this.receive(chunk) })
    this.onStderr(stderr)
  }

  /**
   * Send one message to the server.
   * @param message - the JSON-RPC message.
   * @returns when the message is handed to the process, after `drain` when its input is full.
   */
  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.input()
    if (stdin.write(serializeMessage(message))) return
    await new Promise<void>((resolve) => { stdin.once('drain', resolve) })
  }

  /**
   * End the server: close its input, and signal its process tree when that does not end it in time.
   * @returns when the process ended, or after the last signal's grace.
   */
  async close(): Promise<void> {
    const handle = this.handle
    if (handle === undefined || this.closed) return
    handle.stdin?.end()
    if (!await handle.waitForExit(AbortSignal.timeout(CLOSE_GRACE_MS))) {
      handle.terminate()
      await handle.waitForExit(AbortSignal.timeout(CLOSE_GRACE_MS * 2))
    }
    this.readBuffer.clear()
  }

  /** Signal a server whose connection has not finished starting, without waiting for it to read its closed input. */
  terminate(): void {
    this.handle?.terminate()
  }

  private input(): Writable {
    const stdin = this.handle?.stdin
    if (stdin === undefined || stdin.writableEnded || this.closed) throw new Error('Not connected')
    return stdin
  }

  private ended(): void {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }

  private receive(chunk: Buffer): void {
    try {
      this.readBuffer.append(chunk)
    } catch (error) {
      // The unread text passed the SDK's size limit: nothing after it can be framed, so the connection ends.
      this.onerror?.(asError(error))
      void this.close()
      return
    }
    for (;;) {
      try {
        const message = this.readBuffer.readMessage()
        if (message === null) return
        this.onmessage?.(message)
      } catch (error) {
        // One line that is not a JSON-RPC message, or a receiver that failed on it, does not end the connection.
        this.onerror?.(asError(error))
      }
    }
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
