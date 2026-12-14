/**
 * Electron child-process entry: carries API plus validated Web assets over
 * framed byte pipes and forwards subscription HTTP routes to local loopback.
 * @module @aeven/desktop-host
 */

import { createRequire } from 'node:module'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import {
  bootTolerant,
  composeEntries,
  type InactiveEntry,
  loadLayeredEnv,
  loadProfileDirectory,
  loadOverlayPatches,
} from '@aeven/app-boot'
import {
  acquireHostClientLease,
  advertiseHostUrl,
  claimOrAttachHost,
  countHostClientLeases,
  resolveAvnHome,
  withdrawHostUrl,
} from '@aeven/home-paths'
import { provideCmdline } from '@aeven/cmdline'
import { AVN_LAUNCH_ENVIRONMENT_KEY } from '@aeven/launch-environment'
import type {} from '@aeven/agent'
import type {} from '@aeven/api-gateway'
import type { ConnectionFetchHandler } from '@aeven/client-connection'
import type {} from '@aeven/client-modules'
import { renderIndexInjections, type IndexInjection } from '@aeven/host-webserver'
import { AEVEN_CLIENT_CONFIG_GLOBAL, type AevenClientConfig } from '@aeven/identity-user-aeven'
import {
  DESKTOP_AEVEN_API_PATH,
  DESKTOP_HOST_PROTOCOL_VERSION,
  DESKTOP_PIPE_CHUNK_BYTES,
  DESKTOP_REQUEST_PIPE_FD,
  DESKTOP_RESPONSE_PIPE_FD,
  DesktopHostRequestDecoder,
  encodeDesktopResponseData,
  encodeDesktopResponseEnd,
  encodeDesktopResponseError,
  encodeDesktopResponseStart,
  type DesktopAevenSignIn,
  type DesktopHostRequestFrame,
} from './wire.ts'
import type {} from '@aeven/sync'
import { isDesktopHostCommand } from './host-commands.ts'
import { installSystemProxy, ipcProxyLookup, type ProxyAnswer, type ProxyQuestion } from './system-proxy.ts'

export { DESKTOP_HOST_PROTOCOL_VERSION } from './wire.ts'

/** One request forwarded from Electron's `avn-app://` handler. */
export interface DesktopHostFetchCommand {
  readonly streamId: number
  readonly request: {
    readonly url: string
    readonly method: string
    readonly headers: readonly [string, string][]
  }
}

/** Commands accepted by the desktop child process. */
export type DesktopHostCommand = {
  /** Stop now, whatever client leases are held. */
  readonly type: 'shutdown'
} | {
  /** Report {@link DesktopHostActivity} in an `activity` event. */
  readonly type: 'activity'
} | {
  /** The machine is about to sleep, or woke. */
  readonly type: 'suspend' | 'resume'
} | ProxyAnswer

/** Work and clients that decide whether the shell's departure stops this Host. */
export interface DesktopHostActivity {
  /** Agents with a turn in progress. */
  readonly runningAgents: number
  /** Client leases other processes hold; any lease keeps this Host serving after the shell leaves. */
  readonly clientLeases: number
}

/** Events emitted by the desktop child process. */
export type DesktopHostEvent = {
  readonly type: 'ready'
  readonly protocolVersion: typeof DESKTOP_HOST_PROTOCOL_VERSION
  readonly avnVersion: string
  /** Authenticated HTTP endpoint shared by Electron and browser clients. */
  readonly url: string
  readonly ownsHost: boolean
  readonly aevenSignIn?: DesktopAevenSignIn
  /** Plugins this Host started without because they failed to start; absent when every plugin started. */
  readonly skippedPlugins?: readonly InactiveEntry[]
} | ({
  readonly type: 'activity'
} & DesktopHostActivity) | {
  readonly type: 'fatal'
  readonly message: string
} | ProxyQuestion

/** Controller returned to tests and the self-executing process entry. */
export interface DesktopHostController {
  /** Installed avn version carried by this host. */
  readonly avnVersion: string
  /** Authenticated HTTP endpoint shared by Electron and browsers. */
  readonly url: string
  /** Aeven sign-in endpoints, when the composition mounts the Aeven authority. */
  readonly aevenSignIn: DesktopAevenSignIn | undefined
  /** Plugins the Host started without because they failed to start. */
  readonly skippedPlugins: readonly InactiveEntry[]
  /** Dispatch one custom-protocol request and stream its response to the response pipe. */
  fetch(command: DesktopHostFetchCommand, body: ReadableStream<Uint8Array> | null): Promise<void>
  /** Abort one in-flight request. */
  cancel(streamId: number): void
  /** Count agents with a turn in progress. */
  runningAgents(): number
  /** Pass on that the machine is about to sleep, or woke. */
  power(state: 'suspend' | 'resume'): void
  /** Stop accepting messages and await complete host teardown. */
  dispose(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

interface PackageManifest {
  readonly name?: string
  readonly version?: string
}

const DESKTOP_PATCH = fileURLToPath(new URL('../config/desktop.cordis.patch.yml', import.meta.url))
const ROOT_CONFIG = '# Electron desktop composition root; package transactions own this file.\n[]\n'
const ROOT_CONFIG_FILENAME = 'desktop.cordis.yml'
const DESKTOP_STREAM_PATH = '/.aeven/remote-stream'
/** Home-relative record of the port the desktop Host last bound. */
const DESKTOP_PORT_FILE = join('runtime', 'desktop-port.json')
/** Interval between client lease checks after the launching shell has left. */
const CLIENT_LEASE_POLL_MS = 2_000
/** Longest teardown before the Host exits anyway; matches the shell's former SIGTERM-then-SIGKILL budget. */
const TEARDOWN_DEADLINE_MS = 15_000

/**
 * Page transport hooks. Streams send through the hook's `fetch` as resolved at
 * call time, so the bearer an authority installs there identifies the caller.
 */
const DESKTOP_TRANSPORT_SCRIPT = `globalThis.__AVN_TRANSPORT__={
  ownsHost:true,
  async *openStream(endpoint,payload,signal){
    const send=globalThis.__AVN_TRANSPORT__.fetch??((input,init)=>fetch(input,init))
    const response=await send(new URL(${JSON.stringify(DESKTOP_STREAM_PATH)},document.baseURI),{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({endpoint,payload}),signal
    })
    if(!response.ok||response.body===null)throw new Error('desktop stream transport failed: HTTP '+response.status)
    const reader=response.body.getReader(),decoder=new TextDecoder()
    const item=frame=>{
      if(frame.type==='error')throw Object.assign(new Error(frame.error.message),frame.error,{isAvnRemoteError:true})
      return frame.value
    }
    let pending=''
    for(;;){
      const {done,value}=await reader.read()
      pending+=decoder.decode(value,{stream:!done})
      let newline
      while((newline=pending.indexOf('\\n'))!==-1){
        const line=pending.slice(0,newline);pending=pending.slice(newline+1)
        if(line!=='')yield item(JSON.parse(line))
      }
      if(done)break
    }
    if(pending!=='')yield item(JSON.parse(pending))
  }
}`

const MIME: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
}

function readManifest(path: string): PackageManifest {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!isRecord(value)) throw new Error(`avn desktop: ${path} must contain a package manifest`)
  return {
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(typeof value.version === 'string' ? { version: value.version } : {}),
  }
}

function packageManifestPath(projectDir: string, packageName: string): string {
  const path = join(projectDir, 'node_modules', ...packageName.split('/'), 'package.json')
  if (!existsSync(path)) throw new Error(`avn desktop: installed package ${JSON.stringify(packageName)} has no manifest`)
  return path
}

function isProjectPath(projectDir: string, target: string): boolean {
  const root = realpathSync(projectDir)
  const path = realpathSync(target)
  return path === root || path.startsWith(root + sep)
}

/** Port binding carried between launches; a fallback port applies only while `configured` is unchanged. */
interface DesktopPortRecord {
  readonly configured: number
  readonly bound: number
}

function isPort(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0 && (value as number) <= 65535
}

function readPortRecord(path: string): DesktopPortRecord | undefined {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    // Absent until the first boot binds; any unreadable record starts from the configured port.
    return undefined
  }
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) && isPort(value.configured) && isPort(value.bound)
      ? { configured: value.configured, bound: value.bound }
      : undefined
  } catch {
    // A corrupt record starts from the configured port and is rewritten after boot.
    return undefined
  }
}

interface DesktopPatches {
  readonly layers: PatchOptions[]
  /** Port the composed webserver row requests before any remembered fallback applies. */
  readonly configuredPort: number
}

function desktopPatches(projectDir: string, allowLinkedPackages: boolean, portFile: string): DesktopPatches {
  const avnRoot = dirname(packageManifestPath(projectDir, '@aeven/cli'))
  const profile = loadProfileDirectory('avn desktop', projectDir, join(avnRoot, 'package.json'))
  for (const layer of profile.layers) {
    if (!allowLinkedPackages && !isProjectPath(projectDir, layer.packageDir)) {
      throw new Error(`avn desktop: profile bundle ${JSON.stringify(layer.packageName)} resolved outside the desktop profile`)
    }
  }
  const layers = [
    ...profile.layers.map(layer => layer.patches),
    profile.patches,
    loadOverlayPatches('avn desktop', DESKTOP_PATCH),
  ]
  const rows = new Map(composeEntries(layers).flatMap(row => typeof row.id === 'string' ? [[row.id, row] as const] : []))
  const webserverConfig = (rows.get('webserver')?.config ?? {}) as Record<string, unknown>
  if (!isPort(webserverConfig.port)) throw new Error('avn desktop: the composed webserver row must configure a literal nonzero port')
  const configuredPort = webserverConfig.port
  const remembered = readPortRecord(portFile)
  if (remembered !== undefined && remembered.configured === configuredPort) {
    layers.push([{ id: 'webserver', config: { ...webserverConfig, port: remembered.bound } }])
  }
  const agentPresets = rows.get('agent-presets')
  if (agentPresets !== undefined) {
    layers.push([{
      id: 'agent-presets',
      config: {
        ...(agentPresets.config ?? {}) as Record<string, unknown>,
        roots: [{ path: join(avnRoot, 'config', 'agent-presets'), trust: 'system' }],
      },
    }])
  }
  // A development host runs over workspace-linked packages that `pnpm run build:client` rewrites in place; without
  // the bundle watcher the host keeps serving the bytes it read at boot until it restarts.
  if (allowLinkedPackages) layers.push([{ id: 'client-hmr', disabled: false }])
  layers.push([{ insert: [{
    id: 'desktop-http-frontend', name: '@aeven/host-frontend-static',
    config: { distIndex: join(projectDir, 'node_modules', '@aeven', 'web-frontend', 'dist', 'index.html') },
  }] }])
  return { layers: layers.flat(), configuredPort }
}

function avnVersion(projectDir: string): string {
  const manifest = readManifest(packageManifestPath(projectDir, '@aeven/cli'))
  if (typeof manifest.version !== 'string') throw new Error('avn desktop: installed avn manifest has no version')
  return manifest.version
}

function isAevenConfigRow(row: IndexInjection): row is Extract<IndexInjection, { kind: 'global' }> {
  return row.kind === 'global' && row.name === AEVEN_CLIENT_CONFIG_GLOBAL
}

/**
 * Point the page's Aeven API calls at the same-origin path Electron forwards.
 * The Aeven refresh cookie is set by a cross-site API, which a `avn-app://`
 * page cannot keep; Electron's session keeps it for the forwarded requests.
 *
 * The flow is stated here rather than inherited: this page serves itself from
 * `avn-app://`, where a provider sign-in that navigated the document would
 * replace the shell Electron is holding. The page opens the provider in a window
 * of its own instead, Electron answers that request with its own hardened
 * window, and the landing is exchanged in the session that holds the cookie
 * rather than loaded into the application window.
 */
function desktopIndexRows(rows: readonly IndexInjection[]): IndexInjection[] {
  return rows.map(row => isAevenConfigRow(row)
    ? {
      ...row,
      value: { ...(row.value as AevenClientConfig), apiUrl: DESKTOP_AEVEN_API_PATH, oauthFlow: 'window' },
    }
    : row)
}

function aevenSignIn(ctx: Context): DesktopAevenSignIn | undefined {
  const rows: IndexInjection[] = []
  ctx.emit('webserver/index-inject', rows)
  const config = rows.find(isAevenConfigRow)?.value as AevenClientConfig | undefined
  if (config?.apiUrl === undefined) return undefined
  const oauthUrls = [config.xOAuthUrl, config.appleOAuthUrl, config.googleOAuthUrl, config.passkeyOAuthUrl]
    .filter((url): url is string => url !== undefined)
  return { apiUrl: config.apiUrl, oauthUrls }
}

function assetHandler(ctx: Context, projectDir: string): ConnectionFetchHandler {
  const require = createRequire(join(projectDir, 'package.json'))
  const distIndex = require.resolve('@aeven/web-frontend/dist/index.html')
  const distRoot = realpathSync(dirname(distIndex))
  const renderIndex = async (): Promise<Response> => {
    const rows: IndexInjection[] = [{ kind: 'script', placement: 'head', text: DESKTOP_TRANSPORT_SCRIPT }]
    ctx.emit('webserver/index-inject', rows)
    const body = renderIndexInjections(await readFile(distIndex, 'utf8'), desktopIndexRows(rows))
    return new Response(body, { headers: { 'content-type': MIME['.html'] ?? 'text/html; charset=utf-8' } })
  }
  return {
    async fetch(request): Promise<Response> {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
      const url = new URL(request.url)
      if (url.pathname.startsWith('/plugins/')) return ctx.clientModules.fetchBundle(request)
      let pathname: string
      try {
        pathname = decodeURIComponent(url.pathname)
      } catch {
        return new Response(null, { status: 400 })
      }
      if (pathname === '/' || pathname === '/index.html') return renderIndex()
      const target = resolve(normalize(join(distRoot, pathname)))
      if (target !== distRoot && !target.startsWith(distRoot + sep)) return new Response(null, { status: 403 })
      try {
        const realTarget = await realpath(target)
        if (realTarget !== distRoot && !realTarget.startsWith(distRoot + sep)) return new Response(null, { status: 403 })
        return new Response(request.method === 'HEAD' ? null : await readFile(realTarget), {
          headers: { 'content-type': MIME[extname(realTarget)] ?? 'application/octet-stream' },
        })
      } catch {
        return renderIndex()
      }
    },
  }
}

function remoteStreamHandler(ctx: Context): ConnectionFetchHandler {
  return {
    async fetch(request): Promise<Response> {
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      const gateway = ctx.get('typertGateway')
      if (gateway === undefined) return new Response('gateway unavailable', { status: 503 })
      let body: unknown
      try {
        body = await request.json()
      } catch {
        return new Response('body is not JSON', { status: 400 })
      }
      if (!isRecord(body) || typeof body.endpoint !== 'string') {
        return new Response('invalid stream request', { status: 400 })
      }
      const abort = new AbortController()
      const cancel = (): void => { abort.abort(request.signal.reason) }
      request.signal.addEventListener('abort', cancel, { once: true })
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            const values = await gateway.wireStream.open(body.endpoint as string, body.payload, abort.signal)
            for await (const value of values) {
              controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'item', value })}\n`))
            }
            controller.close()
          } catch (error) {
            if (abort.signal.aborted) {
              controller.error(error)
            } else {
              const failure = isRecord(error) && error.isAvnRemoteError === true
                ? { code: error.code, message: error.message, details: error.details }
                : { code: 'gateway/internal', message: error instanceof Error ? error.message : String(error), details: {} }
              controller.enqueue(encoder.encode(`${JSON.stringify({ type: 'error', error: failure })}\n`))
              controller.close()
            }
          } finally {
            request.signal.removeEventListener('abort', cancel)
          }
        },
        cancel(reason) {
          abort.abort(reason)
          request.signal.removeEventListener('abort', cancel)
        },
      })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    },
  }
}

interface NodeRequestInit extends RequestInit {
  readonly duplex?: 'half'
}

/**
 * Entries without which the desktop Host cannot serve the shell at all, so their failure stays fatal:
 * the connection, the Typert gateway and client modules, and the web server.
 */
const DESKTOP_ESSENTIAL_ENTRIES = ['connection', 'typert-gateway', 'modules', 'webserver', 'desktop-http-frontend']

/** Boots one start may take while disabling failed plugins: the first, plus rounds for dependents of a disabled plugin. */
const DESKTOP_BOOT_ATTEMPTS = 5

/**
 * Boot one installed desktop npm project.
 * @param projectDir - active or staged Electron-owned desktop profile.
 * @param writeResponse - serialized response-pipe writer that applies byte backpressure.
 * @param options - development-only allowance for workspace-linked bundle packages, and the file
 * that carries the bound port to the next launch so browser storage tied to the origin survives a fallback.
 * @returns controller after every Host and client-manifest row is active.
 */
export async function runDesktopHost(
  projectDir: string,
  writeResponse: (frame: Buffer) => Promise<void>,
  options: { allowLinkedPackages?: boolean; portFile: string; avnVersion?: string },
): Promise<DesktopHostController> {
  const absoluteProject = resolve(projectDir)
  mkdirSync(absoluteProject, { recursive: true })
  const rootConfig = join(absoluteProject, ROOT_CONFIG_FILENAME)
  writeFileSync(rootConfig, ROOT_CONFIG)
  // The profile's `.env` is the project layer; the shell starts the Host outside the profile.
  const environment = loadLayeredEnv('avn desktop', absoluteProject)
  let current: Context | undefined
  try {
    const patches = desktopPatches(absoluteProject, options.allowLinkedPackages === true, options.portFile)
    // A plugin that fails to start, such as one rejecting data a different build stored, is disabled and
    // the Host starts without it; the services checked below stay required.
    const { ctx, skipped } = await bootTolerant('avn desktop', rootConfig, patches.layers, (hostCtx) => {
      current = hostCtx
      hostCtx.provide(AVN_LAUNCH_ENVIRONMENT_KEY, environment)
      provideCmdline(hostCtx, { args: [], exit: () => {} })
    }, { essential: DESKTOP_ESSENTIAL_ENTRIES, maxAttempts: DESKTOP_BOOT_ATTEMPTS })
    current = ctx
    for (const entry of skipped) {
      ctx.logger('desktop-host').warn(`started without plugin ${entry.id} (${entry.name}): ${entry.reason}`)
    }
    const connection = ctx.get('connection')
    const clientModules = ctx.get('clientModules')
    const gateway = ctx.get('typertGateway')
    if (connection === undefined || clientModules === undefined || gateway === undefined) {
      await ctx.fiber.dispose()
      throw new Error('avn desktop: composition did not provide connection, typertGateway, and clientModules')
    }
    const api = connection.createSharedFetchHandler('/api')
    // API and stream requests carry the renderer's Aeven credential and caller
    // identity, including ownership checks on Session history and browser events.
    const dispatchApi = (request: Request): Promise<Response> => {
      connection.publishCallerCredential(request)
      return connection.runAsCaller(request, () => api.fetch(request))
    }
    const assets = assetHandler(ctx, absoluteProject)
    const streams = remoteStreamHandler(ctx)
    const webServer = ctx.get('webServer')
    if (webServer === undefined) {
      await ctx.fiber.dispose()
      throw new Error('avn desktop: composition did not provide webServer')
    }
    const subscriptionOrigin = `http://127.0.0.1:${String(webServer.port)}`
    writeFileSync(options.portFile, `${JSON.stringify({ configured: patches.configuredPort, bound: webServer.port } satisfies DesktopPortRecord)}\n`)
    // Owned application requests cross into the loopback HTTP carrier.
    // Its owner policy receives the loopback origin, never an external page's.
    const dispatchSubscription = (request: Request): Promise<Response> => {
      const url = new URL(request.url)
      const origin = request.headers.get('origin')
      if (url.protocol !== 'avn-app:' || url.hostname !== 'app'
      || (origin !== null && origin !== 'avn-app://app')
      || request.headers.get('sec-fetch-site') === 'cross-site') {
        return Promise.resolve(new Response(null, { status: 403 }))
      }
      const headers = new Headers(request.headers)
      headers.delete('host')
      headers.set('origin', subscriptionOrigin)
      headers.set('sec-fetch-site', 'same-origin')
      return fetch(new URL(url.pathname + url.search, subscriptionOrigin), {
        method: request.method,
        headers,
        body: request.body,
        duplex: 'half',
        signal: request.signal,
        redirect: 'manual',
      } as NodeRequestInit)
    }
    const requests = new Map<number, AbortController>()
    let disposing: Promise<void> | undefined

    const dispose = async (): Promise<void> => {
      disposing ??= (async () => {
        for (const controller of requests.values()) controller.abort()
        requests.clear()
        await current?.fiber.dispose()
        current = undefined
      })()
      await disposing
    }

    return {
      avnVersion: options.avnVersion ?? avnVersion(absoluteProject),
      url: connection.authenticatedUrl(subscriptionOrigin),
      aevenSignIn: aevenSignIn(ctx),
      skippedPlugins: skipped,
      cancel(streamId) {
        requests.get(streamId)?.abort()
      },
      runningAgents() {
        return ctx.get('agents')?.list().filter(agent => agent.status === 'running').length ?? 0
      },
      power(state) {
        ctx.get('sync')?.power(state)
      },
      async fetch(command, body) {
        if (disposing !== undefined) throw new Error('avn desktop: host is disposing')
        const controller = new AbortController()
        requests.set(command.streamId, controller)
        try {
          const url = new URL(command.request.url)
          const init: NodeRequestInit = {
            method: command.request.method,
            headers: new Headers(command.request.headers.map(([name, value]) => [name, value] as [string, string])),
            ...(body === null ? {} : { body, duplex: 'half' }),
            signal: controller.signal,
          }
          const request = new Request(url, init)
          const response = url.pathname === DESKTOP_STREAM_PATH
            ? await connection.runAsCaller(request, () => streams.fetch(request))
            : url.pathname.startsWith('/api/')
              ? await dispatchApi(request)
              : url.pathname.startsWith('/plugins/avn-grok-build/') || url.pathname.startsWith('/automation-control/')
                ? await dispatchSubscription(request)
                : await assets.fetch(request)
          await writeResponse(encodeDesktopResponseStart(command.streamId, {
            status: response.status,
            headers: [...response.headers.entries()],
            hasBody: response.body !== null,
          }))
          if (response.body !== null) {
            for await (const chunk of response.body) {
              const bytes = Buffer.from(chunk)
              for (let offset = 0; offset < bytes.byteLength; offset += DESKTOP_PIPE_CHUNK_BYTES) {
                await writeResponse(encodeDesktopResponseData(
                  command.streamId,
                  bytes.subarray(offset, offset + DESKTOP_PIPE_CHUNK_BYTES),
                ))
              }
            }
          }
          await writeResponse(encodeDesktopResponseEnd(command.streamId))
        } catch (error) {
          if (!controller.signal.aborted) {
            await writeResponse(encodeDesktopResponseError(
              command.streamId,
              error instanceof Error ? error.message : String(error),
            ))
          }
        } finally {
          requests.delete(command.streamId)
        }
      },
      dispose,
    }
  } catch (error: unknown) {
    await current?.fiber.dispose()
    throw error
  }
}

async function main(): Promise<void> {
  const projectDir = process.argv[2]
  if (projectDir === undefined || process.send === undefined) {
    throw new Error('avn desktop: expected project directory, byte pipes, and a Node IPC channel')
  }
  const option = process.argv[3]
  if (option !== undefined && option !== '--allow-linked-profile') {
    throw new Error(`avn desktop: unsupported internal option ${JSON.stringify(option)}`)
  }
  // Each stream owns its inherited descriptor, so libuv closes it after its pending
  // read or write finishes. Closing these file descriptors directly while a libuv
  // request is still outstanding blocks teardown on Windows.
  const requestPipe = createReadStream('', { fd: DESKTOP_REQUEST_PIPE_FD })
  const responsePipe = createWriteStream('', { fd: DESKTOP_RESPONSE_PIPE_FD })
  const transportFailure: { current?: (error: unknown) => void } = {}
  const onPipeError = (error: NodeJS.ErrnoException): void => {
    if (error.code !== 'EPIPE') transportFailure.current?.(error)
  }
  requestPipe.on('error', onPipeError)
  responsePipe.on('error', onPipeError)
  let responseWriteTail: Promise<void> = Promise.resolve()
  const writeResponse = (frame: Buffer): Promise<void> => {
    const write = responseWriteTail.then(async () => {
      if (responsePipe.destroyed) throw new Error('avn desktop: Electron response pipe is unavailable')
      if (!responsePipe.write(frame)) {
        await new Promise<void>((resolveDrain, rejectDrain) => {
          const cleanup = (): void => {
            responsePipe.off('drain', onDrain)
            responsePipe.off('close', onClose)
            responsePipe.off('error', onError)
          }
          const onDrain = (): void => { cleanup(); resolveDrain() }
          const onClose = (): void => { cleanup(); rejectDrain(new Error('avn desktop: Electron response pipe closed')) }
          const onError = (error: Error): void => { cleanup(); rejectDrain(error) }
          responsePipe.once('drain', onDrain)
          responsePipe.once('close', onClose)
          responsePipe.once('error', onError)
        })
      }
    })
    responseWriteTail = write.catch(() => undefined)
    return write
  }
  const send = (event: DesktopHostEvent): void => {
    if (process.send === undefined || !process.connected) return
    try {
      process.send(event)
    } catch (error) {
      // A concurrent parent disconnect owns teardown; only that closed-channel
      // condition is safe to discard while streamed responses unwind.
      if ((error as NodeJS.ErrnoException).code !== 'ERR_IPC_CHANNEL_CLOSED') throw error
    }
  }
  const home = resolveAvnHome()
  const installedAvnVersion = avnVersion(projectDir)
  const startup = await claimOrAttachHost(home, { lifetime: 'leased', avnVersion: installedAvnVersion })
  if (startup.kind === 'attach') {
    send({ type: 'ready', protocolVersion: DESKTOP_HOST_PROTOCOL_VERSION, avnVersion: installedAvnVersion, url: startup.url, ownsHost: false })
    requestPipe.destroy()
    responsePipe.destroy()
    process.disconnect()
    return
  }
  // Before the first plugin mounts, so every Host `fetch()` follows the system proxy the shell's own requests use.
  // The process exits at the end of `stop`, which ends the routing with it.
  installSystemProxy(ipcProxyLookup(process).lookup)
  let controller: DesktopHostController | undefined
  // Held for the launching shell while its IPC channel is open, so another
  // launcher sees this Host in use; released when the shell leaves.
  let releaseShellLease: (() => Promise<void>) | undefined
  try {
    controller = await runDesktopHost(projectDir, writeResponse, {
      allowLinkedPackages: option !== undefined,
      portFile: join(home, DESKTOP_PORT_FILE),
      avnVersion: installedAvnVersion,
    })
    const [advertiseResult, leaseResult] = await Promise.allSettled([
      advertiseHostUrl(home, process.pid, controller.url),
      acquireHostClientLease(home),
    ])
    if (leaseResult.status === 'fulfilled') releaseShellLease = leaseResult.value
    if (advertiseResult.status === 'rejected') throw advertiseResult.reason
    if (leaseResult.status === 'rejected') throw leaseResult.reason
  } catch (error: unknown) {
    await releaseShellLease?.().catch(() => undefined)
    await controller?.dispose()
    throw error
  }
  send({
    type: 'ready',
    protocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    avnVersion: controller.avnVersion,
    url: controller.url,
    ownsHost: true,
    ...(controller.aevenSignIn === undefined ? {} : { aevenSignIn: controller.aevenSignIn }),
    ...(controller.skippedPlugins.length === 0 ? {} : { skippedPlugins: controller.skippedPlugins }),
  })
  const decoder = new DesktopHostRequestDecoder()
  const requestBodies = new Map<number, ReadableStreamDefaultController<Uint8Array>>()
  const blockedRequests = new Set<number>()
  const discardedRequestBodies = new Set<number>()
  const runs = new Set<Promise<void>>()
  let lastStreamId = 0
  let requestedExitCode = 0
  let stopping: Promise<void> | undefined

  const resumeRequestPipe = (): void => {
    if (blockedRequests.size === 0) requestPipe.resume()
  }

  const stop = (exitCode = 0): Promise<void> => {
    requestedExitCode = Math.max(requestedExitCode, exitCode)
    stopping ??= (async () => {
      setTimeout(() => {
        // A plugin that never finishes disposing would keep this unowned process serving.
        process.stderr.write(`avn desktop: teardown did not finish within ${String(TEARDOWN_DEADLINE_MS)} ms; exiting\n`)
        process.exit(1)
      }, TEARDOWN_DEADLINE_MS).unref()
      await withdrawHostUrl(home, process.pid)
      await releaseShellLease?.()
      releaseShellLease = undefined
      requestPipe.pause()
      requestPipe.removeAllListeners('data')
      const stopped = new Error('avn desktop: Host is stopping')
      for (const body of requestBodies.values()) body.error(stopped)
      requestBodies.clear()
      blockedRequests.clear()
      discardedRequestBodies.clear()
      requestPipe.destroy()
      await controller.dispose()
      await startup.release()
      await Promise.allSettled([...runs])
      await responseWriteTail.catch(() => undefined)
      if (!responsePipe.destroyed) {
        await new Promise<void>((resolvePromise) => { responsePipe.end(resolvePromise) })
        responsePipe.destroy()
      }
      if (process.connected) process.disconnect()
      // Every teardown step has finished and the pipes are closed. A plugin handle that outlives
      // its disposal would keep the event loop alive after this point, which is what the deadline
      // above reports; exiting here makes a clean stop immediate instead of 15 seconds.
      process.exit(requestedExitCode)
    })()
    return stopping
  }

  const failTransport = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error)
    send({ type: 'fatal', message })
    void stop(1)
  }

  const beginRequest = (frame: Extract<DesktopHostRequestFrame, { type: 'start' }>): void => {
    if (frame.streamId <= lastStreamId) {
      throw new Error(`avn desktop: Electron reused or reordered request stream ${String(frame.streamId)}`)
    }
    lastStreamId = frame.streamId
    let body: ReadableStream<Uint8Array> | null = null
    if (frame.hasBody) {
      body = new ReadableStream<Uint8Array>({
        start(controllerOfBody) {
          requestBodies.set(frame.streamId, controllerOfBody)
        },
        pull() {
          blockedRequests.delete(frame.streamId)
          resumeRequestPipe()
        },
        cancel() {
          requestBodies.delete(frame.streamId)
          blockedRequests.delete(frame.streamId)
          controller.cancel(frame.streamId)
          resumeRequestPipe()
        },
      })
    }
    const run = controller.fetch({
      streamId: frame.streamId,
      request: {
        url: frame.url,
        method: frame.method,
        headers: frame.headers,
      },
    }, body)
    runs.add(run)
    void run.catch(failTransport).finally(() => {
      runs.delete(run)
      const openBody = requestBodies.get(frame.streamId)
      if (openBody === undefined) return
      openBody.error(new Error('avn desktop: response completed before the request body ended'))
      requestBodies.delete(frame.streamId)
      blockedRequests.delete(frame.streamId)
      discardedRequestBodies.add(frame.streamId)
      resumeRequestPipe()
    })
  }

  const handleRequestFrame = (frame: DesktopHostRequestFrame): void => {
    switch (frame.type) {
      case 'start':
        beginRequest(frame)
        return
      case 'data': {
        const body = requestBodies.get(frame.streamId)
        if (body === undefined) {
          if (discardedRequestBodies.has(frame.streamId)) return
          throw new Error(`avn desktop: Electron sent body data for inactive stream ${String(frame.streamId)}`)
        }
        body.enqueue(frame.data)
        if ((body.desiredSize ?? 0) <= 0) {
          blockedRequests.add(frame.streamId)
          requestPipe.pause()
        }
        return
      }
      case 'end': {
        const body = requestBodies.get(frame.streamId)
        if (body === undefined) {
          if (discardedRequestBodies.delete(frame.streamId)) return
          throw new Error(`avn desktop: Electron ended inactive body stream ${String(frame.streamId)}`)
        }
        body.close()
        requestBodies.delete(frame.streamId)
        blockedRequests.delete(frame.streamId)
        resumeRequestPipe()
        return
      }
      case 'cancel': {
        if (frame.streamId > lastStreamId) {
          throw new Error(`avn desktop: Electron canceled unknown stream ${String(frame.streamId)}`)
        }
        const body = requestBodies.get(frame.streamId)
        body?.error(new Error('avn desktop: Electron canceled the request'))
        requestBodies.delete(frame.streamId)
        blockedRequests.delete(frame.streamId)
        discardedRequestBodies.delete(frame.streamId)
        controller.cancel(frame.streamId)
        resumeRequestPipe()
        return
      }
      default:
        frame satisfies never
    }
  }

  requestPipe.on('data', (chunk: string | Buffer) => {
    try {
      for (const frame of decoder.push(Buffer.from(chunk))) handleRequestFrame(frame)
    } catch (error) {
      failTransport(error)
    }
  })
  requestPipe.once('end', () => {
    if (stopping !== undefined) return
    try {
      decoder.finish()
      requestPipe.destroy()
    } catch (error) {
      failTransport(error)
    }
  })
  transportFailure.current = failTransport
  for (const output of [process.stdout, process.stderr]) output.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error
  })
  process.on('message', (message: unknown) => {
    if (!isDesktopHostCommand(message)) {
      send({ type: 'fatal', message: 'avn desktop: invalid Electron IPC command' })
      void stop(1)
      return
    }
    switch (message.type) {
      case 'shutdown':
        void stop()
        return
      case 'activity':
        countHostClientLeases(home).then((held) => {
          const clientLeases = held - (releaseShellLease === undefined ? 0 : 1)
          send({ type: 'activity', runningAgents: controller.runningAgents(), clientLeases })
        }, failTransport)
        return
      case 'proxy':
        // The system-proxy lookup's own listener settles the question this answers.
        return
      case 'suspend':
      case 'resume':
        controller.power(message.type)
        return
      default:
        message satisfies never
    }
  })
  // The launching shell's IPC channel is its lease: quitting or dying closes
  // it. Browser tabs hold no lease, so the Host stops once no client lease
  // remains and checks again at each poll while one does.
  const stopWhenUnleased = async (): Promise<void> => {
    while (stopping === undefined) {
      if (await countHostClientLeases(home) === 0) {
        await stop()
        return
      }
      await delay(CLIENT_LEASE_POLL_MS)
    }
  }
  process.once('disconnect', () => {
    requestPipe.destroy()
    responsePipe.destroy()
    const releasing = releaseShellLease?.() ?? Promise.resolve()
    releaseShellLease = undefined
    releasing.then(stopWhenUnleased).catch((error: unknown) => {
      process.stderr.write(`avn desktop: client lease check failed; stopping: ${error instanceof Error ? error.message : String(error)}\n`)
      void stop(1)
    })
  })
  process.once('SIGTERM', () => { void stop() })
  process.once('SIGINT', () => { void stop() })
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (process.send !== undefined && process.connected) {
      process.send({ type: 'fatal', message } satisfies DesktopHostEvent, () => { process.exit(1) })
    } else {
      process.stderr.write(`avn desktop: ${message}\n`, () => { process.exit(1) })
    }
  })
}
