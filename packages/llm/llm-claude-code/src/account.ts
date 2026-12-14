/**
 * The Claude account the Claude Code CLI is signed in with: install state,
 * on-demand managed install, status, browser or setup-token sign-in, and
 * sign-out through the CLI's own `auth` commands. Without a profile home the
 * CLI stores the sign-in for the operating-system user, as it does in a
 * terminal, so every chat on the route uses it; a per-account profile home
 * keeps one sign-in per Aeven account.
 *
 * @module @aeven/llm-claude-code/account
 */

import { mkdir, readFile, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  query as officialQuery,
  type EffortLevel as SdkEffortLevel,
  type Query,
  type SDKUserMessage,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk'
import { writeFileAtomic } from '@aeven/atomic-write'
import {
  claudeChildEnvironment,
  claudeCodeExecutable,
  claudeSpawnSpec,
  installManagedClaudeCode,
  isManagedClaudeCodeInstalled,
  ManagedClaudeCodeProcess,
  uninstallManagedClaudeCode,
} from '@aeven/subagent-claude-code'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { AsyncQueue } from './queue.ts'

/** What the Claude Code CLI reports about its installation and sign-in. */
export type ClaudeCodeAccountStatus =
  | { readonly status: 'not-installed' }
  | { readonly status: 'installing' }
  | {
    readonly status: 'signed-in'
    /** Account email, when the CLI reports one. */
    readonly email?: string
    /** Claude plan, such as `pro` or `max`, when the CLI reports one. */
    readonly plan?: string
    /** Whether Aeven's managed on-demand CLI binary is installed. */
    readonly managed?: boolean
  }
  | { readonly status: 'signed-out'; readonly managed?: boolean }
  | { readonly status: 'signing-in'; readonly managed?: boolean }
  | { readonly status: 'error'; readonly message: string; readonly managed?: boolean }

/** One effort level Claude Code accepts, such as `high`. */
export type ClaudeCodeEffort = SdkEffortLevel

/** One model the route offers. */
export interface ClaudeCodeModel {
  /** Claude model id or Claude Code alias passed to the CLI. */
  readonly id: string
  /** Name shown in model pickers. */
  readonly name: string
  /** What the model is for, as Claude Code describes it. */
  readonly description?: string
  /** Effort levels Claude Code accepts for the model, in its own order; absent when it lists none. */
  readonly efforts?: readonly ClaudeCodeEffort[]
}

/** Claude Code's alias for its recommended model, which duplicates an explicit entry of its list. */
const CLAUDE_CODE_DEFAULT_ALIAS = 'default'

/** A resolved Claude model id: `claude-<family>-<major>[-<minor>][-<date>][[1m]]`. */
const RESOLVED_MODEL = /^claude-(?<family>[a-z]+)-(?<major>\d+)(?:-(?<minor>\d{1,2}))?(?:-\d{8})?(?<long>\[1m\])?$/u

/**
 * Name one entry of Claude Code's model list with the model and version it resolves to.
 * @param model - the entry's alias, resolved id, display name, and description.
 * @returns `Claude Sonnet 5`, `Claude Opus 5 (1M context)`, or the display name when the resolved id is unrecognised.
 */
export function claudeModel(model: {
  readonly value: string
  readonly resolvedModel?: string
  readonly displayName: string
  readonly description: string
  readonly supportsEffort?: boolean
  readonly supportedEffortLevels?: readonly ClaudeCodeEffort[]
}): ClaudeCodeModel {
  const groups = model.resolvedModel === undefined ? undefined : RESOLVED_MODEL.exec(model.resolvedModel)?.groups
  const family = groups?.['family']
  const versioned = groups === undefined || family === undefined
    ? undefined
    : `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${groups['major'] ?? ''}${groups['minor'] === undefined ? '' : `.${groups['minor']}`}${groups['long'] === undefined && !model.value.endsWith('[1m]') ? '' : ' (1M context)'}`
  const name = versioned ?? model.displayName
  // Claude Code words a description as `<model> · <purpose>`; the name already carries the model.
  const purpose = model.description.split(' · ').slice(1).join(' · ').trim()
  const efforts = model.supportsEffort === false ? [] : model.supportedEffortLevels ?? []
  return {
    id: model.value,
    name,
    ...purpose.length === 0 ? {} : { description: purpose },
    ...efforts.length === 0 ? {} : { efforts: [...efforts] },
  }
}

/** One model with whether the person keeps it in the model picker. */
export interface ClaudeCodeModelView extends ClaudeCodeModel {
  readonly selected: boolean
}

/** One plan-limit window as Claude Code's `/usage` reports it. */
export interface ClaudeCodeUsageWindow {
  /** The window's name as Claude Code words it, such as `Current session`. */
  readonly label: string
  /** Share of the window's limit used, 0–100. */
  readonly usedPercent: number
  /** When the window resets, as Claude Code words it in the local time zone. */
  readonly resets?: string
  /** The same reset time in epoch seconds, when its wording could be read. */
  readonly resetsAt?: number
}

/** The account's usage credits, which keep it working past the plan limits, billed on top of the plan. */
export interface ClaudeCodeCredits {
  /** Whether credits can cover usage now. */
  readonly enabled: boolean
  /** Credits spent this billing period, in `currency` units. */
  readonly used: number
  /** ISO 4217 currency of every amount. */
  readonly currency: string
  /** The period's spend limit, when one is set. */
  readonly limit?: number
  /** Prepaid credits left, when the account holds a balance. */
  readonly balance?: number
  /** Whether the account may buy credits. */
  readonly canPurchase: boolean
}

/** The plan limits and credits Claude Code reports for the signed-in account. */
export interface ClaudeCodeUsage {
  readonly windows: readonly ClaudeCodeUsageWindow[]
  /** Present when the structured reading answered; the text fallback carries none. */
  readonly credits?: ClaudeCodeCredits
  /** Epoch milliseconds of the read. */
  readonly fetchedAt: number
}

/** One window of the structured usage reading. */
interface StructuredWindow {
  readonly utilization?: number | null
  readonly utilization_precise?: number | null
  readonly resets_at?: string | null
}

/** A money amount in the structured reading: an integer in minor units with its exponent. */
interface StructuredMoney {
  readonly amount_minor?: number
  readonly currency?: string
  readonly exponent?: number
}

/** The parts of the SDK's structured usage reading this module reads. */
interface StructuredUsage {
  readonly rate_limits?: {
    readonly five_hour?: StructuredWindow | null
    readonly seven_day?: StructuredWindow | null
    readonly seven_day_opus?: StructuredWindow | null
    readonly seven_day_sonnet?: StructuredWindow | null
    readonly model_scoped?: ReadonlyArray<StructuredWindow & { readonly display_name?: string }> | null
    readonly spend?: {
      readonly used?: StructuredMoney | null
      readonly limit?: StructuredMoney | null
      readonly balance?: StructuredMoney | null
      readonly enabled?: boolean
      readonly can_purchase_credits?: boolean
    } | null
  } | null
}

function amount(money: StructuredMoney | null | undefined): number | undefined {
  if (money?.amount_minor === undefined || !Number.isFinite(money.amount_minor)) return undefined
  return money.amount_minor / 10 ** (money.exponent ?? 2)
}

function structuredWindow(label: string, window: StructuredWindow | null | undefined): ClaudeCodeUsageWindow | undefined {
  // Whole percent, as Claude Code shows it; the precise figure carries float noise such as 66.6 → 33.400000000000006.
  const precise = window?.utilization ?? window?.utilization_precise
  const used = precise === null || precise === undefined ? precise : Math.round(precise)
  if (window === null || window === undefined || used === null || used === undefined) return undefined
  const resetsAt = window.resets_at === null || window.resets_at === undefined ? Number.NaN : Date.parse(window.resets_at)
  return {
    label,
    usedPercent: Math.min(100, Math.max(0, used)),
    ...Number.isNaN(resetsAt) ? {} : { resetsAt: Math.floor(resetsAt / 1000) },
  }
}

/**
 * Project the SDK's structured usage reading onto the card's windows and credits.
 * Window labels match the `/usage` wording so the card localizes them the same way.
 * @param reading - the structured reading.
 * @param fetchedAt - epoch milliseconds of the read.
 * @returns the usage, or `undefined` when the reading carries no plan-limit window
 *   (the CLI reports every window as null before it has read the limits).
 */
export function structuredUsage(reading: StructuredUsage, fetchedAt: number): ClaudeCodeUsage | undefined {
  const limits = reading.rate_limits
  if (limits === null || limits === undefined) return undefined
  const windows = [
    structuredWindow('Current session', limits.five_hour),
    structuredWindow('Current week (all models)', limits.seven_day),
    structuredWindow('Current week (Opus)', limits.seven_day_opus),
    structuredWindow('Current week (Sonnet)', limits.seven_day_sonnet),
    ...(limits.model_scoped ?? []).map(window => structuredWindow(`Current week (${window.display_name ?? 'model'})`, window)),
  ].filter((window): window is ClaudeCodeUsageWindow => window !== undefined)
  if (windows.length === 0) return undefined
  const spend = limits.spend
  const used = amount(spend?.used) ?? 0
  const limit = amount(spend?.limit)
  const balance = amount(spend?.balance)
  const credits: ClaudeCodeCredits | undefined = spend === null || spend === undefined
    ? undefined
    : {
      enabled: spend.enabled === true,
      used,
      currency: spend.used?.currency ?? spend.balance?.currency ?? 'USD',
      ...limit === undefined ? {} : { limit },
      ...balance === undefined ? {} : { balance },
      canPurchase: spend.can_purchase_credits === true,
    }
  return { windows, ...credits === undefined ? {} : { credits }, fetchedAt }
}

/** Upper bound for the output of one `claude auth status` or `/usage` call. */
const STATUS_OUTPUT_MAX_BYTES = 256 * 1024

/** How long a usage reading is served before the CLI is asked again, unless the viewer forces a read. */
const USAGE_TTL_MS = 60_000

/** One `/usage` line: `<window>: <n>% used`, optionally followed by ` · resets <when>`. */
const USAGE_LINE = /^(?<label>[^:]{1,60}):\s+(?<percent>\d{1,3})% used(?:\s+·\s+resets\s+(?<resets>.+))?$/u

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** A reset time as `/usage` words it: `Dec 2 at 4:20am`, `Dec 7 at 11pm`, optionally with a year after the day. */
const RESET_TIME = new RegExp(
  String.raw`^(?<month>[a-z]{3})[a-z]*\s+(?<day>\d{1,2})(?:,\s*(?<year>\d{4}))?`
  + String.raw`\s+at\s+(?<hour>\d{1,2})(?::(?<minute>\d{2}))?\s*(?<half>am|pm)`,
  'iu',
)

/**
 * Read a `/usage` reset time. The CLI words it in this machine's local time
 * zone, so the date is built in that zone; a date without a year that already
 * passed this year belongs to the next.
 * @param text - the wording after `resets`.
 * @param now - the current time.
 * @returns epoch seconds, or `undefined` when the wording is not recognised.
 */
export function parseResetTime(text: string, now: Date = new Date()): number | undefined {
  const groups = RESET_TIME.exec(text.trim())?.groups
  if (groups === undefined) return undefined
  const month = MONTHS.indexOf((groups['month'] ?? '').toLowerCase())
  if (month < 0) return undefined
  const hour12 = Number(groups['hour'])
  const hour = (hour12 % 12) + ((groups['half'] ?? '').toLowerCase() === 'pm' ? 12 : 0)
  const minute = groups['minute'] === undefined ? 0 : Number(groups['minute'])
  const year = groups['year'] === undefined ? now.getFullYear() : Number(groups['year'])
  let date = new Date(year, month, Number(groups['day']), hour, minute)
  if (groups['year'] === undefined && date.getTime() < now.getTime() - 86_400_000) {
    date = new Date(year + 1, month, Number(groups['day']), hour, minute)
  }
  return Number.isNaN(date.getTime()) ? undefined : Math.floor(date.getTime() / 1000)
}

/**
 * Read the plan-limit windows from the text of Claude Code's `/usage` answer.
 * @param text - the command's result text.
 * @returns each line that names a window and its used share, in order.
 */
export function parseUsageText(text: string): ClaudeCodeUsageWindow[] {
  const windows: ClaudeCodeUsageWindow[] = []
  for (const line of text.split('\n')) {
    const match = USAGE_LINE.exec(line.trim())
    if (match?.groups === undefined) continue
    const { label, percent, resets } = match.groups
    if (label === undefined || percent === undefined) continue
    const resetsAt = resets === undefined ? undefined : parseResetTime(resets)
    windows.push({
      label,
      usedPercent: Math.min(100, Number(percent)),
      ...resets === undefined ? {} : { resets },
      ...resetsAt === undefined ? {} : { resetsAt },
    })
  }
  return windows
}

/** The JSON fields `claude auth status --json` prints that this module reads. */
interface CliAuthStatus {
  readonly loggedIn?: unknown
  readonly email?: unknown
  readonly subscriptionType?: unknown
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Reads and changes the Claude Code CLI's sign-in. */
export class ClaudeCodeAccount {
  private installing: Promise<ClaudeCodeAccountStatus> | undefined
  private login: SubprocessHandle | undefined
  private loginFailure: string | undefined
  private discovered: readonly ClaudeCodeModel[] | undefined
  private discovery: Promise<void> | undefined
  private hidden: ReadonlySet<string> = new Set()
  private usageReading: { readonly usage: ClaudeCodeUsage; readonly at: number } | undefined
  private oauthToken: string | undefined

  /**
   * @param spawn - shared subprocess service spawn operation.
   * @param env - explicit entries layered over the inherited child environment.
   * @param graceMs - grace before a CLI's process tree is killed.
   * @param fallbackModels - models offered until the CLI's own list has been read.
   * @param extraModels - models appended to the CLI's list when it does not name them.
   * @param selectionFile - file holding the model ids the person switched off.
   * @param onModelsChanged - called when the offered models, the selection, or the setup token change.
   * @param profileHome - optional isolated config/HOME directory for per-account hosted mode.
   * @param binaryPath - optional explicit path to the `claude` CLI executable.
   */
  constructor(
    private readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle,
    private readonly env: Record<string, string>,
    private readonly graceMs: number,
    private readonly fallbackModels: readonly ClaudeCodeModel[],
    private readonly extraModels: readonly ClaudeCodeModel[],
    private readonly selectionFile: string,
    private readonly onModelsChanged: () => void,
    private readonly profileHome?: string,
    private readonly binaryPath?: string,
  ) {}

  /**
   * Resolve the Claude Code executable: explicit config path first, else standard detection.
   * @returns absolute executable path, or `undefined` when no CLI is installed.
   */
  resolveExecutable(): string | undefined {
    return this.binaryPath ?? claudeCodeExecutable()
  }

  /**
   * Per-account environment entries (config dir + stored setup token) to merge into child sessions.
   * @returns the configured environment plus `CLAUDE_CONFIG_DIR`/`HOME` for a profile home
   *   and `CLAUDE_CODE_OAUTH_TOKEN` for a stored setup token.
   */
  authEnv(): Record<string, string> {
    const out: Record<string, string> = { ...this.env }
    if (this.profileHome !== undefined && this.profileHome.length > 0) {
      out['CLAUDE_CONFIG_DIR'] = this.profileHome
      out['HOME'] = this.profileHome
    }
    if (this.oauthToken !== undefined && this.oauthToken.length > 0) {
      out['CLAUDE_CODE_OAUTH_TOKEN'] = this.oauthToken
    }
    return out
  }

  private tokenFile(): string | undefined {
    return this.profileHome === undefined ? undefined : join(this.profileHome, 'oauth-token.json')
  }

  /**
   * Whether a `claude setup-token` value signs this account's CLIs in, the only sign-in a hosted account has.
   * @returns true once a stored or pasted token is in place.
   */
  holdsSetupToken(): boolean {
    return this.oauthToken !== undefined
  }

  /**
   * Load the stored setup token and selection, then read the CLI's model list once.
   * @returns fulfillment once all settled; failures leave the fallback list in place.
   */
  async start(): Promise<void> {
    await this.load()
    await this.refreshModels()
  }

  /**
   * Load the stored setup token and selection, then report the offered models.
   * @returns fulfillment once both files were read; a missing or unreadable file leaves its default.
   */
  async load(): Promise<void> {
    const tokenPath = this.tokenFile()
    if (tokenPath !== undefined) {
      try {
        const raw = JSON.parse(await readFile(tokenPath, 'utf8')) as { token?: unknown }
        if (typeof raw.token === 'string' && raw.token.trim().length > 0) {
          this.oauthToken = raw.token.trim()
        }
      } catch {
        // No stored setup token yet.
      }
    }
    try {
      const stored = JSON.parse(await readFile(this.selectionFile, 'utf8')) as { off?: unknown }
      if (Array.isArray(stored.off)) this.hidden = new Set(stored.off.filter((id): id is string => typeof id === 'string'))
    } catch {
      // No stored selection yet, or an unreadable one: every model starts selected.
    }
    this.onModelsChanged()
  }

  /**
   * Every model the route offers, with the person's selection.
   * @returns the CLI's list once read, otherwise the configured fallback.
   */
  models(): readonly ClaudeCodeModelView[] {
    return (this.discovered ?? this.fallbackModels).map(model => ({ ...model, selected: !this.hidden.has(model.id) }))
  }

  /**
   * The models the person keeps selected, for the model picker.
   * @returns the selected subset of {@link models}.
   */
  visibleModels(): readonly ClaudeCodeModel[] {
    return this.models().filter(model => model.selected).map(({ selected: _selected, ...model }) => model)
  }

  /**
   * Keep exactly these models in the model picker. A model the CLI lists later starts selected.
   * @param selected - every model id that stays on.
   * @returns the models with the new selection.
   */
  async selectModels(selected: readonly string[]): Promise<readonly ClaudeCodeModelView[]> {
    const on = new Set(selected)
    this.hidden = new Set(this.models().map(model => model.id).filter(id => !on.has(id)))
    await writeFileAtomic(this.selectionFile, `${JSON.stringify({ off: [...this.hidden] }, null, 2)}\n`, { mode: 0o600 })
    this.onModelsChanged()
    return this.models()
  }

  /**
   * Read the CLI's current model list without contacting the model.
   * @returns fulfillment once read; a failure keeps the previous list.
   */
  refreshModels(): Promise<void> {
    return this.discovery ??= this.discoverModels().finally(() => { this.discovery = undefined })
  }

  /**
   * Read the plan limits through Claude Code's `/usage` command, which makes no model call.
   * @param force - ask the CLI even when a recent reading exists.
   * @returns the windows Claude Code reports.
   */
  async usage(force: boolean): Promise<ClaudeCodeUsage> {
    const cached = this.usageReading
    if (!force && cached !== undefined && Date.now() - cached.at < USAGE_TTL_MS) return cached.usage
    const usage = await this.structuredUsageReading() ?? await this.textUsage()
    // A reading without windows is not cached, so the next view asks the CLI again.
    this.usageReading = usage.windows.length === 0 ? undefined : { usage, at: Date.now() }
    return usage
  }

  /**
   * Read usage through the SDK's structured usage method, which reports exact
   * reset times and the credit spend. Anthropic marks the method experimental,
   * so any failure falls back to the `/usage` text.
   * @returns the usage, or `undefined` when the structured reading is unavailable.
   */
  private async structuredUsageReading(): Promise<ClaudeCodeUsage | undefined> {
    try {
      return await this.withControlQuery(async (reader) => {
        const reading = await reader.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }) as StructuredUsage
        return structuredUsage(reading, Date.now())
      })
    } catch {
      // The experimental method changed or the CLI could not answer; the `/usage` text still can.
      return undefined
    }
  }

  /** Read usage from the text of Claude Code's `/usage` command. */
  private async textUsage(): Promise<ClaudeCodeUsage> {
    const executable = this.resolveExecutable()
    if (executable === undefined) throw new Error('Claude Code is not installed with this app.')
    const child = this.spawn(this.spec(
      [executable, '-p', '/usage', '--output-format', 'json'],
      { maxBytes: STATUS_OUTPUT_MAX_BYTES },
    ))
    await child.done
    const output = child.collected.stdout?.readFrom(0).text ?? ''
    let result: { result?: unknown; is_error?: unknown }
    try {
      result = JSON.parse(output) as { result?: unknown; is_error?: unknown }
    } catch {
      throw new Error('Claude Code did not report its usage.')
    }
    if (result.is_error === true || typeof result.result !== 'string') throw new Error('Claude Code did not report its usage.')
    return { windows: parseUsageText(result.result), fetchedAt: Date.now() }
  }

  /**
   * Read the CLI's sign-in without contacting the model.
   * @returns the sign-in state; `signing-in` while a browser sign-in this account started is still open.
   */
  async status(): Promise<ClaudeCodeAccountStatus> {
    if (this.installing !== undefined) return { status: 'installing' }
    const executable = this.resolveExecutable()
    if (executable === undefined) {
      return this.loginFailure === undefined
        ? { status: 'not-installed' }
        : { status: 'error', message: this.loginFailure }
    }
    const managed = this.binaryPath === undefined && isManagedClaudeCodeInstalled()
    if (this.login !== undefined) return { status: 'signing-in', managed }
    const child = this.spawn(this.spec([executable, 'auth', 'status', '--json'], { maxBytes: STATUS_OUTPUT_MAX_BYTES }))
    await child.done
    const output = child.collected.stdout?.readFrom(0).text ?? ''
    let parsed: CliAuthStatus
    try {
      parsed = JSON.parse(output) as CliAuthStatus
    } catch {
      return { status: 'error', message: 'Claude Code did not report its sign-in.', managed }
    }
    if (parsed.loggedIn !== true) {
      return this.loginFailure === undefined ? { status: 'signed-out', managed } : { status: 'error', message: this.loginFailure, managed }
    }
    this.loginFailure = undefined
    if (this.discovered === undefined) void this.refreshModels()
    const email = optionalText(parsed.email)
    const plan = optionalText(parsed.subscriptionType)
    return {
      status: 'signed-in',
      ...email === undefined ? {} : { email },
      ...plan === undefined ? {} : { plan },
      managed,
    }
  }

  /**
   * Download, SHA-512 verify, and install the pinned Claude Code CLI binary into Aeven's managed cache.
   * The install continues in the background; later {@link status} reads report its outcome.
   * @returns `installing` immediately.
   */
  install(): Promise<ClaudeCodeAccountStatus> {
    if (this.installing !== undefined) return Promise.resolve({ status: 'installing' })
    this.loginFailure = undefined
    this.installing = installManagedClaudeCode({
      spawn: this.spawn,
      graceMs: this.graceMs,
    }).then(
      async () => {
        this.installing = undefined
        await this.refreshModels()
        return this.status()
      },
      (error: unknown) => {
        this.installing = undefined
        this.loginFailure = error instanceof Error ? error.message : 'Failed to install Claude Code CLI.'
        return this.status()
      },
    )
    return Promise.resolve({ status: 'installing' })
  }

  /**
   * Remove Aeven's managed Claude Code CLI binary, cancel any sign-in, and clear cached models and usage.
   * @returns the status after removal.
   */
  async uninstall(): Promise<ClaudeCodeAccountStatus> {
    await this.cancel()
    await uninstallManagedClaudeCode()
    this.usageReading = undefined
    this.discovered = undefined
    this.loginFailure = undefined
    this.onModelsChanged()
    return this.status()
  }

  /**
   * Start the CLI's browser sign-in with a Claude subscription. The CLI opens
   * the sign-in page in the default browser and exits once it lands.
   * @returns the state after starting, normally `signing-in`.
   */
  async signIn(): Promise<ClaudeCodeAccountStatus> {
    if (this.login !== undefined) return { status: 'signing-in' }
    const executable = this.resolveExecutable()
    if (executable === undefined) return { status: 'error', message: 'Claude Code is not installed with this app.' }
    if (this.profileHome !== undefined) {
      await mkdir(this.profileHome, { recursive: true })
    }
    this.loginFailure = undefined
    const child = this.spawn(this.spec([executable, 'auth', 'login', '--claudeai'], 'inherit'))
    this.login = child
    void child.done.then(
      (outcome) => {
        if (this.login !== child) return
        this.login = undefined
        if (outcome.exitCode !== 0 && outcome.signal === null) this.loginFailure = 'The Claude sign-in did not finish.'
      },
      () => {
        if (this.login !== child) return
        this.login = undefined
        this.loginFailure = 'Claude Code could not start the sign-in.'
      },
    )
    return this.status()
  }

  /**
   * Stop an open browser sign-in.
   * @returns the state afterwards.
   */
  async cancel(): Promise<ClaudeCodeAccountStatus> {
    const child = this.login
    this.login = undefined
    if (child !== undefined) {
      child.terminate()
      await child.done.catch(() => undefined)
    }
    return this.status()
  }

  /**
   * Sign in on a remote/hosted server using a Claude setup token produced by
   * `claude setup-token` on the person's own machine. Persists the token inside
   * this account's isolated profile directory (mode 0600) and verifies sign-in.
   * @param rawToken - the pasted `CLAUDE_CODE_OAUTH_TOKEN` value.
   * @returns the account status after applying the token.
   */
  async signInWithToken(rawToken: string): Promise<ClaudeCodeAccountStatus> {
    const token = rawToken.trim()
    if (token.length === 0) throw new TypeError('token must be a non-empty string')
    await this.cancel()
    this.loginFailure = undefined
    this.oauthToken = token
    const tokenPath = this.tokenFile()
    if (tokenPath !== undefined && this.profileHome !== undefined) {
      await mkdir(this.profileHome, { recursive: true })
      await writeFileAtomic(tokenPath, JSON.stringify({ token }), { mode: 0o600 })
    }
    const current = await this.status()
    if (current.status === 'signed-in') {
      this.onModelsChanged()
      void this.refreshModels()
    } else {
      this.oauthToken = undefined
      if (tokenPath !== undefined) await unlink(tokenPath).catch(() => undefined)
      this.onModelsChanged()
      this.loginFailure = 'The Claude setup token was not accepted.'
      return this.status()
    }
    return current
  }

  /**
   * Sign the CLI out of its Claude account.
   * @returns the state afterwards.
   */
  async signOut(): Promise<ClaudeCodeAccountStatus> {
    await this.cancel()
    this.oauthToken = undefined
    const tokenPath = this.tokenFile()
    if (tokenPath !== undefined) await unlink(tokenPath).catch(() => undefined)
    this.onModelsChanged()
    const executable = this.resolveExecutable()
    if (executable === undefined) return { status: 'error', message: 'Claude Code is not installed with this app.' }
    await this.spawn(this.spec([executable, 'auth', 'logout'], 'inherit')).done
    this.usageReading = undefined
    return this.status()
  }

  /**
   * Stop an open sign-in when the plugin unloads.
   * @returns fulfillment once its process has exited.
   */
  async dispose(): Promise<void> {
    const child = this.login
    this.login = undefined
    if (child === undefined) return
    child.terminate()
    await child.done.catch(() => undefined)
  }

  private async discoverModels(): Promise<void> {
    try {
      // `default` is Claude Code's pointer to the model it recommends for the plan,
      // which the list already holds under its own alias.
      const listed = (await this.withControlQuery(listing => listing.supportedModels()))
        .filter(model => model.value !== CLAUDE_CODE_DEFAULT_ALIAS)
        .map(claudeModel)
      const names = new Set(listed.map(model => model.id))
      const models = [...listed]
      for (const extra of this.extraModels.filter(model => !names.has(model.id))) {
        // An extra joins its own family, after that family's last listed model,
        // and takes that model's effort levels, since the CLI lists none for it.
        const family = /^claude-([a-z]+)-/u.exec(extra.id)?.[1]
        const at = family === undefined ? -1 : models.findLastIndex(model => model.id.startsWith(`claude-${family}-`) || model.id === family)
        const efforts = at < 0 ? undefined : models[at]?.efforts
        models.splice(at < 0 ? models.length : at + 1, 0, efforts === undefined ? extra : { ...extra, efforts })
      }
      if (models.length === 0) return
      const changed = JSON.stringify(models) !== JSON.stringify(this.discovered)
      this.discovered = models
      if (changed) this.onModelsChanged()
    } catch {
      // A CLI that cannot start or is not signed in keeps the previous list; the next status read retries.
    }
  }

  /**
   * Run one control request against a short-lived CLI that receives no prompt,
   * so it never calls the model, then close it and wait for its process tree to exit.
   * @param request - the control request to send.
   * @returns the request's answer.
   */
  private async withControlQuery<T>(request: (query: Query) => Promise<T>): Promise<T> {
    const prompt = new AsyncQueue<SDKUserMessage>()
    let child: SubprocessHandle | undefined
    const executable = this.resolveExecutable()
    const query = officialQuery({
      prompt,
      options: {
        cwd: homedir(),
        env: claudeChildEnvironment(this.authEnv()),
        persistSession: false,
        settingSources: [],
        ...executable === undefined ? {} : { pathToClaudeCodeExecutable: executable },
        spawnClaudeCodeProcess: (options: SpawnOptions) => {
          child = this.spawn(claudeSpawnSpec(options, this.graceMs))
          return new ManagedClaudeCodeProcess(child)
        },
      },
    })
    try {
      return await request(query)
    } finally {
      prompt.end()
      query.close()
      if (child !== undefined) {
        child.terminate()
        await child.done.catch(() => undefined)
      }
    }
  }

  private spec(argv: readonly string[], stdout: SubprocessSpawnSpec['stdio']['stdout']): SubprocessSpawnSpec {
    return {
      argv,
      cwd: homedir(),
      stdio: { stdin: 'ignore', stdout, stderr: 'inherit' },
      graceMs: this.graceMs,
      env: claudeChildEnvironment(this.authEnv()),
    }
  }
}
