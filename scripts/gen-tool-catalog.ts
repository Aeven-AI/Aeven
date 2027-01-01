/**
 * Generate `docs/tool-catalog.md` from schemas collected by booting each tool
 * plugin. Runtime registration is the source of truth for computed schemas;
 * the manifest is checked against every on-disk `tool-*` package. `--check`
 * verifies the committed artifact. Rationale and ownership live in
 * `.agents/notes/implemented/process/2026-07-02-tool-schema-catalog.md`.
 */

import { globSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@aeven/llm'
import type { ToolSchema } from '@aeven/llm'
import AgentRegistry, { agentEvents } from '@aeven/agent'
import type { Agent } from '@aeven/agent'
import { createScope } from '@aeven/scope'
import SessionStore, { SessionId, type Session } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import SqliteSessionQueryEngine from '@aeven/session-query-sqlite'
import GoalService from '@aeven/goal'
import SystemPrompt from '@aeven/system-prompt'
import ToolRuntime, { type Config as ToolsConfig } from '@aeven/tools'
import LocalBashExecutor from '@aeven/bash-local'
import * as BashEnvPlugin from '@aeven/shell-env'
import { PwshLocalExecutor } from '@aeven/pwsh-local'
import LocalSubprocessRuntime from '@aeven/subprocess-local'
import LocalFileSystem from '@aeven/fs-local'
import { AttachmentStore } from '@aeven/attachment'
import type { ImageAttachmentLimits, ImageAttachmentRef, SaveImageAttachment, StoredImageAttachment } from '@aeven/attachment'
import UserQuestionService from '@aeven/user-questions'
import PlanModeController from '@aeven/plan-mode'
import WebRuntime from '@aeven/web'
import * as WebSearchExa from '@aeven/web-search-exa'
import * as WebFetchLocal from '@aeven/web-fetch-http'
import SubagentRuntime from '@aeven/subagent'
import type { SubagentProvider } from '@aeven/subagent'
import * as ToolSubagentControl from '@aeven/tool-subagent-control'
import * as ToolSubagentListAgents from '@aeven/tool-subagent-control/list-agents'
import SkillRegistry from '@aeven/skill'
import * as SkillFileSystem from '@aeven/skill-filesystem'
import LocalJobRegistry from '@aeven/jobs-local'
import * as ToolAskUser from '@aeven/tool-ask-user'
import * as ToolBash from '@aeven/tool-bash'
import * as ToolPwsh from '@aeven/tool-pwsh'
import * as ToolBashPersistent from '@aeven/tool-bash-persistent'
import * as ToolPwshPersistent from '@aeven/tool-pwsh-persistent'
import CordisHostRunner from '@aeven/cordis-host-runner'
import * as ToolCordis from '@aeven/tool-cordis'
import * as ToolFs from '@aeven/tool-fs'
import * as ToolFsSearch from '@aeven/tool-fs-search'
import * as ToolStrReplaceEditor from '@aeven/tool-str-replace-editor'
import TerminalSessionService from '@aeven/terminal'
import * as ToolPty from '@aeven/tool-terminal'
import * as ToolGoal from '@aeven/tool-goal'
import * as ToolSchedule from '@aeven/schedule'
import Lsp from '@aeven/lsp'
import * as ToolLsp from '@aeven/tool-lsp'
import Vcs from '@aeven/vcs'
import * as ToolVcs from '@aeven/tool-vcs'
import * as ToolSkill from '@aeven/tool-skill'
import * as ToolSearch from '@aeven/tool-search'
import * as ToolSessionQuery from '@aeven/tool-session-query'
import * as ToolTasks from '@aeven/tool-jobs'
import type TeamService from '@aeven/agent-team'
import * as ToolTeam from '@aeven/tool-agent-team'
import * as ToolMedia from '@aeven/tool-media'
import Motion from '@aeven/motion'
import * as ToolMotion from '@aeven/tool-motion'
import { MediaRuntime } from '@aeven/media'
import * as ToolTodo from '@aeven/tool-todo'
import * as ToolWorkingDirectory from '@aeven/tool-working-directory'
import WorkingDirectory from '@aeven/working-directory'
import * as ToolWorktrees from '@aeven/tool-worktrees'
import Worktrees from '@aeven/worktrees'
import * as ToolSubagent from '@aeven/tool-subagent'
import { registerListSubagentModels } from '../packages/subagent/tool-subagent/src/list-models.ts'
import * as ToolWeb from '@aeven/tool-web'
import * as ToolBrowser from '@aeven/tool-browser'
import * as ToolDesktopHandoff from '@aeven/tool-desktop-handoff'
import * as ToolLocation from '@aeven/tool-location'
import VmWorkflowEngine from '@aeven/workflow-worker-thread'
import * as ToolRalph from '@aeven/tool-ralph'
import * as ToolWorkflow from '@aeven/tool-workflow'
import Capabilities from '@aeven/capability'
import * as ToolCapability from '@aeven/tool-capability'
import * as ToolDevice from '@aeven/tool-device'
import * as ToolElevation from '@aeven/tool-elevation'
import * as ToolImageSearch from '@aeven/tool-image-search'
import Memory from '@aeven/memory'
import * as ToolMemory from '@aeven/tool-memory'
import * as ToolMail from '@aeven/tool-mail'
import * as ToolReadAloud from '@aeven/tool-read-aloud'
import * as ToolRecordings from '@aeven/tool-recordings'
import { writePairedPage } from './paired-locale.ts'
import { githubSlug } from './verify-md-links.ts'

/** Attachment seam marker that makes the attachments-conditional `read_image` schema harvestable. */
class CatalogAttachmentStore extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = Object.freeze({
    maxImageBytes: 1,
    maxImagesPerMessage: 1,
    maxMessageImageBytes: 1,
    maxImagePixels: 1,
    maxImageDimension: 1,
    mediaTypes: Object.freeze(['image/png'] as const),
  })

  override validateImage(_input: SaveImageAttachment): Promise<void> {
    return Promise.reject(new Error('gen-tool-catalog: attachment validation is unreachable during schema harvest'))
  }

  override saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    return Promise.reject(new Error('gen-tool-catalog: attachment writes are unreachable during schema harvest'))
  }

  override readImage(_ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    return Promise.reject(new Error('gen-tool-catalog: attachment reads are unreachable during schema harvest'))
  }
}

const root = resolve(import.meta.dirname, '..')
const OUT = 'docs/tool-catalog.md'

/**
 * Register the descriptor needed to mount schema-producing consumers. Declares
 * the full capability set of the shipped in-process providers so consumers
 * mount under their shipped defaults (tool-subagent's default numeric maxDepth
 * requires `depthLimit`).
 */
function registerCatalogSubagentProvider(ctx: Context, name: string): void {
  const provider: SubagentProvider = {
    name,
    capabilities: { agentOptions: true, outputSchema: true, depthLimit: true, toolFilter: true, persona: true },
    inheritsParentContext: false,
    start: () => Promise.reject(new Error('tool-catalog provider cannot start a child')),
    // Declared so consumers configured for continuable background mode mount.
    prepareContinuable: () => Promise.reject(new Error('tool-catalog provider cannot prepare a child')),
  }
  ctx.subagents.registerProvider(provider)
}

/** Minted child-scope keys for packages whose tools are never global. */
const catalogChildScopes = new WeakMap<Context, Agent>()

/**
 * Install one scope-local tool package into an agent-like child scope for
 * schema harvest, without starting a model, Agent loop, or persistence backend.
 * @param ctx - catalog context owning the scope.
 * @param mountScoped - package installer for the scoped context.
 * @param key - agent-like scope key exposed to the package's scope selector.
 * @param inject - services the package installer must await before mounting.
 */
async function mountCatalogChildScope(
  ctx: Context,
  mountScoped: (childCtx: Context) => void,
  key: Agent = { id: SessionId('tool-catalog-child') } as Agent,
  inject: string[] = ['tools', 'systemPrompt', 'subagents'],
): Promise<void> {
  await ctx.plugin(Object.assign((inner: Context) => {
    mountScoped(createScope(inner, key).ctx)
  }, { inject }))
  catalogChildScopes.set(ctx, key)
}

/**
 * Register a catalog Agent in the injected service context without running its loop.
 * @param ctx - catalog context.
 * @param session - in-memory session for the Agent.
 * @param inject - services required by the scoped tools.
 * @returns the registered Agent.
 */
async function registerCatalogAgent(ctx: Context, session: Session, inject: string[]): Promise<Agent> {
  let agent!: Agent
  await ctx.plugin(Object.assign((inner: Context) => {
    agent = { id: session.id, session, options: {}, status: 'idle' } as unknown as Agent
    Object.assign(agent, { ctx: createScope(inner, agent).ctx })
    inner.agents.register(agent)
  }, { inject }))
  return agent
}

/**
 * Mount a package whose plugin registers its tools in `agent/pre-step` for an owned session, then
 * drive that step once, as the loop does before a request, so the harvest sees the tools.
 * @param ctx - catalog context.
 * @param id - the catalog session's id.
 * @param mountPlugin - provides the package's service stand-in and mounts its plugin.
 */
async function mountPreStepTools(ctx: Context, id: string, mountPlugin: () => Promise<void>): Promise<void> {
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionStore)
  const session = ctx.sessions.create(SessionId(id), { meta: { owner: 'tool-catalog-owner' } })
  const agent = await registerCatalogAgent(ctx, session, ['tools', 'systemPrompt', 'agents'])
  await mountPlugin()
  await agentEvents(agent.ctx, agent).waterfall(
    'agent/pre-step',
    { messages: [], turn: 1, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
}

/**
 * Tool package plus its hand-maintained boot recipe. The caller mounts the
 * prompt and registry; each recipe supplies only package-specific seams and
 * config, while `dir` participates in the completeness check.
 */
export interface ToolPackage {
  /** The npm package name, used as the catalog section heading. */
  pkg: string
  /** The `packages/<group>/<dir>` leaf name — matched by the completeness guard. */
  dir: string
  /**
   * Repo-relative implementation source linked per harvested tool. Packages
   * whose tools share one plugin may use a string; split plugins map each tool
   * name to its own source.
   */
  source: string | Readonly<Record<string, string>>
  /** Services or owning runtimes the package requires at execution time. */
  requires: string[]
  /** Session events or other visible state the tools write or affect. */
  writes: string[]
  /** Additional model-visible names shipped by example/app config. */
  shippedNames?: string[]
  /**
   * Host platforms the package registers tools on. Absent means every platform.
   *
   * A boot off these platforms registers nothing BY DESIGN (the plugin returns
   * before registering), which is not the missing-seam failure
   * {@link assertToolsHarvested} reports — so the harvest records the entry
   * without schemas instead of failing.
   */
  platforms?: readonly NodeJS.Platform[]
  /** Plug the injected seams + the tool plugin onto a context that already
   * carries `systemPrompt` + `tools`. */
  mount: (ctx: Context) => Promise<void>
  /** Agent-like scope key whose tool view is catalogued instead of the global view. */
  scope?: (ctx: Context) => Agent
  /**
   * Config for the caller's `ToolRuntime` mount. The registry itself ships a
   * model-facing tool (`run_code`, registered under a non-native `mode`), so
   * ITS catalog entry boots the registry in the mode that exposes it;
   * every other entry uses the default (native) registry.
   */
  toolsConfig?: ToolsConfig
  /**
   * A deployment note rendered after the package's tools, for a fact that
   * booting the package alone cannot show. The registered tool NAME can be a
   * load-time config (`tool-subagent`'s `toolName`), so one package may appear
   * under several names across deployments — the boot yields the package
   * DEFAULT, and this note records the shipped alternatives the model sees.
   */
  note?: string
}

/**
 * The boot manifest: every shipped tool package (a `tool-*` leaf under
 * `packages/`). Ordered by package name (the render order); the completeness
 * guard proves it is exhaustive against the on-disk glob.
 */
const TOOL_PACKAGES: ToolPackage[] = [
  {
    pkg: '@aeven/tool-ask-user',
    dir: 'tool-ask-user',
    source: 'packages/interaction/tool-ask-user/src/index.ts',
    requires: ['ctx.tools', 'ctx.userQuestions'],
    writes: ['tool/call', 'tool/result after a UI/provider answers the question'],
    async mount(ctx) {
      await ctx.plugin(UserQuestionService)
      await ctx.plugin(ToolAskUser)
    },
    note:
      'ask_user_question pauses the tool call until the active UI provider returns a human answer.',
  },
  {
    pkg: '@aeven/tools',
    dir: 'tools',
    source: 'packages/core/tools/src/ptc.ts',
    requires: ['ctx.tools', 'ctx.codeRuntime (execution time)', 'ctx.systemPrompt'],
    writes: ['tool/call', 'one tool/code-dispatch-start + tool/code-dispatch pair per bridged sub-call', 'tool/result'],
    // The registry's OWN tool: run_code exists only under a non-native mode
    // (the registry registers it in its constructor; the code runtime is read
    // at assembly/execution time, so the schema harvest needs none mounted).
    toolsConfig: { mode: 'ptc' },
    async mount() {},
    note:
      'Owned by the tool registry as a reserved transport outside filterable capability layers under `mode: ptc` / `mode: both` (see the PTC mode Agent Note). Under `ptc` it is the registry\'s only wire contribution; the other visible capabilities are declared in a generated SDK section in the loaded runtime\'s language, and a program calls them through bindings scheduled under the native concurrency contract (submission-ordered starts and policy; concurrency-safe bodies overlap up to `maxParallelSubCalls`) that re-enter the complete guarded tool pipeline and link each nested execution to this outer result.',
  },
  {
    pkg: '@aeven/plan-mode',
    dir: 'plan-mode',
    source: 'packages/plan/plan-mode/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.userQuestions (execution time, opportunistic)'],
    writes: ['tool/call', 'plan/mode inactive on an approved review', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(PlanModeController, { section: 'Tool catalog schema harvest.' })
    },
    note:
      'exit_plan_mode stays in the model-facing schema while planning is inactive so transitions add no tool-catalog churn on top of the plan-policy change. Its execute path rejects calls outside plan mode; in plan mode it presents the plan over the user-questions seam (approve / keep planning with feedback), and approval logs plan mode inactive at the step boundary.',
  },
  {
    pkg: '@aeven/tool-bash',
    dir: 'tool-bash',
    source: 'packages/shell/tool-bash/src/index.ts',
    requires: ['ctx.tools', 'ctx.shell', 'ctx.systemPrompt', 'ctx.shellEnv', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(BashEnvPlugin)
      await ctx.plugin(LocalBashExecutor)
      await ctx.plugin(ToolBash)
    },
    note:
      'The bash tool is the model-facing consumer of the bash executor seam. A `run_in_background` run registers with the generic `ctx.jobs` runtime and is collected/stopped through the `job_*` tools from `@aeven/tool-jobs`; the `enableRunInBackground` config (default true) removes the parameter entirely when disabled.',
  },
  {
    pkg: '@aeven/tool-pwsh',
    dir: 'tool-pwsh',
    source: 'packages/shell/tool-pwsh/src/index.ts',
    requires: ['ctx.tools', 'ctx.shell', 'ctx.systemPrompt', 'ctx.shellEnv', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The pwsh tool consumes the bash executor seam; the schema harvest
      // mounts the pwsh-local implementation so the inject resolves without
      // executing anything (registration never spawns a process).
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(BashEnvPlugin)
      await ctx.plugin(PwshLocalExecutor)
      await ctx.plugin(ToolPwsh)
    },
    note:
      'The pwsh tool is the PowerShell-dialect consumer of the bash executor seam for Windows compositions (a PowerShell executor such as `@aeven/pwsh-local` backs `ctx.shell`); it mirrors the bash tool call-for-call minus sandbox controls — `run_in_background` runs register with the generic `ctx.jobs` runtime and are collected/stopped through the `job_*` tools, and the managed `AVN_*` environment comes from `@aeven/shell-env`. Each call runs in a fresh process (no persistent PTY session), with native `C:\\...` paths and `$env:NAME` variables.',
  },
  {
    pkg: '@aeven/tool-cordis',
    dir: 'tool-cordis',
    source: 'packages/extensions/tool-cordis/src/index.ts',
    requires: ['ctx.tools', 'ctx.dynamicCordisRunner'],
    writes: ['tool/call', 'tool/result', 'process-local dynamic package lifecycle'],
    async mount(ctx) {
      await ctx.plugin(CordisHostRunner)
      await ctx.plugin(ToolCordis)
    },
    note:
      'Not in any shipped tree (a deliberate opt-in — dynamic package code reaches the real runtime, see .agents/notes/implemented/feature/2026-07-08-self-referential-cordis-toolset.md). The toolset injects `ctx.dynamicCordisRunner` from `@aeven/cordis-host-runner`, which owns the definition registry and the vm sandbox; a composition missing it never activates the tools. A running package may register ADDITIONAL model-visible tools until it is stopped, undefined, or AVN restarts; a full changed request header logs those tool-set changes.',
  },
  {
    pkg: '@aeven/tool-bash-persistent',
    dir: 'tool-bash-persistent',
    source: 'packages/shell/tool-bash-persistent/src/index.ts',
    requires: ['ctx.tools', 'ctx.terminals', 'an owning Agent at execution time'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolBashPersistent)
    },
    note:
      'One owner-isolated persistent bash tool; deployment composition supplies the PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: '@aeven/tool-pwsh-persistent',
    dir: 'tool-pwsh-persistent',
    source: 'packages/shell/tool-pwsh-persistent/src/index.ts',
    requires: ['ctx.tools', 'ctx.terminals', 'an owning Agent at execution time'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolPwshPersistent)
    },
    note:
      'One owner-isolated persistent pwsh tool, the Windows counterpart of the persistent bash tool; deployment composition supplies a pwsh-dialect PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: '@aeven/tool-str-replace-editor',
    dir: 'tool-str-replace-editor',
    source: 'packages/fs/tool-str-replace-editor/src/index.ts',
    requires: ['ctx.tools', 'ctx.fs'],
    writes: ['tool/call', 'fs/observed after view presence/absence, edit absence, or successful mutation', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(ToolStrReplaceEditor)
    },
    note:
      'Standalone view/create/unique literal replace/line insert tool over the filesystem seam; it composes with any shell or terminal API.',
  },
  {
    pkg: '@aeven/tool-fs',
    dir: 'tool-fs',
    source: 'packages/fs/tool-fs/src/index.ts',
    requires: ['ctx.tools', 'ctx.fs', 'ctx.systemPrompt', 'ctx.attachments (image-tool registration)', 'ctx.llm + an image-capable route (image-tool execution)'],
    writes: ['tool/call', 'fs/write-intent or fs/edit-intent for mutations', 'fs/observed after read presence/absence or successful file operation', 'durable attachment (read_image)', 'tool/result'],
    async mount(ctx) {
      // The tool needs `fs`; the bare provider is sufficient because policy
      // changes behavior, not schema shape. The catalog seam marker opts into
      // the attachments-conditional image schema without attachment I/O.
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(ToolFs)
    },
    note:
      'The read-before-write/edit policy is added by `@aeven/fs-observation-policy` (an `fs/*` event-gate plugin, no schema change); a deployment that loads these tools is expected to also load it. The image tool is not registered without `ctx.attachments`; its schema is route-independent, and execution refuses unless the exact routed model declares image input.',
  },
  {
    pkg: '@aeven/tool-fs-search',
    dir: 'tool-fs-search',
    source: 'packages/fs/tool-fs-search/src/index.ts',
    requires: ['ctx.tools', 'ctx.subprocess', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tools inject `subprocess` (search spawns the packaged ripgrep
      // binary through the seam, not ctx.fs); registration itself never
      // spawns, so the real local service is inert here. `ctx.spillStore` is
      // optional (read via ctx.get) and does not affect the schemas, so no
      // spill backend is mounted.
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
    },
    note:
      'glob and grep are unconditional discovery tools that spawn the packaged ripgrep binary (`@vscode/ripgrep`) through ctx.subprocess as ordinary foreground calls (never background jobs) — no host `rg` install and no shell layer. The catalog uses `sampleOverCapGlobResults: true`; deployments must choose that behavior explicitly. Capped results save the complete formatted list through the optional ctx.spillStore backend; returned locators are follow-up-readable/searchable when the backend exposes local paths in co-located deployments.',
  },
  {
    pkg: '@aeven/tool-terminal',
    dir: 'tool-terminal',
    source: 'packages/terminal/tool-terminal/src/index.ts',
    requires: ['ctx.tools', 'ctx.terminals', 'ctx.systemPrompt', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolPty)
    },
    note:
      'The six terminal tools are opt-in and complement one-shot shell/filesystem tools. `terminal_send(run_in_background: true)` registers with `ctx.jobs`; TUI, named key sequences, BEL, resize, auto-start, and cross-agent sharing are absent from the schema.',
  },
  {
    pkg: '@aeven/tool-goal',
    dir: 'tool-goal',
    source: 'packages/goal/tool-goal/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.goals', 'ctx.systemPrompt', 'a calling Agent in an authorized open turn'],
    writes: ['tool/call', 'goal/change for mutations', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(GoalService)
      await ctx.plugin(ToolGoal)
    },
    note:
      'create, edit, pause, and resume require direct-human root authority; complete and blocked also accept the exact current goal round. The default blocked lower bound is three admitted rounds.',
  },
  {
    pkg: '@aeven/schedule',
    dir: 'schedule',
    source: 'packages/schedule/schedule/src/tools.ts',
    requires: ['ctx.tools', 'ctx.sessions', 'Session persistence', 'a future live root Agent'],
    writes: ['tool/call', 'schedule/change create or delete', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      const session = ctx.sessions.create(SessionId('tool-catalog-schedule'))
      const agent = { id: session.id, session } as Agent
      await mountCatalogChildScope(ctx, (childCtx) => {
        ToolSchedule.registerScheduleTools(ctx, childCtx, agent, () => {})
      }, agent, ['tools', 'systemPrompt'])
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'Registered only inside live root Agent scopes created after the opt-in Schedule plugin loads. '
      + 'Version 1 accepts after_seconds, explicit absolute at, and bounded fixed-rate every_seconds, '
      + 'and discloses session-local delivery; '
      + 'management reads and mutations require the shared Session persistence barrier.',
  },
  {
    pkg: '@aeven/tool-lsp',
    dir: 'tool-lsp',
    source: 'packages/lsp/tool-lsp/src/index.ts',
    requires: ['ctx.tools', 'ctx.lsp', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tool registers from the seam alone; the schema does not depend on any provider.
      await ctx.plugin(Lsp)
      await ctx.plugin(ToolLsp)
    },
    note:
      'The lsp tool keeps provider selection and language-server subprocesses behind ctx.lsp, so its model-visible schema stays stable across providers. Requires a registered provider (e.g. `@aeven/lsp-stdio`) at runtime; without one, a query returns the structured `LSP_UNAVAILABLE` error rather than changing the schema.',
  },
  {
    pkg: '@aeven/tool-vcs',
    dir: 'tool-vcs',
    source: 'packages/vcs/tool-vcs/src/index.ts',
    requires: ['ctx.tools', 'ctx.vcs', 'a calling Agent with a session working directory'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tools register from the seam alone; the schemas do not depend on any provider.
      await ctx.plugin(Vcs)
      await ctx.plugin(ToolVcs)
    },
    note:
      'The git tools keep provider selection and git subprocesses behind ctx.vcs, so their model-visible schemas stay stable across providers. Requires a registered provider (e.g. `@aeven/vcs-git`) at runtime; without one, every call returns the structured `VCS_UNAVAILABLE` error rather than changing the schema.',
  },
  {
    pkg: '@aeven/tool-ralph',
    dir: 'tool-ralph',
    source: 'packages/workflow/tool-ralph/src/index.ts',
    requires: ['ctx.tools', 'ctx.workflowEngine', 'ctx.subagents', 'ctx.systemPrompt', 'a calling Agent (exec.agent parents every fresh round)'],
    writes: ['tool/call', 'tool/result', 'workflow and child session events during execution'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(VmWorkflowEngine, { provider: 'mock' })
      await ctx.plugin(ToolRalph, { subagentProvider: 'mock' })
    },
    note:
      'A fixed foreground workflow starts one fresh structured child per round; the model selects only the immutable objective and an optional round cap.',
  },
  {
    pkg: '@aeven/tool-skill',
    dir: 'tool-skill',
    source: 'packages/skill/tool-skill/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.skills'],
    writes: ['tool/call', 'tool/result', 'user/message replacement catalogs via agent.inject()'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SkillRegistry)
      await ctx.plugin(SkillFileSystem, {
        avnHome: resolve(root, '.tmp/tool-catalog/.aeven'),
        agentsHome: resolve(root, '.tmp/tool-catalog/.agents'),
      })
      await ctx.plugin(ToolSkill)
    },
  },
  {
    pkg: '@aeven/tool-search',
    dir: 'tool-search',
    source: 'packages/core/tool-search/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'mcp/servers listeners (opportunistic)', 'ctx.codeRuntime (opportunistic, for run_code declarations)'],
    writes: ['tool/call', 'tool/result', 'one plugin user message when the deferred tool index changes'],
    async mount(ctx) {
      await ctx.plugin(ToolSearch, {})
    },
    note:
      'Presented to the model only while at least one tool is deferred or a deferring MCP server is not serving. Keyword queries list tools without loading them; `select:` loads schemas into following requests, or returns SDK declarations when the request presents `run_code`; `restart:` reconnects an MCP server.',
  },
  {
    pkg: '@aeven/tool-session-query',
    dir: 'tool-session-query',
    source: 'packages/session-query/tool-session-query/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.sessionQuery', 'a calling Agent for workspace authority'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      await ctx.plugin(SqliteSessionQueryEngine, { path: ':memory:' })
      await ctx.plugin(ToolSessionQuery)
    },
    note:
      'The five read-only tools hide provider cursors and authorize every result from the immutable calling agent session. The package is opt-in; compositions that need enforced deadlines or bounded inline output also mount the generic timeout or spill policies.',
  },
  {
    pkg: '@aeven/tool-subagent',
    dir: 'tool-subagent',
    source: {
      list_subagent_models: 'packages/subagent/tool-subagent/src/list-models.ts',
      subagent: 'packages/subagent/tool-subagent/src/index.ts',
    },
    requires: ['ctx.tools', 'ctx.subagents', 'ctx.systemPrompt', 'ctx.llm for model discovery and selected-route validation'],
    writes: ['tool/call', 'tool/result', 'child session events through the chosen provider'],
    shippedNames: ['subagent', 'subagent_fork'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(LlmRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(ToolSubagent, { provider: 'mock' })
      registerListSubagentModels(ctx, { routes: [{ provider: 'mock', model: 'mock' }] })
    },
    note:
      'The registered delegation name is the load-time `toolName` config (default `subagent`); the default schema above has model selection off, while the discovery schema is shown as the fixed companion available in an enabled Session. Web presets sample the Plugins preference for each new top-level Session and preserve that decision for its child Sessions; `subagent_fork` remains fixed-route. Each instance independently controls whether it reads model-selection settings and its background behavior through `modelSelectionSettings`, `backgroundMode`, and `enableRunInBackground`.',
  },
  {
    pkg: '@aeven/tool-subagent-control',
    dir: 'tool-subagent-control',
    source: {
      interrupt_agent: 'packages/subagent/tool-subagent-control/src/index.ts',
      list_agents: 'packages/subagent/tool-subagent-control/src/list-agents.ts',
      send_message: 'packages/subagent/tool-subagent-control/src/index.ts',
      wait_agent: 'packages/subagent/tool-subagent-control/src/wait-agent.ts',
    },
    requires: ['ctx.tools', 'ctx.subagents', 'ctx.agents and ctx.sessionProjections (list_agents only)'],
    writes: ['tool/call', 'tool/result', 'child session events through ctx.subagents'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      await ctx.plugin(ToolSubagentControl)
      await ctx.plugin(ToolSubagentListAgents)
    },
    note:
      'The globally named control tools over continuable background subagents: provider-bound `tool-subagent` instances register distinct delegation tools, while this package registers `send_message`, `interrupt_agent`, and `wait_agent` once, plus `list_agents` from its separately loaded `/list-agents` plugin (whose catalog rows use the sessionProjections and live Agent registries).',
  },
  {
    pkg: '@aeven/tool-jobs',
    dir: 'tool-jobs',
    source: 'packages/jobs/tool-jobs/src/index.ts',
    requires: ['ctx.tools', 'ctx.jobs', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result', 'user/message via agent.inject() for background completion notices'],
    async mount(ctx) {
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(ToolTasks)
    },
    note:
      'The kind-agnostic background-job controller: background bash commands, PTY sends, and subagents are read, listed, and killed through the same three tools. Loading the plugin attaches the controller that arms producers\' `ctx.jobs.start()`.',
  },
  {
    pkg: '@aeven/tool-agent-team',
    dir: 'tool-agent-team',
    source: 'packages/team/tool-agent-team/src/index.ts',
    requires: ['ctx.tools', 'ctx.agentTeams', 'a calling Agent in a subagent tree'],
    writes: ['tool/call', 'team/task in the tree root Session', 'tool/result'],
    async mount(ctx) {
      // Schemas and descriptions do not read the board, so the catalog needs no live Team service.
      ctx.provide('agentTeams', {} as TeamService)
      await ctx.plugin(ToolTeam)
    },
    note:
      'The four task tools are registered for every agent; the aeven preset defers them behind `tool_search`, so a session pays for their schemas only after loading them. Every agent in one subagent tree reads and changes the board stored in the tree root Session.',
  },
  {
    pkg: '@aeven/tool-media',
    dir: 'tool-media',
    source: 'packages/media/tool-media/src/index.ts',
    requires: ['ctx.tools', 'ctx.media', 'ctx.attachments'],
    writes: ['tool/call', 'tool/result carrying one image block per stored image'],
    async mount(ctx) {
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(MediaRuntime, {})
      await ctx.plugin(ToolMedia, {})
    },
    note:
      'The catalog mounts the tool with no configured model, which is the shape that requires every call to name one. A deployment setting `model` gets the same schema; the default never reaches the description. Generated bytes are stored through `ctx.attachments`, so the result carries image blocks the conversation card renders without any registration here.',
  },
  {
    pkg: '@aeven/tool-motion',
    dir: 'tool-motion',
    source: 'packages/motion/tool-motion/src/index.ts',
    requires: ['ctx.tools', 'ctx.motion', 'ctx.attachments', 'ctx.fs', 'owning Agent session'],
    writes: ['tool/call', 'tool/result carrying the shown folder (show_motion), review stills (review_motion), or the film and its stills (render_motion)'],
    async mount(ctx) {
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(Motion, {})
      await ctx.plugin(ToolMotion, { maxStills: 8, maxReviewStills: 12, shrinkRatio: 0.5, reviewQuality: 'high', auditStepSeconds: 0.25, maxAuditSamples: 120 })
    },
    note:
      'The catalog mounts the service without a renderer; the schemas do not depend on one. The desktop Host mounts the HyperFrames renderer; hosted Web mounts the sandbox renderer, which renders inside the calling account\'s jail. `show_motion` hands the card the composition folder, which it plays live and exports; `review_motion` returns stills and measured layout and type problems to the model alone; `render_motion` stores the film through `ctx.attachments`, so the conversation plays it at the call.',
  },
  {
    pkg: '@aeven/tool-working-directory',
    dir: 'tool-working-directory',
    source: 'packages/session/tool-working-directory/src/index.ts',
    requires: ['ctx.tools', 'ctx.workingDirectory', 'owning Agent session'],
    writes: ['tool/call', 'session/cwd', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(WorkingDirectory)
      await ctx.plugin(ToolWorkingDirectory)
    },
    note:
      'The catalog mounts the capability and the tool together, because the tool reads the directory the service resolves. One change appends `session/cwd`, which replays last-wins: a resumed or forked session continues in the directory the log recorded, and the next call resolves relative paths against it.',
  },
  {
    pkg: '@aeven/tool-worktrees',
    dir: 'tool-worktrees',
    source: 'packages/session/tool-worktrees/src/index.ts',
    requires: ['ctx.tools', 'ctx.subprocess', 'ctx.workingDirectory', 'ctx.worktrees', 'owning Agent session'],
    writes: ['tool/call', 'session/cwd', 'worktree/entered', 'worktree/removed', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(WorkingDirectory)
      await ctx.plugin(Worktrees, {
        directory: join(tmpdir(), 'avn-catalog-worktrees'),
        branchPrefix: 'avn/',
        graceMs: 5000,
        isolateSubagents: true,
        setup: [],
        setupTimeoutMs: 300_000,
      })
      await ctx.plugin(ToolWorktrees)
    },
    note:
      'The catalog mounts the capability and the tools together, because `create_worktree` and `remove_worktree` move the session through `workingDirectory`, which the same call then reports. The checkout directory, branch prefix, git grace period, subagent isolation, and dependency setup are Config with no defaults; the base bundle keeps checkouts under `$AVN_HOME/worktrees`, prefixes branches with `avn/`, isolates subagents, and installs dependencies with the package manager whose lockfile a checkout carries.',
  },
  {
    pkg: '@aeven/tool-todo',
    dir: 'tool-todo',
    source: 'packages/todo/tool-todo/src/index.ts',
    requires: ['ctx.tools', 'owning Agent session'],
    writes: ['tool/call', 'todo/write', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolTodo, { allowParallelInProgress: true })
    },
    note:
      'todo_write is session-owned state; UIs render the latest todo/write event as a checklist. `allowParallelInProgress` is required with no default, so the catalog states its choice: `true`, whose description invites several `in_progress` items. A deployment choosing `false` receives the same tool with a description asking for exactly one active task.',
  },
  {
    pkg: '@aeven/tool-workflow',
    dir: 'tool-workflow',
    source: 'packages/workflow/tool-workflow/src/index.ts',
    requires: ['ctx.tools', 'ctx.workflowEngine', 'ctx.systemPrompt', 'a calling Agent (exec.agent parents the script children)'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tool injects `workflows`; boot the vm engine over a scripted
      // subagent provider to satisfy it. The schema does not depend on which
      // provider backs the engine.
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(VmWorkflowEngine, { provider: 'mock' })
      await ctx.plugin(ToolWorkflow)
    },
  },
  {
    pkg: '@aeven/tool-web',
    dir: 'tool-web',
    source: 'packages/web/tool-web/src/index.ts',
    requires: ['ctx.tools', 'ctx.web', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // Mount search and fetch providers so both tools register. Their schemas
      // do not depend on provider identity or availability.
      await ctx.plugin(WebRuntime)
      await ctx.plugin(WebSearchExa)
      await ctx.plugin(WebFetchLocal)
      await ctx.plugin(ToolWeb)
    },
    note:
      'web_search and web_fetch keep provider selection behind ctx.web so model-visible schemas stay stable across backend swaps.',
  },
  {
    pkg: '@aeven/tool-browser',
    dir: 'tool-browser',
    source: 'packages/web/tool-browser/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'a browser/automation listener (execution time)'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ToolBrowser)
    },
    note:
      'preview_* calls are answered by the Client holding the session\'s browser; each call is bounded by the tool timeout.',
  },
  {
    pkg: '@aeven/tool-read-aloud',
    dir: 'tool-read-aloud',
    source: 'packages/speech/tool-read-aloud/src/index.ts',
    requires: ['ctx.tools'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolReadAloud)
    },
    note:
      'The tool is a pure instruction: it logs the switch it was given and speaks nothing on the Host. The Web Surface reads the settled call and moves its own reader, so the model can start language practice without a Session event of its own.',
  },
  {
    pkg: '@aeven/tool-recordings',
    dir: 'tool-recordings',
    source: 'packages/speech/tool-recordings/src/tools.ts',
    requires: ['ctx.tools', 'ctx.recordings', 'a session account with at least one saved recording'],
    writes: ['tool/call', 'tool/result', 'a recording title through ctx.recordings on recording_rename'],
    async mount(ctx) {
      // The tools register only while the account has recordings.
      await mountPreStepTools(ctx, 'tool-catalog-recordings', async () => {
        ctx.provide('recordings', { has: () => Promise.resolve(true) } as unknown as Context['recordings'])
        await ctx.plugin(ToolRecordings)
      })
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'The tools register for an agent only while ctx.recordings is composed and the session account has a saved recording; rename stores the title through ctx.recordings, which syncs it to the account\'s devices.',
  },
  {
    pkg: '@aeven/tool-desktop-handoff',
    dir: 'tool-desktop-handoff',
    source: 'packages/interaction/tool-desktop-handoff/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'a desktop-handoff/offer listener (execution time)'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ToolDesktopHandoff)
    },
    note:
      'Aeven Web mounts it: the call opens the Available in Aeven Desktop dialog in the window showing the session and changes nothing on the Host.',
  },
  {
    pkg: '@aeven/tool-location',
    dir: 'tool-location',
    source: 'packages/interaction/tool-location/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'a location/request listener (execution time)'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ToolLocation)
    },
    note:
      'get_location is answered by the Client showing the session, after the reader chooses; the call is bounded by the tool timeout.',
  },
  {
    pkg: '@aeven/tool-capability',
    dir: 'tool-capability',
    source: 'packages/capability/tool-capability/src/index.ts',
    requires: [
      'ctx.tools',
      'ctx.systemPrompt',
      'ctx.capabilities',
      'ctx.llm',
      'ctx.memory (default store)',
      'an Agent whose session has an owner at execution time',
    ],
    writes: [
      'tool/call',
      'tool/result',
      'capabilities/changed for the capabilities store',
      'long-term memory for a learned procedure under the default store',
    ],
    async mount(ctx) {
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(Capabilities, Capabilities.Config({ root: resolve(root, '.tmp/tool-catalog/capabilities') }))
      // Mounted without a provider: the slot has to exist for the consumer's fiber to
      // activate, and the default `memory` store needs no provider to be registered.
      await ctx.plugin(Memory)
      await ctx.plugin(ToolCapability)
    },
    note:
      'The registered actions depend on the load-time `store` config: the default `memory` stores a learned procedure as a long-term memory and registers only `learn` and `import`, while `capabilities` keeps it as a capability file and registers list, view, learn, update, write_file, report, retire, and restore. The learner and procedure recall run behind the same package and contribute no tool of their own.',
  },
  {
    pkg: '@aeven/tool-device',
    dir: 'tool-device',
    source: 'packages/device/tool-device/src/index.ts',
    requires: [
      'ctx.tools',
      'ctx.devices (execution time)',
      'ctx.userQuestions while agent access is off (execution time)',
      'ctx.attachments + ctx.llm on an image-capable route (device_screenshot)',
      'a calling Agent for per-session device ownership',
    ],
    writes: ['tool/call', 'tool/result', 'the session\'s device pane state', 'a durable image attachment for a screenshot'],
    async mount(ctx) {
      await ctx.plugin(ToolDevice)
    },
    note:
      'All five tools register on every host; a deployment without `ctx.devices` or with device support turned off answers with its own fixed sentence instead of hiding the tool. While agent access is off, every tool but `device_revoke_access` asks the user for it through `ctx.userQuestions`. Driving a device goes through the agent-device CLI that `device_open` returns, not through a tool per device operation.',
  },
  {
    pkg: '@aeven/tool-elevation',
    dir: 'tool-elevation',
    source: 'packages/sandbox/tool-elevation/src/index.ts',
    requires: ['ctx.tools', 'ctx.approval', 'ctx.subprocess', 'a Windows host'],
    writes: ['tool/call', 'tool/result'],
    // The tool is registered on Windows hosts only, so booting this package elsewhere
    // registers nothing by design rather than through a missing seam.
    platforms: ['win32'],
    shippedNames: ['elevated'],
    async mount(ctx) {
      await ctx.plugin(ToolElevation)
    },
    note:
      'A Windows-only tool: the user approves the run in Aeven and again in the operating-system consent prompt, and a refusal fails the call instead of running the command at the caller\'s own privilege. Compositions that mount the package off Windows offer the model nothing.',
  },
  {
    pkg: '@aeven/tool-image-search',
    dir: 'tool-image-search',
    source: 'packages/web/tool-image-search/src/index.ts',
    requires: ['ctx.tools', 'ctx.attachments', 'ctx.llm', 'ctx.web (execution time)'],
    writes: ['tool/call', 'one durable image attachment per photograph or card', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(ToolImageSearch)
    },
    note:
      '`find_images` reads Wikimedia Commons first and the web seam second, so a deployment without a web provider still answers and cites what Commons holds. Every photograph and news card becomes a durable image attachment the client shows in the transcript.',
  },
  {
    pkg: '@aeven/tool-mail',
    dir: 'tool-mail',
    source: 'packages/mail/tool-mail/src/tools.ts',
    requires: [
      'ctx.tools',
      'ctx.mail',
      'a session owner with at least one usable mail account',
      'a calling Agent for account addressing and approval routing',
    ],
    writes: ['tool/call', 'tool/result', 'mail folder and message changes through ctx.mail', 'a saved attachment file inside the workspace'],
    async mount(ctx) {
      // The five tools register only while the owner has accounts.
      await mountPreStepTools(ctx, 'tool-catalog-mail', async () => {
        ctx.provide('mail', {
          accounts: () => Promise.resolve([{ address: 'tool-catalog@example.test' }]),
        } as unknown as Context['mail'])
        await ctx.plugin(ToolMail)
      })
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'The tools register for an agent only while its session owner has at least one usable mail account, so a signed-out session or a mailbox-less owner sees none; sending and permanent deletion ask through ctx.approval, where a deny from another policy still wins.',
  },
  {
    pkg: '@aeven/tool-memory',
    dir: 'tool-memory',
    source: 'packages/memory/tool-memory/src/index.ts',
    requires: ['ctx.tools', 'ctx.memory'],
    writes: ['tool/call', 'tool/result', 'remembered facts on memory_remember and memory_remember_bulk'],
    async mount(ctx) {
      await ctx.plugin(Memory)
      ctx.memory.register({
        id: 'tool-catalog',
        recall: () => Promise.reject(new Error('gen-tool-catalog: memory recall is unreachable during schema harvest')),
      } as unknown as Parameters<Context['memory']['register']>[0])
      await ctx.plugin(ToolMemory)
    },
    note:
      'Registered only while a memory provider is active; `memory_remember` stores one fact and `memory_remember_bulk` stores an atomic batch of already-distilled facts.',
  },
]

/** One package's contribution to the catalog: its schemas plus attribution. */
interface CatalogPackage {
  pkg: string
  sources: Readonly<Record<string, string>>
  requires: string[]
  writes: string[]
  shippedNames?: string[]
  schemas: ToolSchema[]
  /** A deployment note (see {@link ToolPackage.note}), rendered after the tools. */
  note?: string
}

/** The whole catalog: one entry per booted tool package, in manifest order. */
export type ToolCatalog = CatalogPackage[]

/**
 * Assert the boot manifest covers every shipped tool package on disk (a
 * `tool-*` leaf under `packages/`).
 * Booting has no source declaration to enumerate, so this glob restores the
 * "a new tool cannot be silently undocumented" guarantee: an unlisted package
 * fails the generator (and the freshness gate) until it is added to
 * {@link TOOL_PACKAGES}. Exported for a direct negative test.
 *
 * `scanRoot` defaults to the repo root; a test may point it at a fixture tree.
 */
export function assertManifestComplete(packages: ToolPackage[] = TOOL_PACKAGES, scanRoot: string = root): void {
  const onDisk = globSync('packages/*/tool-*', { cwd: scanRoot }).map(p => basename(p)).sort()
  const listed = new Set(packages.map(p => p.dir))
  const missing = onDisk.filter(dir => !listed.has(dir))
  if (missing.length > 0) {
    throw new Error(
      `gen-tool-catalog: ${missing.length} tool package(s) not in the boot manifest: ${missing.join(', ')}. `
      + 'Add each to TOOL_PACKAGES in scripts/gen-tool-catalog.ts so its schema is catalogued.',
    )
  }
}

/**
 * Assert one manifest entry actually registered a tool.
 *
 * A tool package that boots without registering anything is a broken boot, not
 * an empty catalog section. The usual cause is an `inject` the entry's `mount`
 * does not satisfy: cordis leaves the plugin PENDING, every step here still
 * succeeds, and the generator writes a catalog missing that package's tools.
 * The freshness gate stays green because regeneration reproduces the omission.
 * {@link assertManifestComplete} cannot see this: the
 * package IS listed, it just contributed nothing.
 * @param entry - the manifest entry that was booted.
 * @param harvested - how many schemas its boot registered.
 * @throws when the boot registered no tool at all.
 */
export function assertToolsHarvested(entry: ToolPackage, harvested: number): void {
  if (harvested > 0) return
  throw new Error(
    `gen-tool-catalog: ${entry.pkg} booted without registering a single tool. `
    + 'Its plugin is most likely PENDING on a service this manifest entry does not mount — '
    + `compare the plugin's inject with mount() and requires: ${entry.requires.join(', ')}.`,
  )
}

/**
 * Boot each tool package on a fresh Context and harvest its model-facing
 * schemas. A fresh Context per package keeps attribution clean (each entry's
 * schemas come from exactly that package) and isolates a boot failure to its
 * own entry. Disposed after harvest so no executor/provider outlives the run.
 */
export async function collectToolCatalog(packages: ToolPackage[] = TOOL_PACKAGES): Promise<ToolCatalog> {
  assertManifestComplete(packages)
  const catalog: ToolCatalog = []
  for (const entry of packages) {
    const ctx = new Context()
    // Dispose in `finally` so a throw from `mount`/`schemas()` after earlier
    // plugins mounted still tears the context down (no leaked executor/provider
    // fiber) — the repo's "dispose must reach quiescence" rule.
    try {
      // A package gated to other host platforms registers nothing here, so it is
      // catalogued from the manifest alone (its note and shipped names) instead of
      // being booted into the {@link assertToolsHarvested} failure it would report.
      const gated = entry.platforms !== undefined && !entry.platforms.includes(process.platform)
      if (!gated) {
        await ctx.plugin(SessionProjectionRegistry)
        await ctx.plugin(SystemPrompt)
        await ctx.plugin(ToolRuntime, entry.toolsConfig ?? {})
        await entry.mount(ctx)
      }
      const schemas = gated ? [] : ctx.tools.schemas(entry.scope?.(ctx)).sort((a, b) => a.name.localeCompare(b.name))
      if (!gated) assertToolsHarvested(entry, schemas.length)
      catalog.push({
        pkg: entry.pkg,
        sources: Object.fromEntries(schemas.map(schema => [
          schema.name,
          toolSource(entry, schema.name),
        ])),
        requires: entry.requires,
        writes: entry.writes,
        schemas,
        ...entry.shippedNames !== undefined ? { shippedNames: entry.shippedNames } : {},
        ...entry.note !== undefined ? { note: entry.note } : {},
      })
    } finally {
      await ctx.fiber.dispose()
    }
  }
  return catalog
}

/** Resolve one harvested tool to the plugin source that registered it. */
function toolSource(entry: ToolPackage, toolName: string): string {
  if (typeof entry.source === 'string') return entry.source
  const source = entry.source[toolName]
  if (source === undefined) {
    throw new Error(
      `gen-tool-catalog: ${entry.pkg} has no source mapping for harvested tool ${toolName}`,
    )
  }
  return source
}

/**
 * Escape prose so the committed page renders the author's text: a `<` outside an
 * inline code span is parsed as an HTML tag, which the VitePress/Vue site build
 * rejects. Code spans keep their bytes, because the Markdown renderer escapes
 * their content itself.
 */
function escapeProseAngleBrackets(description: string): string {
  return description
    .split(/(`[^`]*`)/)
    .map((part, index) => (index % 2 === 1 ? part : part.replaceAll('<', '&lt;')))
    .join('')
}

/** Render one tool's entry: name, description, JSON-Schema parameters, source. */
function renderTool(schema: ToolSchema, source: string): string[] {
  const out = [`### \`${schema.name}\``, '']
  if (schema.description) out.push(escapeProseAngleBrackets(schema.description), '')
  out.push('```json', JSON.stringify(schema.parameters, null, 2), '```', '')
  out.push(`Source: [\`${source}\`](../${source})`, '')
  return out
}

function codeList(values: string[] | undefined): string {
  return values?.length ? values.map(value => `\`${value}\``).join(', ') : '-'
}

function tableCell(value: string | undefined): string {
  return value ? value.replace(/\|/g, '\\|').replace(/\n/g, '<br>') : '-'
}

/** Render the full catalog (pure, deterministic given the manifest-ordered input). */
export function render(catalog: ToolCatalog): string {
  const lines: string[] = [
    '<!-- Generated by scripts/gen-tool-catalog.ts — do not edit by hand.',
    '     Run `pnpm run gen-tool-catalog` to regenerate. -->',
    '',
    '# Tool Schema Catalog',
    '',
    'Every model-facing tool a shipped plugin contributes to `ctx.tools`: the `name`, `description`, and JSON-Schema `parameters` the model receives via the system-prompt assembly. It complements the [subsystem pages](subsystems/core.md) (the types plus each page\'s generated Cordis API region) — this page is the *tools* the agent is offered.',
    '',
    'This file is GENERATED and verified fresh by `pnpm run verify-tool-catalog` (part of `doc-sync`) — do not edit it by hand. Unlike the cordis catalog (a pure source-AST pass), this generator BOOTS each tool plugin on a real context and reads `ctx.tools.schemas()`, because a tool schema is not statically knowable (runtime-spread enums, concatenated descriptions, config-driven names, raw-JSON-Schema MCP tools). A completeness guard globs `packages/*/tool-*` and fails if any package is missing from the generator\'s boot manifest, so a new tool cannot be silently undocumented. See [the tool-schema-catalog Agent Note](../.agents/notes/implemented/process/2026-07-02-tool-schema-catalog.md).',
    '',
    'Scope: shipped product tools under `packages/*/tool-*`, each booted with its DEFAULT config, except where a Config field is REQUIRED with no default — there the generator must choose, and the per-package note records which branch this page shows. The registered tool NAME can be a load-time config (e.g. `tool-subagent`\'s `toolName`), so a deployment may expose a package under a different or additional name — a per-package note records those shipped aliases where they exist. The `examples/` demo tools (e.g. `echo`) are excluded, matching the cordis catalog\'s packages-only scope.',
    '',
    '## Tool Package Map',
    '',
    'This table connects model-visible tool names to the plugin package and service seams behind them. Exact JSON Schemas follow in the package sections below.',
    '',
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    ...catalog.map(entry => `| \`${entry.pkg}\` | ${codeList(entry.schemas.map(schema => schema.name))} | ${codeList(entry.requires)} | ${codeList(entry.writes)} | ${codeList(entry.shippedNames)} | ${tableCell(entry.note)} |`),
    '',
  ]
  for (const entry of catalog) {
    lines.push(`<a id="${githubSlug(entry.pkg)}"></a>`, '', `## \`${entry.pkg}\``, '')
    for (const schema of entry.schemas) {
      // Collection validated that every harvested schema has a source.
      const source = entry.sources[schema.name] as string
      lines.push(...renderTool(schema, source))
    }
    if (entry.note) lines.push(entry.note, '')
  }
  return lines.join('\n')
}

/** CLI entry: default writes the catalog, `--check` fails if the committed copy
 * is stale. Guarded behind an entry-point check so importing this module for
 * tests neither regenerates the committed file nor calls process.exit. */
async function main(): Promise<void> {
  const content = render(await collectToolCatalog())
  if (process.argv.includes('--check')) {
    let committed: string | null = null
    try {
      committed = readFileSync(resolve(root, OUT), 'utf8')
    } catch {
      // Only ENOENT (not yet generated) is expected; a present-but-unreadable
      // file is not a state this repo produces. Either way the remedy is the
      // same — regenerate — so treat a read failure as "stale".
      committed = null
    }
    if (committed === content) {
      console.log(`gen-tool-catalog: ${OUT} is up to date.`)
      process.exit(0)
    }
    console.error(`gen-tool-catalog: ${OUT} is stale. Run \`pnpm run gen-tool-catalog\` and commit ${OUT}.`)
    const committedLines = committed?.split('\n') ?? []
    const generatedLines = content.split('\n')
    const lineCount = Math.max(committedLines.length, generatedLines.length)
    for (let index = 0; index < lineCount; index += 1) {
      if (committedLines[index] === generatedLines[index]) continue
      console.error(`gen-tool-catalog: first difference at line ${index + 1}`)
      console.error(`  committed: ${JSON.stringify(committedLines[index])}`)
      console.error(`  generated: ${JSON.stringify(generatedLines[index])}`)
      break
    }
    process.exit(1)
  }

  writePairedPage(resolve(root, OUT), content)
  console.log(`gen-tool-catalog: wrote ${OUT} and its Chinese page.`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  await main()
}
