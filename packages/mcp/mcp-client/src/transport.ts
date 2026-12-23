/**
 * Transport factory: creates the appropriate MCP transport based on the
 * plugin's resolved config. Stdio starts a child process (with credential
 * scrubbing), through the subprocess capability when the config asks for a
 * managed process; Streamable HTTP connects to a URL.
 *
 * @module
 */

import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { Readable } from 'node:stream'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { scrubbedParentEnv } from '@aeven/subprocess'
import type { SubprocessRuntime } from '@aeven/subprocess'
import type { Config } from './index.ts'
import { ManagedStdioTransport } from './managed-transport.ts'

/**
 * The subprocess seam's scrubbed parent env (credential-shaped and stale
 * `AVN_*` names dropped), plus the spec's explicit env. The MCP SDK owns this
 * spawn, so it shares the scrub definition rather than the spawn path.
 */
function buildChildEnv(extra: Record<string, string>): Record<string, string> {
  return { ...scrubbedParentEnv(), ...extra }
}

/**
 * Create an MCP transport from the resolved plugin config.
 *
 * @param config - Resolved plugin config discriminated on `transport`.
 * @param onDiagnostic - Optional receiver for complete non-empty stdio diagnostic lines.
 * @param subprocess - The capability that starts a `managedProcess` server; unused by every other config.
 * @returns A connected-ready MCP Transport (stdio or Streamable HTTP).
 * @throws Error when the config asks for a managed process and no capability is given.
 */
export function createTransport(
  config: Config,
  onDiagnostic?: (line: string) => void,
  subprocess?: Pick<SubprocessRuntime, 'spawn'>,
): Transport {
  switch (config.transport) {
    case 'stdio': {
      if (config.managedProcess === true) {
        if (subprocess === undefined) throw new Error(`mcp-client(${config.serverName}): managedProcess needs a subprocess provider`)
        return new ManagedStdioTransport(subprocess, {
          argv: [config.command, ...config.args],
          cwd: config.cwd === '' ? process.cwd() : config.cwd,
          env: config.env,
        }, (stderr) => { forwardDiagnostics(stderr, onDiagnostic ?? (() => {})) })
      }
      // Piped, not inherited: a server that greets on stderr — or the `npx`
      // that warns before it execs one — otherwise writes those lines straight
      // over the Host's own startup output, which the Host did not author and
      // cannot format. `onDiagnostic` keeps them, under the server's label.
      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: buildChildEnv(config.env),
        cwd: config.cwd,
        stderr: 'pipe',
      })
      // The SDK declares the base `Stream`; under `stderr: 'pipe'` it constructs a
      // PassThrough, so the readable face the cast records is the object's own.
      if (onDiagnostic !== undefined) forwardDiagnostics(transport.stderr as Readable, onDiagnostic)
      return transport
    }
    case 'streamable-http':
      return new StreamableHTTPClientTransport(
        new URL(config.url),
        { requestInit: { headers: config.headers } },
      )
  }
}

/**
 * Send SIGTERM to a stdio server whose connection has not finished starting. Such a server has no session to end,
 * and a launcher such as `npx` that is still resolving the package does not read stdin, so the SDK's close would
 * wait its full end-of-input grace before signalling it. Other transports, and a server that already exited, are
 * left alone.
 * @param transport - the generation's transport, when it has one.
 */
export function terminateStartingServer(transport: Transport | undefined): void {
  if (transport instanceof ManagedStdioTransport) {
    transport.terminate()
    return
  }
  if (!(transport instanceof StdioClientTransport)) return
  const pid = transport.pid
  if (pid === null) return
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // ESRCH: the server exited between the pid read and the signal; the SDK's close observes that exit.
  }
}

/**
 * Forward a stdio server's stderr to `onDiagnostic`, one complete line at a
 * time, including a last line the server wrote without a trailing newline.
 * @param stderr - the server's stderr stream.
 * @param onDiagnostic - receives each non-empty line.
 */
function forwardDiagnostics(stderr: Readable, onDiagnostic: (line: string) => void): void {
  let pending = ''
  const emit = (line: string): void => {
    if (line.trim() !== '') onDiagnostic(line)
  }
  stderr.setEncoding('utf8')
  stderr.on('data', (chunk: string) => {
    const text = pending + chunk
    const lastBreak = text.lastIndexOf('\n')
    if (lastBreak === -1) {
      pending = text
      return
    }
    pending = text.slice(lastBreak + 1)
    for (const line of text.slice(0, lastBreak).split('\n')) emit(line)
  })
  stderr.on('end', () => {
    const last = pending
    pending = ''
    emit(last)
  })
}
