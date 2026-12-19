/**
 * Android files of phone apps on a Host that serves several accounts. The whole build is a command in the jail of the
 * account that asked for it, so no code of an app runs outside it, and its time is the account's. The finished file is
 * taken over into a folder of the Host's own and handed to whoever holds its address, which nobody can guess and which
 * ends after a time. A build is asked for, downloaded and gone: nothing of it is stored for the account or sent to
 * another device, and every page of the app that is open on this Host tells the same state.
 * @module
 */
import { randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderSVG } from 'uqr'
import type { PhoneBuildState } from './phone-builds.ts'

/** The status the build command ends with for an app whose packages are not those installed here. */
export const OTHER_PACKAGES_STATUS = 3

/** How a build command ended. */
export interface ServedBuildOutcome {
  readonly exitCode: number | null
  /** The end of what it printed. */
  readonly output: string
}

/** One app to build. */
export interface ServedPhoneApp {
  /** Names the app among every account's. */
  readonly id: string
  /** The name of its file. */
  readonly name: string
  /** Run the build in the account's jail. */
  readonly build: (signal: AbortSignal) => Promise<ServedBuildOutcome>
  /** Read the file it made, as the account may reach it. */
  readonly read: (signal: AbortSignal) => Promise<Uint8Array>
  /** The address a file of the app is downloaded from. */
  readonly address: (file: string) => string
}

/** A finished file that can be downloaded. */
export interface ServedPhoneFile {
  readonly path: string
  readonly size: number
  readonly name: string
}

/** What {@link ServedPhoneBuilds} needs from its plugin. */
export interface ServedPhoneBuildsOptions {
  /** The Host's own folder for finished files. */
  readonly dir: string
  readonly timeoutMs: number
  readonly downloadMs: number
}

/** What the state is when an app has to be built on the person's own computer. */
export type ServedPhoneBuildState = PhoneBuildState | { readonly state: 'elsewhere' }

/**
 * What went wrong, as a person reads it: the first line that names an error, else the last line of the output.
 * @param output - the end of the command's output.
 * @returns one line; empty for an output that says nothing.
 */
export function servedFailureOf(output: string): string {
  const lines = output.split('\n').map(line => line.trim()).filter(line => line !== '')
  const said = lines.find(line => /^(?:\w*Error|error)\b\s*:/.test(line)) ?? lines.at(-1) ?? ''
  // The bundler puts the error's name before a text that starts with it.
  return said.replace(/^(\w+: )\1/, '$1')
}

/** Builds phone apps in their accounts' jails and holds the finished files until their addresses end. */
export class ServedPhoneBuilds {
  private readonly states = new Map<string, ServedPhoneBuildState>()
  private readonly files = new Map<string, ServedPhoneFile & { readonly app: string; readonly timer: NodeJS.Timeout }>()
  private readonly running = new Set<Promise<void>>()
  private readonly closing = new AbortController()
  private cleared: Promise<void> | undefined

  /** @param options - where files are kept and how long a build and an address last. */
  constructor(private readonly options: ServedPhoneBuildsOptions) {}

  /**
   * How the build of an app stands.
   * @param id - the app's {@link ServedPhoneApp.id}.
   * @returns the state, `none` for an app no build was asked for.
   */
  state(id: string): ServedPhoneBuildState {
    return this.states.get(id) ?? { state: 'none' }
  }

  /**
   * Start a build of an app; one already running goes on. The address of its last file ends.
   * @param app - the app.
   * @returns the state after the start.
   */
  start(app: ServedPhoneApp): ServedPhoneBuildState {
    const building: PhoneBuildState = { state: 'building' }
    if (this.states.get(app.id)?.state === 'building') return building
    for (const [token, file] of this.files) if (file.app === app.id) this.end(token)
    this.states.set(app.id, building)
    const turn = this.make(app)
      .catch((error: unknown): PhoneBuildState => ({ state: 'failed', detail: error instanceof Error ? error.message : String(error) }))
      .then((state) => { this.states.set(app.id, state) })
      .finally(() => { this.running.delete(turn) })
    this.running.add(turn)
    return building
  }

  /**
   * The file an address names.
   * @param token - the address's random part.
   * @returns the file, or undefined once the address has ended.
   */
  file(token: string): ServedPhoneFile | undefined {
    return this.files.get(token)
  }

  /** Stop every build and end every address. */
  async stopAll(): Promise<void> {
    this.closing.abort()
    await Promise.all(this.running)
    for (const token of [...this.files.keys()]) this.end(token)
  }

  private async make(app: ServedPhoneApp): Promise<ServedPhoneBuildState> {
    const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(this.options.timeoutMs)])
    const { exitCode, output } = await app.build(signal)
    if (exitCode === OTHER_PACKAGES_STATUS) return { state: 'elsewhere' }
    if (exitCode !== 0) return { state: 'failed', detail: servedFailureOf(output) }
    const bytes = await app.read(signal)
    // Files of an earlier run of this Host have no address any more.
    this.cleared ??= rm(this.options.dir, { recursive: true, force: true })
    await this.cleared
    await mkdir(this.options.dir, { recursive: true, mode: 0o700 })
    signal.throwIfAborted()
    const token = randomBytes(16).toString('hex')
    const path = join(this.options.dir, `${token}.apk`)
    await writeFile(path, bytes, { mode: 0o600 })
    const timer = setTimeout(() => {
      this.end(token)
      this.states.delete(app.id)
    }, this.options.downloadMs)
    timer.unref()
    this.files.set(token, { app: app.id, path, size: bytes.byteLength, name: app.name, timer })
    const url = app.address(token)
    return { state: 'ready', url, qr: renderSVG(url, { border: 2 }), until: Date.now() + this.options.downloadMs }
  }

  /** End an address; a download already running keeps its open file. */
  private end(token: string): void {
    const file = this.files.get(token)
    if (file === undefined) return
    this.files.delete(token)
    clearTimeout(file.timer)
    void rm(file.path, { force: true })
  }
}
