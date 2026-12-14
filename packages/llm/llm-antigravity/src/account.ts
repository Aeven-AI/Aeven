/**
 * The Google account and optional CLI runtime behind `@aeven/llm-antigravity`:
 * binary detection/installation, browser or code-paste sign-in, sign-out,
 * dynamic model discovery, model selection persistence, and quota usage reads.
 *
 * @module @aeven/llm-antigravity/account
 */

import { mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { writeFileAtomic } from '@aeven/atomic-write'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import type { AntigravityEffort } from './acp-client.ts'
import {
  antigravityChildEnvironment,
  type AntigravityInstallProgress,
  type AntigravityRuntimeInstaller,
  type DetectedAntigravityBinary,
} from './runtime-installer.ts'

/** What the Antigravity CLI reports about its installation and sign-in state. */
export type AntigravityAccountStatus =
  | { readonly status: 'not-installed' }
  | {
    readonly status: 'installing'
    readonly progress: AntigravityInstallProgress
  }
  | {
    readonly status: 'signed-in'
    readonly email?: string
    readonly authMethod?: string
    readonly version?: string
    readonly managed: boolean
    readonly updateAvailable?: string
  }
  | {
    readonly status: 'signed-out'
    readonly version?: string
    readonly managed: boolean
    readonly updateAvailable?: string
  }
  | {
    readonly status: 'signing-in'
    /** Present when `--no-browser` sign-in is active so a remote/Web client can open the URL and paste the code. */
    readonly authUrl?: string
    readonly version?: string
    readonly managed: boolean
  }
  | {
    readonly status: 'error'
    readonly message: string
    readonly installed: boolean
    readonly version?: string
    readonly managed?: boolean
  }

/** One model discovered from the authenticated Antigravity account. */
export interface AntigravityModel {
  /** Base model id accepted by `agy acp` (`model` config option). */
  readonly id: string
  /** Human-readable name shown in model pickers. */
  readonly name: string
  /** Optional model description. */
  readonly description?: string
  /** Effort levels accepted for this model, in display order. */
  readonly efforts?: readonly AntigravityEffort[]
}

/** One model with whether the user keeps it visible in the model picker. */
export interface AntigravityModelView extends AntigravityModel {
  readonly selected: boolean
}

/** One quota window reported by `agy usage --json`. */
export interface AntigravityUsageWindow {
  /** Window label, such as `Gemini Models · Weekly` or `Gemini Models · 5h`. */
  readonly label: string
  /** Share of the window's limit used, 0–100. */
  readonly usedPercent: number
  /** Reset timestamp in epoch seconds, when reported. */
  readonly resetsAt?: number
}

/** Quota usage reading from `agy usage --json`. */
export interface AntigravityUsage {
  readonly windows: readonly AntigravityUsageWindow[]
  /** Epoch milliseconds of the read. */
  readonly fetchedAt: number
}

const OUTPUT_MAX_BYTES = 256 * 1024
const USAGE_TTL_MS = 60_000
const EFFORT_ORDER: readonly AntigravityEffort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_SUFFIX = /^(?<base>.+)-(?<effort>none|low|medium|high|xhigh|max)$/u
const EFFORT_LABEL_SUFFIX = /\s+\((?:None|Low|Medium|High|XHigh|Extra|Max)\)$/u
const SIGNED_IN_LINE = /Signed in as\s+(?<email>\S+)(?:\s+\((?<method>[^)]+)\))?/iu
const OAUTH_URL = /https:\/\/accounts\.google\.com\/o\/oauth2\/auth\S+/u

/**
 * Strip ANSI escape sequences and spinner carriage-return prefixes from CLI output.
 * @param raw - raw stdout text.
 * @returns cleaned lines.
 */
function cleanCliLines(raw: string): string[] {
  const noAnsi = raw.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, '')
  return noAnsi
    .split('\n')
    .map(line => (line.includes('\r') ? line.slice(line.lastIndexOf('\r') + 1) : line).trim())
    .filter(line => line.length > 0)
}

/**
 * Parse `agy models` stdout into grouped base models with their supported effort levels.
 * @param stdout - raw stdout of `agy models`.
 * @returns deduplicated models in the order Antigravity lists them.
 */
export function parseAntigravityModels(stdout: string): AntigravityModel[] {
  const byId = new Map<string, { name: string; efforts: Set<AntigravityEffort> }>()
  for (const line of cleanCliLines(stdout)) {
    const match = /^(?<id>[a-z0-9._-]+)\s+(?<label>.+)$/iu.exec(line)
    if (match?.groups === undefined) continue
    const rawId = match.groups['id']
    const rawLabel = match.groups['label']?.trim()
    if (rawId === undefined || rawLabel === undefined || rawLabel.length === 0) continue

    const effortMatch = EFFORT_SUFFIX.exec(rawId)
    const baseId = effortMatch?.groups?.['base'] ?? rawId
    const effort = effortMatch?.groups?.['effort'] as AntigravityEffort | undefined
    const baseName = effort === undefined ? rawLabel : rawLabel.replace(EFFORT_LABEL_SUFFIX, '').trim()

    let entry = byId.get(baseId)
    if (entry === undefined) {
      entry = { name: baseName.length > 0 ? baseName : rawLabel, efforts: new Set() }
      byId.set(baseId, entry)
    }
    if (effort !== undefined) entry.efforts.add(effort)
  }

  return [...byId.entries()].map(([id, entry]) => {
    const efforts = EFFORT_ORDER.filter(level => entry.efforts.has(level))
    return {
      id,
      name: entry.name,
      ...efforts.length === 0 ? {} : { efforts },
    }
  })
}

interface RawUsageBucket {
  readonly name?: unknown
  readonly window?: unknown
  readonly remaining_fraction?: unknown
  readonly reset_time?: unknown
}

interface RawUsageGroup {
  readonly name?: unknown
  readonly buckets?: readonly RawUsageBucket[]
}

/**
 * Parse `agy usage --json` stdout into usage windows.
 * @param stdout - raw stdout of `agy usage --json`.
 * @param fetchedAt - epoch milliseconds of the read.
 * @returns structured usage reading.
 * @throws {Error} when the JSON payload is invalid or lacks quota groups.
 */
export function parseAntigravityUsageJson(stdout: string, fetchedAt: number): AntigravityUsage {
  const parsed = JSON.parse(stdout) as {
    status?: unknown
    command?: {
      data?: {
        groups?: readonly RawUsageGroup[]
      }
    }
  }
  const rawGroups: unknown = parsed.command?.data?.groups
  if (!Array.isArray(rawGroups)) {
    throw new Error('Antigravity CLI did not return structured usage data.')
  }
  const groups = rawGroups as readonly RawUsageGroup[]
  const windows: AntigravityUsageWindow[] = []
  for (const group of groups) {
    const groupName = typeof group.name === 'string' && group.name.length > 0 ? group.name : 'Antigravity'
    for (const bucket of group.buckets ?? []) {
      const remaining = typeof bucket.remaining_fraction === 'number' && Number.isFinite(bucket.remaining_fraction)
        ? bucket.remaining_fraction
        : undefined
      if (remaining === undefined) continue
      const windowTag = bucket.window === '5h'
        ? '5-hour'
        : bucket.window === 'weekly'
          ? 'Weekly'
          : typeof bucket.name === 'string' && bucket.name.length > 0 ? bucket.name : 'Limit'
      const resetsAtMs = typeof bucket.reset_time === 'string' && bucket.reset_time.length > 0
        ? Date.parse(bucket.reset_time)
        : Number.NaN
      windows.push({
        label: `${groupName} · ${windowTag}`,
        usedPercent: Math.min(100, Math.max(0, Math.round((1 - remaining) * 100))),
        ...Number.isNaN(resetsAtMs) ? {} : { resetsAt: Math.floor(resetsAtMs / 1000) },
      })
    }
  }
  return { windows, fetchedAt }
}

/**
 * Parse `agy login --status` stdout for email and auth method.
 * @param stdout - raw stdout of `agy login --status`.
 * @returns parsed account details.
 */
export function parseLoginStatus(stdout: string): { readonly email?: string; readonly authMethod?: string } {
  const match = SIGNED_IN_LINE.exec(stdout)
  const email = match?.groups?.['email']
  const authMethod = match?.groups?.['method']
  return {
    ...email === undefined ? {} : { email },
    ...authMethod === undefined ? {} : { authMethod },
  }
}

/** Manages the Antigravity CLI installation, sign-in, dynamic models, and usage readings. */
export class AntigravityAccount {
  private detected: DetectedAntigravityBinary | undefined
  private installing: {
    readonly promise: Promise<AntigravityAccountStatus>
    progress: AntigravityInstallProgress
  } | undefined
  private login: {
    readonly child: SubprocessHandle
    authUrl?: string
  } | undefined
  private loginFailure: string | undefined
  private discovered: readonly AntigravityModel[] | undefined
  private discovery: Promise<void> | undefined
  private hidden: ReadonlySet<string> = new Set()
  private usageReading: { readonly usage: AntigravityUsage; readonly at: number } | undefined
  private updateAvailable: string | undefined

  constructor(
    private readonly installer: AntigravityRuntimeInstaller,
    private readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle,
    private readonly env: Readonly<Record<string, string>>,
    private readonly profileHome: string | undefined,
    private readonly graceMs: number,
    private readonly selectionFile: string,
    private readonly onModelsChanged: () => void,
  ) {}

  /**
   * Load persisted model selection and detect any existing CLI without downloading anything.
   * If a CLI is already installed and signed in, refreshes its model list.
   */
  async start(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.selectionFile, 'utf8')) as { off?: unknown }
      if (Array.isArray(stored.off)) {
        this.hidden = new Set(stored.off.filter((id): id is string => typeof id === 'string'))
      }
    } catch {
      // No stored selection yet, or unreadable file: every discovered model starts selected.
    }
    this.detected = await this.installer.detect()
    if (this.detected !== undefined) {
      await this.refreshModels()
    }
  }

  /**
   * Resolve the detected `agy` binary, detecting it on first use.
   * @returns absolute binary path, or `undefined` when the CLI is not installed.
   */
  async resolveBinaryPath(): Promise<string | undefined> {
    if (this.detected === undefined) this.detected = await this.installer.detect()
    return this.detected?.path
  }

  /**
   * All models discovered from the authenticated account, with selection state.
   * @returns discovered models in CLI order; empty before the first successful discovery.
   */
  models(): readonly AntigravityModelView[] {
    return (this.discovered ?? []).map(model => ({ ...model, selected: !this.hidden.has(model.id) }))
  }

  /**
   * Selected models exposed to Aeven's model picker.
   * @returns discovered models the person has not switched off.
   */
  visibleModels(): readonly AntigravityModel[] {
    return this.models().filter(model => model.selected).map(({ selected: _selected, ...model }) => model)
  }

  /* jscpd:ignore-start -- parallel to llm-claude-code:
     sibling agent-CLI providers keep symmetric model-selection and usage-cache shapes. */
  /**
   * Persist which discovered model ids stay visible in the model picker and notify `onModelsChanged`.
   * @param selected - ids to keep visible; every other discovered id is stored as switched off.
   * @returns the models with their updated selection state.
   */
  async selectModels(selected: readonly string[]): Promise<readonly AntigravityModelView[]> {
    const on = new Set(selected)
    this.hidden = new Set(this.models().map(model => model.id).filter(id => !on.has(id)))
    await writeFileAtomic(this.selectionFile, `${JSON.stringify({ off: [...this.hidden] }, null, 2)}\n`, { mode: 0o600 })
    this.onModelsChanged()
    return this.models()
  }

  /** Discover available models dynamically from the authenticated CLI. */
  refreshModels(): Promise<void> {
    return this.discovery ??= this.discoverModels().finally(() => { this.discovery = undefined })
  }

  /**
   * Read quota usage from `agy usage --json`; a non-empty reading is cached for 60 s.
   * @param force - bypass the cached reading.
   * @returns the current usage reading.
   * @throws {Error} when the CLI is not installed, exits non-zero, or prints no usage.
   */
  async usage(force: boolean): Promise<AntigravityUsage> {
    const cached = this.usageReading
    if (!force && cached !== undefined && Date.now() - cached.at < USAGE_TTL_MS) return cached.usage
    /* jscpd:ignore-end */
    const binary = await this.resolveBinaryPath()
    if (binary === undefined) throw new Error('Antigravity CLI is not installed.')
    const child = this.spawn(this.spec([binary, 'usage', '--json'], { maxBytes: OUTPUT_MAX_BYTES }))
    const outcome = await child.done
    const output = child.collected.stdout?.readFrom(0).text ?? ''
    if (outcome.exitCode !== 0 || output.trim().length === 0) {
      throw new Error('Antigravity CLI did not report quota usage.')
    }
    const usage = parseAntigravityUsageJson(output, Date.now())
    this.usageReading = usage.windows.length === 0 ? undefined : { usage, at: Date.now() }
    return usage
  }

  /**
   * Read the current installation and sign-in status without contacting any model.
   * @returns the install, sign-in, or error state; a signed-in read also triggers the first model discovery.
   */
  async status(): Promise<AntigravityAccountStatus> {
    if (this.installing !== undefined) {
      return { status: 'installing', progress: this.installing.progress }
    }
    const binary = this.detected ?? await this.installer.detect()
    this.detected = binary
    if (binary === undefined) {
      return this.loginFailure === undefined
        ? { status: 'not-installed' }
        : { status: 'error', message: this.loginFailure, installed: false }
    }
    if (this.login !== undefined) {
      return {
        status: 'signing-in',
        ...this.login.authUrl === undefined ? {} : { authUrl: this.login.authUrl },
        ...binary.version === undefined ? {} : { version: binary.version },
        managed: binary.managed,
      }
    }
    const child = this.spawn(this.spec([binary.path, 'login', '--status'], { maxBytes: 16_384 }))
    const outcome = await child.done
    const output = child.collected.stdout?.readFrom(0).text ?? ''
    if (outcome.exitCode !== 0) {
      if (this.loginFailure !== undefined) {
        return {
          status: 'error',
          message: this.loginFailure,
          installed: true,
          ...binary.version === undefined ? {} : { version: binary.version },
          managed: binary.managed,
        }
      }
      return {
        status: 'signed-out',
        ...binary.version === undefined ? {} : { version: binary.version },
        managed: binary.managed,
        ...this.updateAvailable === undefined ? {} : { updateAvailable: this.updateAvailable },
      }
    }
    this.loginFailure = undefined
    if (this.discovered === undefined) await this.refreshModels()
    const info = parseLoginStatus(output)
    return {
      status: 'signed-in',
      ...info.email === undefined ? {} : { email: info.email },
      ...info.authMethod === undefined ? {} : { authMethod: info.authMethod },
      ...binary.version === undefined ? {} : { version: binary.version },
      managed: binary.managed,
      ...this.updateAvailable === undefined ? {} : { updateAvailable: this.updateAvailable },
    }
  }

  /**
   * Download, verify, and install (or update) the official `agy` binary into Aeven's managed directory.
   * The install continues in the background; later {@link status} reads report its progress and outcome.
   * @returns `installing` with the current progress immediately.
   */
  install(): Promise<AntigravityAccountStatus> {
    if (this.installing !== undefined) return Promise.resolve({ status: 'installing', progress: this.installing.progress })
    this.loginFailure = undefined
    const state: { promise: Promise<AntigravityAccountStatus>; progress: AntigravityInstallProgress } = {
      progress: { phase: 'manifest', downloadedBytes: 0 },
      promise: Promise.resolve({ status: 'not-installed' }),
    }
    state.promise = this.installer.install((progress) => {
      state.progress = progress
    }).then(
      async (binary) => {
        this.detected = binary
        this.updateAvailable = undefined
        this.installing = undefined
        await this.refreshModels()
        return this.status()
      },
      (error: unknown) => {
        this.installing = undefined
        this.loginFailure = error instanceof Error ? error.message : 'Failed to install Antigravity CLI.'
        return this.status()
      },
    )
    this.installing = state
    return Promise.resolve({ status: 'installing', progress: state.progress })
  }

  /**
   * Cancel any sign-in, remove Aeven's managed `agy` binary, and clear cached models and usage.
   * @returns the status after removal; a CLI installed outside Aeven still reports as installed.
   */
  async uninstall(): Promise<AntigravityAccountStatus> {
    await this.cancel()
    await this.installer.uninstall()
    this.detected = await this.installer.detect()
    this.discovered = undefined
    this.usageReading = undefined
    this.updateAvailable = undefined
    this.loginFailure = undefined
    this.onModelsChanged()
    return this.status()
  }

  /**
   * Start Google sign-in via `agy login`.
   * When `noBrowser` is true, runs `agy login --no-browser` and captures the OAuth URL so a browser/Web UI
   * can open it and complete sign-in via {@link submitCode}.
   * @param noBrowser - capture the OAuth URL instead of opening the local browser.
   * @returns the status after starting, normally `signing-in`; waits up to 3 s for the OAuth URL in `noBrowser` mode.
   */
  async signIn(noBrowser: boolean = false): Promise<AntigravityAccountStatus> {
    if (this.login !== undefined) return this.status()
    const binary = this.detected ?? await this.installer.detect()
    this.detected = binary
    if (binary === undefined) return { status: 'not-installed' }
    this.loginFailure = undefined

    if (this.profileHome !== undefined) {
      await mkdir(this.profileHome, { recursive: true })
    }
    const argv = noBrowser ? [binary.path, 'login', '--no-browser'] : [binary.path, 'login']
    const child = this.spawn({
      argv,
      cwd: homedir(),
      stdio: noBrowser
        ? { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 16_384 } }
        : { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' },
      graceMs: this.graceMs,
      env: antigravityChildEnvironment(this.env, this.profileHome),
    })

    const entry: { readonly child: SubprocessHandle; authUrl?: string } = { child }
    this.login = entry

    let urlReady: Promise<void> | undefined
    if (noBrowser && child.stdout !== undefined) {
      const deferred = Promise.withResolvers<void>()
      urlReady = deferred.promise
      let buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk
        const match = OAUTH_URL.exec(buffer)
        if (match !== null && entry.authUrl === undefined) {
          entry.authUrl = match[0]
          deferred.resolve()
        }
      })
      // Avoid hanging indefinitely if CLI exits before printing a URL.
      void child.done.finally(() => { deferred.resolve() })
    }

    void child.done.then(
      (outcome) => {
        if (this.login?.child !== child) return
        this.login = undefined
        if (outcome.exitCode === 0) {
          void this.refreshModels()
        } else if (outcome.signal === null) {
          this.loginFailure = 'The Google sign-in for Antigravity did not finish.'
        }
      },
      () => {
        if (this.login?.child !== child) return
        this.login = undefined
        this.loginFailure = 'Antigravity CLI could not start sign-in.'
      },
    )

    if (urlReady !== undefined) {
      await Promise.race([urlReady, new Promise<void>(resolve => setTimeout(resolve, 3_000))])
    }
    return this.status()
  }

  /**
   * Deliver the pasted authorization code (or full callback URL) to an active `--no-browser` login and wait for it to exit.
   * @param code - authorization code or callback URL; surrounding whitespace is trimmed.
   * @returns the status after the login process exits.
   * @throws {Error} when no `--no-browser` login is waiting or the code is empty.
   */
  async submitCode(code: string): Promise<AntigravityAccountStatus> {
    const active = this.login
    if (active === undefined || active.child.stdin === undefined || active.child.stdin.destroyed) {
      throw new Error('No Antigravity code sign-in is waiting for input.')
    }
    const trimmed = code.trim()
    if (trimmed.length === 0) throw new Error('Authorization code cannot be empty.')
    active.child.stdin.write(`${trimmed}\n`)
    await active.child.done.catch(() => undefined)
    return this.status()
  }

  /**
   * Cancel an in-progress sign-in by terminating its login process.
   * @returns the status after cancellation.
   */
  async cancel(): Promise<AntigravityAccountStatus> {
    const active = this.login
    this.login = undefined
    if (active !== undefined) {
      active.child.terminate()
      await active.child.done.catch(() => undefined)
    }
    return this.status()
  }

  /**
   * Cancel any sign-in, run `agy logout`, and clear cached usage and models.
   * @returns the status after sign-out.
   */
  async signOut(): Promise<AntigravityAccountStatus> {
    await this.cancel()
    const binary = this.detected ?? await this.installer.detect()
    if (binary === undefined) return { status: 'not-installed' }
    await this.spawn(this.spec([binary.path, 'logout'], { maxBytes: 4096 })).done
    this.usageReading = undefined
    this.discovered = undefined
    this.onModelsChanged()
    return this.status()
  }

  /** Stop any open sign-in process when the plugin unloads. */
  async dispose(): Promise<void> {
    const active = this.login
    this.login = undefined
    if (active === undefined) return
    active.child.terminate()
    await active.child.done.catch(() => undefined)
  }

  private async discoverModels(): Promise<void> {
    try {
      const binary = await this.resolveBinaryPath()
      if (binary === undefined) return
      const child = this.spawn(this.spec([binary, 'models'], { maxBytes: OUTPUT_MAX_BYTES }))
      const outcome = await child.done
      if (outcome.exitCode !== 0) return
      const output = child.collected.stdout?.readFrom(0).text ?? ''
      const models = parseAntigravityModels(output)
      if (models.length === 0) return
      const changed = JSON.stringify(models) !== JSON.stringify(this.discovered)
      this.discovered = models
      if (changed) this.onModelsChanged()
    } catch {
      // Unauthenticated or unavailable CLI keeps the previous list; the next status read retries.
    }
  }

  private spec(argv: readonly string[], stdout: SubprocessSpawnSpec['stdio']['stdout']): SubprocessSpawnSpec {
    return {
      argv,
      cwd: homedir(),
      stdio: { stdin: 'ignore', stdout, stderr: { maxBytes: 16_384 } },
      graceMs: this.graceMs,
      env: antigravityChildEnvironment(this.env, this.profileHome),
    }
  }
}
