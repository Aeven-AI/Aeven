/**
 * Claude Code as an LLM route. Each chat that selects one of the route's
 * models drives its own long-lived Claude Code CLI through the official Agent
 * SDK, signed in with the person's own Claude account: Claude Code's prompt,
 * tools, CLAUDE.md, skills, and settings apply, and every Claude API response
 * streams back as one step of the Aeven turn.
 *
 * @module @aeven/llm-claude-code
 */

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { EffortLevel } from '@anthropic-ai/claude-agent-sdk'
import {
  LlmAdapter,
  ReasoningEffortId,
  resolveRetryPolicy,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type ResolvedRetryPolicy,
  type StreamChunk,
} from '@aeven/llm'
import { accountHomePath, avnHomePath } from '@aeven/home-paths'
import type {} from '@aeven/identity-user'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { MAX_TIMER_DELAY_MS } from '@aeven/timeout'
import { ClaudeCodeAccount, type ClaudeCodeModel } from './account.ts'
import { ClaudeCodeRuntime } from './runtime.ts'
import { CLAUDE_CODE_PERMISSION_MODES, type ClaudeCodePermissionMode } from './session.ts'

export type {
  ClaudeCodeAccount,
  ClaudeCodeAccountStatus,
  ClaudeCodeCredits,
  ClaudeCodeModel,
  ClaudeCodeModelView,
  ClaudeCodeUsage,
  ClaudeCodeUsageWindow,
} from './account.ts'

/** Per-account Claude Code registry provided when `accounts: true` (hosted multi-tenant mode). */
export interface ClaudeCodeAccountRegistry {
  /** Whether this Host runs in multi-account hosted mode (setup-token sign-in, read-only binary). */
  readonly hosted: boolean
  /**
   * Return (lazily creating) the Claude Code account manager for `owner`.
   * @param owner - signed-in Aeven account id.
   * @returns the account's manager; repeated calls for one owner return the same instance.
   */
  forAccount(owner: string): ClaudeCodeAccount
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The Claude account the route's CLI is signed in with; present while the
     * route is mounted in single-user mode. Settings reads and changes the sign-in through it.
     */
    claudeCodeAccount: ClaudeCodeAccount
    /**
     * Per-account Claude Code registry; present when `accounts: true` on a
     * multi-account hosted Host.
     */
    claudeCodeAccounts: ClaudeCodeAccountRegistry
  }
}

export const name = 'llm-claude-code'
export const inject = ['llm', 'agents', 'subprocess', 'tools']

/** Route, model list, permission mode, child environment, and process grace. */
export interface Config {
  /** Provider route name. */
  route?: string
  /** Route name shown in model pickers and settings. */
  displayName?: string
  /**
   * Models offered until the CLI's own list has been read, which happens at
   * startup and after sign-in. Claude Code resolves its aliases (`opus`,
   * `sonnet`, `haiku`) to the newest model of each family.
   */
  models?: ClaudeCodeModel[]
  /**
   * Models appended to the CLI's own list when it does not name them, such as
   * a model the CLI resolves but lists only once a staged rollout reaches it.
   */
  extraModels?: ClaudeCodeModel[]
  /** File holding the model ids the person switched off; defaults to `claude-code-model-selection.json` in the Aeven home. */
  modelSelectionFile?: string
  /** Explicit path to the `claude` CLI executable; overrides auto-detection. */
  binaryPath?: string
  /** Optional isolated config/HOME directory for Claude Code credentials and state. */
  profileHome?: string
  /** Keep Claude Code sign-in, model selection, and sessions per signed-in Aeven account. */
  accounts?: boolean
  /** Sandbox accounts root (e.g. `avnHomePath('sandbox', 'accounts')`) where per-account profiles live when jailed. */
  accountsRoot?: string
  /** Confine every account Claude Code call inside `ctx.sandbox` (e.g. `@aeven/sandbox-jail`). */
  sandboxed?: boolean
  /**
   * Permission mode of a chat whose sandbox mode is narrower than full access;
   * a chat with full access runs `bypassPermissions`, and a switch takes effect
   * on the chat's next request. `default` asks
   * through the approval prompt for every action Claude Code's own settings do
   * not already allow; `acceptEdits` also accepts file edits; `auto` lets
   * Claude Code's classifier decide; `plan` only plans; `dontAsk` denies
   * whatever is not pre-approved; `bypassPermissions` skips every check.
   */
  permissionMode?: ClaudeCodePermissionMode
  /**
   * Claude Code permission mode of a chat whose sandbox mode is `workspace-write`, in which the harness's own
   * tools change files of the chat's folder without asking. The values are those of `permissionMode`.
   */
  workspaceWritePermissionMode?: ClaudeCodePermissionMode
  /** Explicit entries layered over the credential-scrubbed inherited environment. */
  env?: Record<string, string>
  /** Grace in milliseconds before a Claude Code process tree is killed. */
  disposeGraceMs?: number
  /** Total-pixel budget of each image sent to Claude Code. */
  requestImagePixelBudget?: number
  /** Encoded-byte target of each image sent to Claude Code, before base64 expansion. */
  requestImageMaxBytes?: number
  /**
   * Characters of the earlier conversation handed to Claude Code when it
   * takes a chat over from another model; the oldest part goes first.
   */
  handoffMaxChars?: number
  /** Characters of each tool call's arguments and each tool result in that handed-over conversation. */
  handoffToolTextMaxChars?: number
  /**
   * Aeven tools never offered to Claude Code: those it has its own tool for
   * (shell, files, search, web, skills, subagents, plan mode, git) and those
   * that serve another model's loop. Every other tool of the chat's request
   * reaches Claude Code as `mcp__aeven__<name>`.
   */
  bridgeExcludedTools?: string[]
}

export const Config: z<Config> = z.object({
  route: z.string().min(1).default('claude-code'),
  displayName: z.string().min(1).default('Claude Code'),
  models: z.array(z.object({
    id: z.string().min(1).required(),
    name: z.string().min(1).required(),
  })).default([
    { id: 'opus', name: 'Claude Opus' },
    { id: 'sonnet', name: 'Claude Sonnet' },
    { id: 'haiku', name: 'Claude Haiku' },
  ]),
  extraModels: z.array(z.object({
    id: z.string().min(1).required(),
    name: z.string().min(1).required(),
    description: z.string(),
  })).default([
    { id: 'claude-fable-5-2[1m]', name: 'Claude Fable 5.2 (1M context)', description: 'Most capable for your hardest and longest-running tasks' },
  ]),
  modelSelectionFile: z.string().min(1),
  binaryPath: z.string().min(1),
  profileHome: z.string().min(1),
  accounts: z.boolean().default(false),
  accountsRoot: z.string().min(1),
  sandboxed: z.boolean().default(false),
  permissionMode: z.union([...CLAUDE_CODE_PERMISSION_MODES]).default('default'),
  workspaceWritePermissionMode: z.union([...CLAUDE_CODE_PERMISSION_MODES]).default('acceptEdits'),
  env: z.dict(z.string()).default({}),
  disposeGraceMs: z.number().default(3_000),
  requestImagePixelBudget: z.number().step(1).min(1).default(2048 * 2048),
  requestImageMaxBytes: z.number().step(1).min(1).default(1024 * 1024),
  handoffMaxChars: z.number().step(1).min(1).default(200_000),
  handoffToolTextMaxChars: z.number().step(1).min(1).default(2_000),
  bridgeExcludedTools: z.array(z.string().min(1)).default([
    'bash', 'read', 'edit', 'write', 'glob', 'grep', 'read_image', 'web_fetch', 'web_search',
    'subagent', 'subagent_fork', 'wait_agent', 'exit_plan_mode', 'job_kill', 'job_list', 'job_output',
    'git_branch', 'git_commit', 'git_diff', 'git_log', 'git_merge', 'git_remote', 'git_status',
    'working_directory', 'create_worktree', 'remove_worktree',
  ]),
})

/**
 * Retrying a request would send the person's message to Claude Code a second
 * time, so the route never retries. This is a property of the transport, not a
 * deployment choice.
 */
const NO_RETRY: ResolvedRetryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'llm-claude-code')

/** Every Claude model reads text and images. */
const CLAUDE_INPUT_MODALITIES = ['text', 'image'] as const

/** Picker names of Claude Code's effort levels. */
const EFFORT_NAMES: Readonly<Record<EffortLevel, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

/** The route's adapter: models the person keeps selected, requests through the runtime. */
class ClaudeCodeAdapter extends LlmAdapter {
  constructor(
    private readonly displayName: string,
    private readonly account: ClaudeCodeAccount,
    private readonly runtime: ClaudeCodeRuntime,
  ) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.displayName }
  }

  override providerRetryPolicy(): ResolvedRetryPolicy {
    return NO_RETRY
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(this.account.visibleModels().map(model => ({
      provider,
      id: model.id,
      name: model.name,
      ...model.description === undefined ? {} : { description: model.description },
      inputModalities: CLAUDE_INPUT_MODALITIES,
    })))
  }

  /**
   * Name the model and, when Claude Code lists effort levels for it, offer
   * those levels with no default, so an unpicked chat runs at Claude Code's own
   * default effort.
   */
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const known = this.account.models().find(entry => entry.id === model)
    const efforts = known?.efforts ?? []
    return Promise.resolve({
      provider,
      id: model,
      name: known?.name ?? model,
      ...known?.description === undefined ? {} : { description: known.description },
      inputModalities: CLAUDE_INPUT_MODALITIES,
      ...efforts.length === 0
        ? {}
        : { reasoning: { efforts: efforts.map(id => ({ id: ReasoningEffortId(id), name: EFFORT_NAMES[id] })) } },
    })
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.runtime.stream(options)
  }
}

/**
 * Register the Claude Code route.
 * @param ctx - context carrying the LLM, agent, subprocess, and tool services.
 * @param config - route, models, permission mode, environment, and process grace.
 */
export function apply(ctx: Context, config: Config): void {
  const disposeGraceMs = config.disposeGraceMs as number
  if (!(disposeGraceMs > 0) || disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`llm-claude-code: disposeGraceMs must be positive and no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  const models = config.models as ClaudeCodeModel[]
  if (models.length === 0) throw new Error('llm-claude-code: models must name at least one model')
  const route = config.route as string
  const env = config.env as Record<string, string>
  const notifyModelsChanged = (): void => {
    try {
      ctx.emit('llm/adapters-updated')
    } catch (error: unknown) {
      ctx.logger.warn('llm-claude-code: an llm/adapters-updated listener failed: %o', error)
    }
  }

  // Sandboxed, the account's own `claude` calls (auth status, usage, model reads) run in the account's jail like its
  // chats, as the sandbox user that owns the profile; the jail clears the environment, so the sign-in variables
  // travel through `env`.
  const accountSpawn = (owner: string | undefined, profileHome: string | undefined) => (spec: SubprocessSpawnSpec): SubprocessHandle => {
    if (config.sandboxed !== true || profileHome === undefined) return ctx.subprocess.spawn(spec)
    const sandbox = ctx.get('sandbox')
    if (sandbox === undefined) throw new Error('llm-claude-code: sandboxed mode requires the sandbox service, which is not mounted')
    mkdirSync(profileHome, { recursive: true })
    const signIn = ['CLAUDE_CONFIG_DIR', 'HOME', 'CLAUDE_CODE_OAUTH_TOKEN']
      .flatMap(key => spec.env?.[key] === undefined || spec.env[key] === '' ? [] : [`${key}=${spec.env[key]}`])
    const confined = sandbox.confine(['/usr/bin/env', ...signIn, ...spec.argv], {
      mode: 'workspace-write',
      workspaceRoot: profileHome,
      ...owner === undefined ? {} : { account: owner },
    })
    return ctx.subprocess.spawn({ ...spec, argv: confined.argv, cwd: profileHome })
  }

  const createPair = (
    owner: string | undefined,
    profileHome: string | undefined,
    selectionFile: string,
    onModelsChanged: () => void,
  ): { readonly account: ClaudeCodeAccount; readonly runtime: ClaudeCodeRuntime; readonly adapter: ClaudeCodeAdapter } => {
    const account = new ClaudeCodeAccount(
      accountSpawn(owner, profileHome),
      env,
      disposeGraceMs,
      models,
      config.extraModels as ClaudeCodeModel[],
      selectionFile,
      onModelsChanged,
      profileHome,
      config.binaryPath,
    )
    const runtime = new ClaudeCodeRuntime(ctx, {
      route,
      ...owner === undefined ? {} : { account: owner },
      ...config.binaryPath === undefined ? {} : { binaryPath: config.binaryPath },
      ...profileHome === undefined ? {} : { profileHome },
      authEnv: () => account.authEnv(),
      ...config.sandboxed === true ? { sandboxed: true } : {},
      permissionMode: config.permissionMode as ClaudeCodePermissionMode,
      workspaceWritePermissionMode: config.workspaceWritePermissionMode as ClaudeCodePermissionMode,
      env,
      disposeGraceMs,
      imagePolicy: {
        maxPixels: config.requestImagePixelBudget as number,
        maxBytes: config.requestImageMaxBytes as number,
      },
      handoff: {
        maxChars: config.handoffMaxChars as number,
        toolTextMaxChars: config.handoffToolTextMaxChars as number,
      },
      bridgeExcludedTools: config.bridgeExcludedTools as string[],
    })
    const adapter = new ClaudeCodeAdapter(config.displayName as string, account, runtime)
    return { account, runtime, adapter }
  }

  if (config.accounts === true) {
    interface AccountEntry {
      readonly account: ClaudeCodeAccount
      readonly runtime: ClaudeCodeRuntime
      /** Settles once the stored setup token and selection were read. */
      readonly loaded: Promise<void>
      readonly release: () => void
    }
    const entries = new Map<string, AccountEntry>()
    const forAccount = (owner: string): AccountEntry => {
      let entry = entries.get(owner)
      if (entry === undefined) {
        const profileHome = config.accountsRoot === undefined
          ? accountHomePath(owner, 'claude-code')
          : join(config.accountsRoot, owner, '.aeven-cli', 'claude')
        const selectionFile = join(accountHomePath(owner, 'subscriptions'), 'claude-code-model-selection.json')
        // The route serves an account only while a setup token signs it in, so a signed-out account's Claude chat
        // goes to a desktop of the account that publishes the route instead of failing here.
        let registration: (() => void) | undefined
        let syncRoute = (): void => undefined
        const { account, runtime, adapter } = createPair(owner, profileHome, selectionFile, () => {
          syncRoute()
          notifyModelsChanged()
        })
        syncRoute = () => {
          if (account.holdsSetupToken()) {
            registration ??= ctx.llm.registerAdapter([route], adapter, owner)
          } else if (registration !== undefined) {
            registration()
            registration = undefined
          }
        }
        const release = (): void => {
          registration?.()
          registration = undefined
        }
        const loaded = account.load()
        void loaded.then(() => account.refreshModels())
        entry = { account, runtime, loaded, release }
        entries.set(owner, entry)
      }
      return entry
    }
    const currentAccount = (): string | undefined =>
      ctx.get('agents')?.currentInitiator()?.session.actor() ?? ctx.get('identityUsers')?.actingUser()?.id
    ctx.llm.registerAccountSource(currentAccount, owner => forAccount(owner).loaded)
    const registry: ClaudeCodeAccountRegistry = {
      hosted: true,
      forAccount: owner => forAccount(owner).account,
    }
    ctx.effect(() => ctx.provide('claudeCodeAccounts', registry), 'llm-claude-code.accounts-service')
    ctx.on('agent/disposed', ({ agent }) => {
      for (const entry of entries.values()) void entry.runtime.disposeChat(agent.id)
    })
    ctx.effect(() => () => Promise.all([...entries.values()].map(async (entry) => {
      entry.release()
      await entry.runtime.disposeAll()
      await entry.account.dispose()
    })).then(() => { entries.clear() }), 'llm-claude-code.accounts')
    return
  }

  const { account, runtime, adapter } = createPair(
    undefined,
    config.profileHome,
    config.modelSelectionFile ?? avnHomePath('claude-code-model-selection.json'),
    notifyModelsChanged,
  )
  ctx.effect(() => () => runtime.disposeAll(), 'llm-claude-code.sessions')
  ctx.effect(() => () => account.dispose(), 'llm-claude-code.account')
  ctx.effect(() => ctx.provide('claudeCodeAccount', account), 'llm-claude-code.account-service')
  ctx.on('agent/disposed', ({ agent }) => { void runtime.disposeChat(agent.id) })
  ctx.llm.registerAdapter([route], adapter)
  void account.start()
}
