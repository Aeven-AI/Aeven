/** Upstream-Node child lifecycle and streaming custom-protocol carrier. */

import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import {
  DESKTOP_HOST_PROTOCOL_VERSION,
  DESKTOP_PIPE_CHUNK_BYTES,
  DESKTOP_REQUEST_PIPE_FD,
  DESKTOP_RESPONSE_PIPE_FD,
  DesktopHostResponseDecoder,
  encodeDesktopRequestCancel,
  encodeDesktopRequestData,
  encodeDesktopRequestEnd,
  encodeDesktopRequestStart,
  type DesktopAevenSignIn,
  type DesktopHostActivity,
  type DesktopHostCommand,
  type DesktopHostEvent,
  type DesktopHostResponseFrame,
} from './host-protocol.ts'
import { hostProxyRoutesFor, type ChromiumProxyResolver } from './system-proxy.ts'

/** How long the child's error output may stay open after its exit: a process it started can inherit the pipe. */
const STDERR_DRAIN_MS = 1_000

/** How long a closed response pipe waits for the child's exit, which carries the cause. */
const EXIT_REPORT_MS = 3_000

interface PendingResponse {
  readonly resolve: (response: Response) => void
  readonly reject: (error: Error) => void
  responseStarted: boolean
  uploadOpen: boolean
  controller?: ReadableStreamDefaultController<Uint8Array>
  requestReader?: ReadableStreamDefaultReader<Uint8Array>
  removeAbort?: () => void
}

function isAevenSignIn(value: unknown): value is DesktopAevenSignIn {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.apiUrl === 'string' && URL.canParse(candidate.apiUrl)
    && Array.isArray(candidate.oauthUrls) && candidate.oauthUrls.every(url => typeof url === 'string')
}

function isDesktopHostEvent(message: unknown): message is DesktopHostEvent {
  if (typeof message !== 'object' || message === null || !('type' in message)) return false
  const candidate = message as Record<string, unknown>
  switch (candidate.type) {
    case 'ready':
      return candidate.protocolVersion === DESKTOP_HOST_PROTOCOL_VERSION && typeof candidate.avnVersion === 'string'
        && typeof candidate.url === 'string' && URL.canParse(candidate.url) && typeof candidate.ownsHost === 'boolean'
        && (candidate.aevenSignIn === undefined || isAevenSignIn(candidate.aevenSignIn))
    case 'activity':
      return Number.isSafeInteger(candidate.runningAgents) && Number.isSafeInteger(candidate.clientLeases)
    case 'fatal':
      return typeof candidate.message === 'string'
    case 'resolveProxy':
      return Number.isSafeInteger(candidate.id) && (candidate.id as number) >= 1 && typeof candidate.url === 'string'
        && URL.canParse(candidate.url) && ['http:', 'https:'].includes(new URL(candidate.url).protocol)
    default:
      return false
  }
}

/** Most stderr characters kept for the error an exit reports; a Host can run for days and write throughout. */
export const MAX_HOST_STDERR_CHARACTERS = 64 * 1024

/**
 * Append a stderr chunk, keeping only the newest {@link MAX_HOST_STDERR_CHARACTERS}.
 * @param kept - stderr kept so far.
 * @param chunk - the next text the Host wrote.
 * @returns the text to keep.
 */
export function hostStderrTail(kept: string, chunk: string): string {
  return (kept + chunk).slice(-MAX_HOST_STDERR_CHARACTERS)
}

function errorOf(reason: unknown, fallback: string): Error {
  return reason instanceof Error ? reason : new Error(fallback)
}

async function settlesWithin<T>(settlement: Promise<T>, milliseconds: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => { resolve(undefined) }, milliseconds)
    timer.unref()
  })
  try {
    return await Promise.race([settlement, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function exitsWithin(exit: Promise<void>, milliseconds: number): Promise<boolean> {
  return await settlesWithin(exit.then(() => true), milliseconds) ?? false
}

/** Ready facts reported by one installed avn child. */
export interface DesktopHostReady {
  readonly protocolVersion: typeof DESKTOP_HOST_PROTOCOL_VERSION
  readonly avnVersion: string
  readonly url: string
  readonly ownsHost: boolean
  readonly aevenSignIn?: DesktopAevenSignIn
  /** Plugins the Host started without because they failed to start. */
  readonly skippedPlugins?: readonly { readonly id: string; readonly name: string; readonly reason: string }[]
}

/** One avn backend running under the bundled upstream Node.js executable. */
export class DesktopHostProcess {
  private owner = false
  /** Whether this child owns the shared Host rather than reporting an incumbent. */
  get ownsHost(): boolean { return this.owner }

  private child: ChildProcess | undefined
  private requestPipe: Writable | undefined
  private responsePipe: Readable | undefined
  private readonly responseDecoder = new DesktopHostResponseDecoder()
  private requestWriteTail: Promise<void> = Promise.resolve()
  private nextStreamId = 1
  private readonly pending = new Map<number, PendingResponse>()
  private readonly blockedResponses = new Set<number>()
  private readyResolve!: (ready: DesktopHostReady) => void
  private readyReject!: (error: Error) => void
  private readonly readyPromise = new Promise<DesktopHostReady>((resolve, reject) => {
    this.readyResolve = resolve
    this.readyReject = reject
  })
  private exitPromise: Promise<void> | undefined
  private stderr = ''
  private readonly activityAnswers: ((activity: DesktopHostActivity) => void)[] = []

  /**
   * @param node - absolute bundled upstream Node.js executable.
   * @param projectDir - active or staged desktop npm project.
   * @param workDir - the Host's working directory: the active profile, or a directory outside every profile for a
   * staged health check, so nothing that Host leaves running can hold the staged profile against its rename on Windows.
   * @param inspectPort - optional loopback inspector port for workspace development.
   * @param compileCacheDir - directory Node.js persists V8 code cache in for this child. Launching the backend
   * parses and compiles its whole module graph; the cache reuses that bytecode on later launches.
   * @param resolveProxy - Chromium's system proxy resolver, which answers the child's `resolveProxy` questions so
   * its requests leave through the proxy the renderer's own requests use. Without one, every answer is direct.
   */
  constructor(
    private readonly node: string,
    private readonly projectDir: string,
    private readonly workDir: string,
    private readonly inspectPort?: number,
    private readonly compileCacheDir?: string,
    private readonly resolveProxy?: ChromiumProxyResolver,
  ) {}

  /** Start the child once and resolve only after its complete composition is active. */
  async start(): Promise<DesktopHostReady> {
    if (this.child !== undefined) return this.readyPromise
    const entry = join(this.projectDir, 'node_modules', '@aeven', 'desktop-host', 'lib', 'index.js')
    mkdirSync(this.workDir, { recursive: true, mode: 0o700 })
    const child = spawn(this.node, [
      // The Cordis Loader imports plugins through Node's internal ESM loader. The flag reaches it directly; the
      // fallback, node-addon-require-builtin, ships a darwin-arm64 build that macOS 14 refuses to load.
      '--expose-internals',
      ...(this.inspectPort === undefined ? [] : [`--inspect=127.0.0.1:${String(this.inspectPort)}`]),
      entry,
      this.projectDir,
      ...(this.inspectPort === undefined ? [] : ['--allow-linked-profile']),
    ], {
      cwd: this.workDir,
      detached: true,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => (
          name !== 'NODE_OPTIONS' && !/^AVN_DESKTOP_/u.test(name) && !/^(?:npm|pnpm|corepack)_/iu.test(name)
        ))),
        ...this.compileCacheDir === undefined ? {} : { NODE_COMPILE_CACHE: this.compileCacheDir },
        // TLS also trusts the operating system's certificate store, as the renderer does. A network that inspects HTTPS
        // re-signs every certificate with a root its administrators installed there, which Node's bundled list lacks.
        // The child's own Node.js children inherit the setting.
        NODE_USE_SYSTEM_CA: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'ipc'],
    })
    const requestPipe = child.stdio[DESKTOP_REQUEST_PIPE_FD]
    const responsePipe = child.stdio[DESKTOP_RESPONSE_PIPE_FD]
    if (!(requestPipe instanceof Writable) || !(responsePipe instanceof Readable)) {
      child.kill('SIGTERM')
      throw new Error('avn desktop host did not expose the required byte pipes and IPC channel')
    }
    this.child = child
    this.requestPipe = requestPipe
    this.responsePipe = responsePipe
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => { this.stderr = hostStderrTail(this.stderr, chunk) })
    child.stdout?.pipe(process.stdout)
    responsePipe.on('data', (chunk: Buffer) => { this.acceptResponseBytes(chunk) })
    responsePipe.once('end', () => {
      let failure: Error
      try {
        this.responseDecoder.finish()
        failure = new Error('avn desktop host response pipe ended')
      } catch (error) {
        failure = errorOf(error, 'avn desktop host response pipe failed')
      }
      // No request can be answered any more, and a Host that waits to read its next one cannot exit.
      requestPipe.destroy()
      // A dying Host closes this pipe before its exit is reported. The exit names the cause, so it reports first;
      // the pipe failure stands only for a child that closed the pipe and kept running.
      void exitsWithin(this.exitPromise ?? Promise.resolve(), EXIT_REPORT_MS).then(() => { this.fail(failure) })
    })
    requestPipe.once('error', (error) => { this.fail(error) })
    responsePipe.once('error', (error) => { this.fail(error) })
    child.on('message', (message: unknown) => {
      if (!isDesktopHostEvent(message)) {
        this.fail(new Error('avn desktop host sent an invalid IPC event'))
        child.kill('SIGTERM')
        return
      }
      this.handleMessage(message)
    })
    child.once('error', (error) => { this.fail(error) })
    const stderrRead = child.stderr === null ? Promise.resolve() : finished(child.stderr).catch(() => undefined)
    this.exitPromise = new Promise<void>((resolve) => {
      child.once('exit', (code, signal) => {
        // The exit can arrive before the last of the error output, which holds the reason for a crash.
        void settlesWithin(stderrRead, STDERR_DRAIN_MS).then(() => {
          const suffix = this.stderr.trim() === '' ? '' : `: ${this.stderr.trim()}`
          const how = signal !== null ? `stopped by ${signal}`
            : code === 0 || code === null ? 'stopped' : `exited with ${String(code)}`
          this.fail(new Error(`avn desktop host ${how}${suffix}`))
          resolve()
        })
      })
    })
    return this.readyPromise
  }

  /** Forward one `avn-app://app` request to the child without buffering its body. */
  async fetch(request: Request): Promise<Response> {
    await this.start()
    const child = this.child
    if (child === undefined || !child.connected || this.requestPipe === undefined) {
      throw new Error('avn desktop host is unavailable')
    }
    if (this.nextStreamId > 0xffff_ffff) throw new Error('avn desktop host exhausted its request stream ids')
    const streamId = this.nextStreamId++
    const method = request.method.toUpperCase()
    const hasBody = method !== 'GET' && method !== 'HEAD' && request.body !== null
    return new Promise<Response>((resolve, reject) => {
      const pending: PendingResponse = {
        resolve,
        reject,
        responseStarted: false,
        uploadOpen: hasBody,
      }
      const abort = (): void => {
        if (!this.pending.has(streamId)) return
        const error = errorOf(request.signal.reason, 'request aborted')
        pending.uploadOpen = false
        void pending.requestReader?.cancel(error).catch(() => undefined)
        this.enqueueRequestFrame(encodeDesktopRequestCancel(streamId)).catch((pipeError: unknown) => {
          this.fail(errorOf(pipeError, 'avn desktop request pipe failed'))
        })
        if (pending.controller === undefined) pending.reject(error)
        else pending.controller.error(error)
        this.finishPending(streamId, false)
      }
      if (request.signal.aborted) {
        reject(errorOf(request.signal.reason, 'request aborted'))
        return
      }
      request.signal.addEventListener('abort', abort, { once: true })
      pending.removeAbort = () => { request.signal.removeEventListener('abort', abort) }
      this.pending.set(streamId, pending)
      this.pumpRequest(streamId, request, hasBody).catch((error: unknown) => {
        this.failPending(streamId, errorOf(error, 'avn desktop request upload failed'))
      })
    })
  }

  /**
   * Ask the Host what would stop with it if this shell left.
   * @returns the Host's report, or undefined when the Host is gone or does not answer within two seconds.
   */
  async activity(): Promise<DesktopHostActivity | undefined> {
    const child = this.child
    if (child === undefined || !child.connected) return undefined
    let accept!: (activity: DesktopHostActivity) => void
    const answer = new Promise<DesktopHostActivity>((resolve) => { accept = resolve })
    this.activityAnswers.push(accept)
    try {
      this.send({ type: 'activity' })
      return await settlesWithin(answer, 2_000)
    } finally {
      const waiting = this.activityAnswers.indexOf(accept)
      if (waiting !== -1) this.activityAnswers.splice(waiting, 1)
    }
  }

  /**
   * Release this shell's lease without waiting: the Host stops on its own once
   * no client lease remains, or keeps serving the processes that hold one.
   */
  release(): void {
    const child = this.child
    if (child === undefined) return
    if (child.connected) child.disconnect()
    child.stdout?.unpipe(process.stdout)
    for (const pipe of child.stdio) pipe?.destroy()
    child.unref()
    this.child = undefined
  }

  /**
   * Tell the Host the machine is about to sleep, or woke; a Host that is not connected misses it.
   * @param state - `suspend` before sleep, `resume` after.
   */
  power(state: 'suspend' | 'resume'): void {
    if (this.child?.connected === true) this.send({ type: state })
  }

  /** Request graceful teardown, then wait for child exit. */
  async stop(): Promise<void> {
    const child = this.child
    if (child === undefined) return
    this.blockedResponses.clear()
    this.responsePipe?.resume()
    if (child.connected) this.send({ type: 'shutdown' })
    // Closing the parent-owned write end releases the Host's pending Windows pipe read.
    this.requestPipe?.destroy()
    const exited = this.exitPromise ?? Promise.resolve()
    if (!await exitsWithin(exited, 10_000)) child.kill('SIGTERM')
    if (!await exitsWithin(exited, 5_000)) {
      child.kill('SIGKILL')
      if (!await exitsWithin(exited, 5_000)) {
        throw new Error('avn desktop host did not exit after SIGKILL')
      }
    }
    this.child = undefined
    this.requestPipe = undefined
    this.responsePipe = undefined
  }

  private async pumpRequest(streamId: number, request: Request, hasBody: boolean): Promise<void> {
    await this.enqueueRequestFrame(encodeDesktopRequestStart(streamId, {
      url: request.url,
      method: request.method.toUpperCase(),
      headers: [...request.headers.entries()],
      hasBody,
    }))
    if (!hasBody) return
    const body = request.body
    if (body === null) throw new Error('avn desktop request body disappeared before upload')
    const reader = body.getReader()
    const pending = this.pending.get(streamId)
    if (pending === undefined) {
      await reader.cancel()
      return
    }
    pending.requestReader = reader
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        for (let offset = 0; offset < next.value.byteLength; offset += DESKTOP_PIPE_CHUNK_BYTES) {
          if (!this.pending.has(streamId)) return
          await this.enqueueRequestFrame(encodeDesktopRequestData(
            streamId,
            next.value.subarray(offset, offset + DESKTOP_PIPE_CHUNK_BYTES),
          ))
        }
      }
      const live = this.pending.get(streamId)
      if (live !== undefined) {
        await this.enqueueRequestFrame(encodeDesktopRequestEnd(streamId))
        live.uploadOpen = false
      }
    } finally {
      reader.releaseLock()
      const live = this.pending.get(streamId)
      if (live?.requestReader === reader) delete live.requestReader
    }
  }

  private enqueueRequestFrame(frame: Buffer): Promise<void> {
    const write = this.requestWriteTail.then(async () => {
      const pipe = this.requestPipe
      if (pipe === undefined || pipe.destroyed) throw new Error('avn desktop host request pipe is unavailable')
      if (!pipe.write(frame)) {
        await new Promise<void>((resolveDrain, rejectDrain) => {
          const cleanup = (): void => {
            pipe.off('drain', onDrain)
            pipe.off('close', onClose)
            pipe.off('error', onError)
          }
          const onDrain = (): void => { cleanup(); resolveDrain() }
          const onClose = (): void => { cleanup(); rejectDrain(new Error('avn desktop host request pipe closed')) }
          const onError = (error: Error): void => { cleanup(); rejectDrain(error) }
          pipe.once('drain', onDrain)
          pipe.once('close', onClose)
          pipe.once('error', onError)
        })
      }
    })
    this.requestWriteTail = write.catch(() => undefined)
    return write
  }

  private send(message: DesktopHostCommand): void {
    const child = this.child
    if (child === undefined || !child.connected) throw new Error('avn desktop host IPC is unavailable')
    child.send(message)
  }

  private acceptResponseBytes(chunk: Buffer): void {
    try {
      for (const frame of this.responseDecoder.push(chunk)) this.handleResponseFrame(frame)
    } catch (error) {
      this.fail(errorOf(error, 'avn desktop host response pipe failed'))
      this.child?.kill('SIGTERM')
    }
  }

  private handleResponseFrame(frame: DesktopHostResponseFrame): void {
    const pending = this.pending.get(frame.streamId)
    if (pending === undefined) {
      if (frame.streamId >= this.nextStreamId) {
        throw new Error(`avn desktop host responded for unknown stream ${String(frame.streamId)}`)
      }
      return
    }
    switch (frame.type) {
      case 'start': {
        if (pending.responseStarted) throw new Error(`avn desktop host started stream ${String(frame.streamId)} twice`)
        pending.responseStarted = true
        let body: ReadableStream<Uint8Array> | null = null
        if (frame.hasBody) {
          body = new ReadableStream<Uint8Array>({
            start: (controller) => { pending.controller = controller },
            pull: () => {
              this.blockedResponses.delete(frame.streamId)
              this.resumeResponsePipe()
            },
            cancel: (reason) => { this.cancelResponse(frame.streamId, reason) },
          })
        }
        pending.resolve(new Response(body, {
          status: frame.status,
          headers: new Headers(frame.headers.map(([name, value]) => [name, value] as [string, string])),
        }))
        return
      }
      case 'data': {
        const controller = pending.controller
        if (!pending.responseStarted || controller === undefined) {
          throw new Error(`avn desktop host sent body data before a body start for stream ${String(frame.streamId)}`)
        }
        controller.enqueue(frame.data)
        if ((controller.desiredSize ?? 0) <= 0) {
          this.blockedResponses.add(frame.streamId)
          this.responsePipe?.pause()
        }
        return
      }
      case 'end':
        if (!pending.responseStarted) {
          throw new Error(`avn desktop host ended stream ${String(frame.streamId)} before its response start`)
        }
        pending.controller?.close()
        this.finishPending(frame.streamId, true)
        return
      case 'error':
        this.failPending(frame.streamId, new Error(frame.message))
        return
      default:
        frame satisfies never
    }
  }

  private cancelResponse(streamId: number, reason: unknown): void {
    const pending = this.pending.get(streamId)
    if (pending === undefined) return
    pending.uploadOpen = false
    void pending.requestReader?.cancel(reason).catch(() => undefined)
    this.enqueueRequestFrame(encodeDesktopRequestCancel(streamId)).catch((error: unknown) => {
      this.fail(errorOf(error, 'avn desktop request pipe failed'))
    })
    this.finishPending(streamId, false)
  }

  private failPending(streamId: number, error: Error): void {
    const pending = this.pending.get(streamId)
    if (pending === undefined) return
    pending.uploadOpen = false
    void pending.requestReader?.cancel(error).catch(() => undefined)
    if (pending.controller === undefined) pending.reject(error)
    else pending.controller.error(error)
    this.enqueueRequestFrame(encodeDesktopRequestCancel(streamId)).catch((pipeError: unknown) => {
      this.fail(errorOf(pipeError, 'avn desktop request pipe failed'))
    })
    this.finishPending(streamId, false)
  }

  private finishPending(streamId: number, cancelOpenUpload: boolean): void {
    const pending = this.pending.get(streamId)
    if (pending === undefined) return
    if (cancelOpenUpload && pending.uploadOpen) {
      pending.uploadOpen = false
      void pending.requestReader?.cancel().catch(() => undefined)
      this.enqueueRequestFrame(encodeDesktopRequestCancel(streamId)).catch((error: unknown) => {
        this.fail(errorOf(error, 'avn desktop request pipe failed'))
      })
    }
    pending.removeAbort?.()
    this.pending.delete(streamId)
    this.blockedResponses.delete(streamId)
    this.resumeResponsePipe()
  }

  private resumeResponsePipe(): void {
    if (this.blockedResponses.size === 0) this.responsePipe?.resume()
  }

  private handleMessage(message: DesktopHostEvent): void {
    switch (message.type) {
      case 'ready':
        this.owner = message.ownsHost
        this.readyResolve(message)
        return
      case 'activity':
        this.activityAnswers.shift()?.({ runningAgents: message.runningAgents, clientLeases: message.clientLeases })
        return
      case 'fatal':
        this.fail(new Error(message.message))
        return
      case 'resolveProxy':
        this.answerProxy(message.id, message.url)
        return
      default:
        message satisfies never
    }
  }

  private answerProxy(id: number, url: string): void {
    const answer = this.resolveProxy === undefined ? Promise.resolve([null]) : hostProxyRoutesFor(this.resolveProxy, url)
    void answer.then(
      (routes) => {
        // A child that exited or disconnected while Chromium resolved has no question left to answer.
        if (this.child?.connected !== true) return
        try {
          this.send({ type: 'proxy', id, routes })
        } catch {
          // Concurrent disconnect closed the IPC channel.
        }
      },
      () => {
        if (this.child?.connected !== true) return
        try {
          this.send({ type: 'proxy', id, routes: [null] })
        } catch {
          // Concurrent disconnect closed the IPC channel.
        }
      },
    )
  }

  private fail(error: Error): void {
    this.readyReject(error)
    for (const pending of this.pending.values()) {
      void pending.requestReader?.cancel(error).catch(() => undefined)
      if (pending.controller === undefined) pending.reject(error)
      else pending.controller.error(error)
      pending.removeAbort?.()
    }
    this.pending.clear()
    this.blockedResponses.clear()
    this.responsePipe?.resume()
  }
}
