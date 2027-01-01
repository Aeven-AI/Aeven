<!-- 由 scripts/gen-config-catalog.ts 生成——请勿手动编辑。
     运行 `pnpm run gen-config-catalog` 重新生成。 -->

# 插件配置目录

[English](config-catalog.md) | 中文

每个 `config:` 块均可由 `cordis.yml` 条目设置：针对每个可加载的 harness 包，原样列出其 `apply` 函数或服务构造函数接收的配置声明（包括 JSDoc），并附上所有引用类型——包内类型直接粘贴，其他类型则提供链接。粘贴的内容是插件声明的完整配置类型——运行时 schema 有意排除的字段是仅供运行时使用的 seam（其自身的 JSDoc 会如此说明），不能通过 `cordis.yml` 设置。这是以**部署**为轴的参考文档——插件作者所依据的连接方式请参阅各[子系统页面](subsystems/core.zh.md)中的生成 `cordis-surface` 区域，面向模型的工具 schema 请参阅[工具目录](tool-catalog.zh.md)，而 [subsystems/](subsystems/core.zh.md) 则记录了这些声明所引用的类型。

本文件根据源代码（`scripts/gen-config-catalog.ts`）生成，并由 `pnpm run verify-config-catalog`（`doc-sync` 的一部分）验证新鲜度——请勿手动编辑。声明块使用 `ts config-catalog` 围栏（doc-typecheck 会跳过它，因为单独引用导入项的声明无法独立编译）。生成器还会将运行时 schemastery schema 与粘贴的声明进行交叉核对——每个经 schema 验证的键（包括嵌套键）都必须能在声明的配置类型中找到——因此，粘贴内容无法隐藏加载器接受的字段。

`需要：` 行列出插件通过 `inject` 注入的服务键：其 `cordis.yml` 树还必须加载这些服务的提供者。范围限定为 harness 层级（`packages/`）；配置树还可能加载的 vendored cordis 插件（`hmr`、控制台日志记录器等）固定为上游源代码（参见 [vendoring policy](../vendor/README.md)），未收录于此目录。

<a id="aevenacp"></a>

## `@aeven/acp`

需要：`agents` · `llm` · `sessionPersistence` · `sessions`

```ts config-catalog
/** Plugin config: the provider/model selection used for each ACP-created agent. */
export interface AcpConfig {
  /** Provider route for created agents. */
  provider?: string
  /** Model name for created agents. */
  model?: string
  /** Maximum summaries returned by one session/list page. */
  sessionListPageSize?: number
  /** Runtime-only transport override; production uses stdio. */
  stream?: Stream
}
```

依赖：`Stream` （`@agentclientprotocol/sdk`）

来源：[`packages/acp/acp/src/index.ts`](../packages/acp/acp/src/index.ts)

<a id="aevenaeven-folder-sync"></a>

## `@aeven/aeven-folder-sync`

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /** Absolute directory of the Aeven folder on this device, such as `~/Documents/Aeven` expanded. */
  path: string
  /**
   * Whether each account keeps its own folder at `<path>/<account>` (default false: `path` belongs to the first
   * account of this device that attaches, and the others get none). A Host serving several accounts sets true.
   */
  perAccount: boolean
  /**
   * Whether this device lists itself as a hosted peer in the account's `file-sync/peers` document and shares the
   * folder with the devices listed there (default false). For a Host serving the account's readers that runs no
   * workspace file sync, which otherwise owns that document.
   */
  announcePeer: boolean
  /**
   * Whether the model's runtime context names the folder as the place for the files it makes for the user (default
   * true). A Host whose sessions cannot write the folder sets false.
   */
  advertise: boolean
  /**
   * This device's former folder of chats without a workspace, used before such chats worked in the Aeven folder's
   * `chats/`. The entries the account's own Sessions name are copied there once, in the background, without
   * overwriting a file, except an entry a Session of another account on this device also names; the folder's own files
   * stay. Every device then finds a path into it at the same place in its own Aeven folder. Omitted, nothing is copied.
   */
  legacyChats?: string
  /** How long after the account's folder is first shared the copy of {@link legacyChats} starts, in milliseconds. */
  legacyCopyDelayMs: number
  /**
   * The account's removable folders and their trash, which {@link AevenFolder.storage} lists. Omitted, this device
   * offers no storage management: a desktop's folder is the user's own.
   */
  storage?: StorageConfig | undefined
}

/** Where removable folders go and which folders are removable. */
export interface StorageConfig {
  /** Absolute directory holding each account's trash at `<trashPath>/<account>`, outside the Aeven folder. */
  trashPath: string
  /** Directory names of old file versions, removable wherever they lie in the folder, such as `.stversions`. */
  versionFolders: string[]
  /** Directory names of installed packages and caches, removable wherever they lie in the folder, such as `.cache`. */
  packageFolders: string[]
  /** Days a folder stays in the trash before it is deleted. */
  trashDays: number
  /** Interval between passes that delete expired trash entries of every account, in milliseconds. */
  sweepMs: number
  /** Most file system reads in flight while one operation lists and sizes an account's folders and trash. */
  readConcurrency: number
}
```

来源：[`packages/sync/aeven-folder-sync/src/index.ts`](../packages/sync/aeven-folder-sync/src/index.ts)

<a id="aevenagent-default-model"></a>

## `@aeven/agent-default-model`

```ts config-catalog
/** Composition entry for the default model selection. */
export interface Config {
  /** Registered provider route. */
  provider: string
  /** Provider-owned model id. */
  model: string
}
```

来源：[`packages/core/agent-default-model/src/index.ts`](../packages/core/agent-default-model/src/index.ts)

<a id="aevenagent-instructions"></a>

## `@aeven/agent-instructions`

需要：`sessionProjections`

```ts config-catalog
/** User-facing workspace instruction loader configuration. */
export interface Config {
  /** Aeven home containing the fixed user-global `AGENTS.md`; defaults to `$AVN_HOME` or `~/.aeven`. */
  avnHome?: string
  /** Directory entries that identify the project root while walking upward from the session cwd. */
  projectRootMarkers?: string[]
  /**
   * UTF-8 byte cap for each instruction chain (user-global, project) within one
   * rendered baseline or dynamic batch, so a baseline or batch holding both
   * chains is at most twice this size; non-positive or non-finite disables loading.
   */
  maxBytes: number
  /** Maximum UTF-8 bytes read from one instruction file; larger files are ignored. */
  maxSourceBytes?: number
  /**
   * Ordered same-directory project candidates; every existing file loads, with
   * per-directory trimmed-content duplicates collapsed to the earliest candidate.
   */
  instructionFileCandidates?: string[]
  /**
   * Ordered same-directory local-overlay candidates loaded after the base files
   * under the same per-directory trimmed-content dedup; empty disables the overlay.
   */
  localInstructionFileCandidates?: string[]
}
```

来源：[`packages/context/agent-instructions/src/config.ts`](../packages/context/agent-instructions/src/config.ts)

<a id="aevenagent-loop"></a>

## `@aeven/agent-loop`

需要：`agents` · `sessions` · `llm` · `tools` · `systemPrompt` · `sessionProjections`

```ts config-catalog
/** Agent-loop plugin configuration. */
export interface Config {
  /**
   * Maximum parallel-safe calls in flight per agent step. `1` is serial;
   * omission defaults to {@link DEFAULT_MAX_PARALLEL_TOOL_CALLS}.
   */
  maxParallelToolCalls?: number
  /** Agents created or resumed at plugin startup. */
  agents: (AgentOptions & {
    /** Stable config label used in logs and as the fresh combined-id prefix. */
    id: string
    /** Optional stable identity; remounts resume its materialized history, while first use creates it fresh. */
    sessionId?: SessionId
    /** Optional workspace for a fresh session. */
    cwd?: string
    /** Persisted session to resume instead of creating a fresh session. */
    resumeSessionId?: SessionId
  })[]
}
```

依赖：[`AgentOptions`](subsystems/core.zh.md) · [`SessionId`](subsystems/core.zh.md)

来源：[`packages/core/agent-loop/src/index.ts`](../packages/core/agent-loop/src/index.ts)

<a id="aevenagent-presets"></a>

## `@aeven/agent-presets`

需要：`loader` · `sessionProjections`

```ts config-catalog
/** Plugin config: which preset is the default, and where presets live. */
export interface Config {
  /** Preset id mounted when a caller names none. Missing at mount time fails loud. */
  default: string
  /** Scanned roots in precedence order; an earlier root wins a duplicate id. */
  roots: PresetRoot[]
  /**
   * Prepend this package's bundled shipped presets as a `system` root, before
   * every configured root, so the shipped set always mounts and wins a
   * duplicate id. The default survives a whole-`config` patch replacement;
   * only an explicit `false` — a deployment supplying purely its own presets,
   * or an embedder using the roster as bare machinery — drops the set.
   */
  includeShippedRoot: boolean
  /**
   * Append the harness home's `USER_PRESET_DIR` as a `user` root, after every
   * configured root. False mounts a roster without the derived writable root.
   */
  includeUserRoot: boolean
  /**
   * Patch rows applied to every composition this roster mounts, with the
   * semantics of a profile's `cordis.patch.yml`: a row targets a composition
   * row by id and replaces its whole `config`, or sets `disabled`, or inserts
   * rows. A deployment that must withhold a capability from every session,
   * such as a hosted Host that runs no commands on its own machine, states it
   * here instead of forking the composition.
   */
  patches?: PatchOptions[]
}

/** One directory scanned for preset subdirectories. */
export interface PresetRoot {
  /** Directory holding one subdirectory per preset; a leading `~` expands. */
  path: string
  /** Trust recorded on every preset discovered under this root. */
  trust: PresetTrust
}

/**
 * Where a preset's composition came from. A `system` preset ships with the
 * deployment; a `user` preset was authored locally, by a person or by an
 * agent, and therefore carries the same trust as shell access.
 */
export type PresetTrust = 'system' | 'user'
```

依赖：`PatchOptions` （`@deepseek-ai/cordis-plugin-include`）

来源：[`packages/preset/agent-presets/src/preset.ts`](../packages/preset/agent-presets/src/preset.ts)

<a id="aevenagent-team"></a>

## `@aeven/agent-team`

需要：`sessions` · `sessionProjections` · `subagents`

```ts config-catalog
/** Task-board deployment limits. */
export interface Config {
  /** Maximum non-deleted tasks retained by one board. */
  readonly maxTasks: number
}
```

来源：[`packages/team/agent-team/src/types.ts`](../packages/team/agent-team/src/types.ts)

<a id="aevenagent-tool-presentation"></a>

## `@aeven/agent-tool-presentation`

需要：`tools`

```ts config-catalog
/** Plugin config. */
export interface Config {
  /**
   * The form this agent's model sees. `native` sends every visible schema,
   * `ptc` sends only `run_code` plus a generated SDK, `both` sends both.
   * Required rather than defaulted: the deployment default is what a preset
   * without this row already gets, so an omitted value would mean the row was
   * composed for nothing.
   */
  mode: ToolPresentationMode
}
```

依赖：[`ToolPresentationMode`](subsystems/tools.zh.md)

来源：[`packages/core/agent-tool-presentation/src/index.ts`](../packages/core/agent-tool-presentation/src/index.ts)

<a id="aevenapi-gateway"></a>

## `@aeven/api-gateway`

需要：`typert`

```ts config-catalog
/** Gateway transport configuration. */
export interface Config {
  /** WebSocket Ping interval from 1 through 2,147,483,647 milliseconds. @default 10000 */
  readonly websocketHeartbeatIntervalMs?: number
  /** Per-message compression for the Remote stream WebSocket; `'none'` disables the extension. @default 'deflate' */
  readonly websocketCompression?: 'none' | 'deflate'
}
```

来源：[`packages/api/gateway/src/index.ts`](../packages/api/gateway/src/index.ts)

<a id="aevenapi-job-controller"></a>

## `@aeven/api-job-controller`

需要：`jobs` · `typert`

```ts config-catalog
/** Job Controller deployment policy. */
export interface Config {
  /** Coalescing window after a registry commit before the next rows or output read, in milliseconds (default 100). */
  readonly observeFlushMs?: number
  /** Soft byte budget per observation output frame (default 65536); one larger chunk ships whole. */
  readonly observeMaxFrameBytes?: number
  /** Most jobs per session shared with the account's other devices, newest first (default 50). */
  readonly shareMaxJobs?: number
  /** Longest job label shared with the account's other devices, in characters (default 2000); a longer one is cut. */
  readonly shareLabelChars?: number
  /** Output tail shared per job another device watches, in bytes (default 16384). */
  readonly shareOutputBytes?: number
  /** Shortest interval between two publications of watched output, in milliseconds (default 1000). */
  readonly shareOutputMs?: number
  /**
   * How long one watch keeps a job's output shared, in milliseconds (default 30000); a device following the job
   * renews its watch three times per period.
   */
  readonly shareWatchMs?: number
}
```

来源：[`packages/api/job-controller/src/index.ts`](../packages/api/job-controller/src/index.ts)

<a id="aevenapi-memory-manager"></a>

## `@aeven/api-memory-manager`

需要：`typert` · `memory` · `identityUsers` · `sessionQuery`

```ts config-catalog
/** Service configuration. */
export interface Config {
  /** Budget of one memory provider read or write, in milliseconds. */
  timeoutMs: number
  /** Largest memory page one request may ask for. */
  maxPageSize: number
}
```

来源：[`packages/memory/api-memory-manager/src/index.ts`](../packages/memory/api-memory-manager/src/index.ts)

<a id="aevenapi-motion"></a>

## `@aeven/api-motion`

需要：`connection`

```ts config-catalog
/** Route configuration. */
export interface Config {
  /** Quality of the video rendered for an earlier film. */
  exportQuality: MotionQuality
  /**
   * How long one request waits for its render, in milliseconds, before answering 202 with the render's progress;
   * keeps each request inside a proxy's read timeout.
   */
  exportWaitMs: number
}
```

依赖：[`MotionQuality`](../packages/motion/motion/src/index.ts)

来源：[`packages/motion/api-motion/src/index.ts`](../packages/motion/api-motion/src/index.ts)

<a id="aevenapi-session-controller"></a>

## `@aeven/api-session-controller`

需要：`agentDefaultModel` · `agents` · `attachments` · `llm` · `sessions` · `sessionProjections` · `sessionQuery` · `typert` · `workspaceRegistry`

```ts config-catalog
/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Permit fingerprint-only image reads; shared hosted deployments require a session instead. */
  readonly directImageReads?: boolean
  /**
   * Serve `/api/file`, which reads any absolute path the composed filesystem lets the Host read (default true). A
   * Host serving several accounts turns it off; their readers reach files through the Session-scoped
   * `/api/workspace-file` route instead.
   */
  readonly pathReads?: boolean
  /**
   * How long an approval or question nobody answered on the device running the turn waits for another device of
   * the account to answer, in milliseconds.
   */
  readonly remoteAnswerMs?: number
  /**
   * Pause before an approval or question no client took is offered to the clients again, in milliseconds, so a
   * window that connects or reloads while it is pending still receives it.
   */
  readonly interactionRetryMs?: number
  /**
   * How long a turn another device of the account finished keeps showing as running while the turn's end has not
   * arrived in this Host's copy of the log, in milliseconds. That device clears its running state at once and its
   * events follow; past this time the turn shows as stopped.
   */
  readonly remoteTurnEndMs?: number
}
```

来源：[`packages/api/session-controller/src/index.ts`](../packages/api/session-controller/src/index.ts)

<a id="aevenapi-settings-controller"></a>

## `@aeven/api-settings-controller`

```ts config-catalog
/** Native document-opening policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /**
   * Whether browser callers may write settings and credentials. The settings
   * document and the credential store belong to the Host, so on a Host that
   * serves accounts of different people a write by one would apply to every
   * other; such a deployment sets `false`, which reports the surface read-only
   * and refuses every write with `settings/read-only`. Defaults to `true`.
   */
  readonly writable?: boolean
}
```

来源：[`packages/api/settings-controller/src/index.ts`](../packages/api/settings-controller/src/index.ts)

<a id="aevenapi-speech-to-text"></a>

## `@aeven/api-speech-to-text`

需要：`speechToText` · `typert`

```ts config-catalog
/** Limits applied before decoding or calling a provider. */
export interface Config {
  /** Maximum decoded WAV bytes per request. */
  maxAudioBytes: number
  /** Maximum PCM recording duration in seconds. */
  maxDurationSeconds: number
}
```

来源：[`packages/speech/api-speech-to-text/src/index.ts`](../packages/speech/api-speech-to-text/src/index.ts)

<a id="aevenapi-sync-controller"></a>

## `@aeven/api-sync-controller`

需要：`typert` · `sync` · `identityUsers`

```ts config-catalog
/** Service configuration. */
export interface Config {
  /** Origin of the Aeven site that serves the passkey page, such as `https://aeven.io`. */
  siteUrl: string
  /** How long a passkey step waits for the page's result, in milliseconds. */
  passkeyMs: number
  /** Pause between two collection attempts of a passkey result, in milliseconds. */
  passkeyPollMs: number
}
```

来源：[`packages/api/sync-controller/src/index.ts`](../packages/api/sync-controller/src/index.ts)

<a id="aevenapi-terminal-controller"></a>

## `@aeven/api-terminal-controller`

需要：`subprocess` · `sandboxPolicy` · `typert`

```ts config-catalog
/** Deployment limits, an optional shell profile, and where a Session's user shells run. */
export interface Config {
  /**
   * Run a Session's user shells on this Host's own execution providers, in this device's folder for the Session's
   * workspace, without resuming its Agent; the shells then live as long as the Host. A desktop Host, whose providers
   * are the user's own machine, enables it, and so does a hosted Host with `confineShells`, whose shells start in the
   * account's jail: a conversation it holds only as a synced copy, or one another device runs, still opens a terminal,
   * and a handover to another device leaves its shells running. A Host that runs each Session in its Agent's sandbox
   * leaves it off, and its shells start in that sandbox and end with the Agent.
   */
  readonly hostShells: boolean
  /**
   * Start each user shell in the execution environment's sandbox (`ctx.sandbox`), writable in its working directory
   * and keeping its terminal as its own. A Host serving many accounts enables it, so a shell reaches only what its
   * account's jail grants; with no sandbox provider in the execution environment, the shell is refused.
   */
  readonly confineShells: boolean
  /** Explicit shell profile; omission uses the execution environment's default shell. */
  readonly shell?: {
    /** Executable path or PATH name, verified by the subprocess provider. */
    path: string
    /** User-visible profile name. */
    name: string
    /** Arguments passed to the interactive shell. */
    args: string[]
  } | undefined
  /** Executable names or paths checked for the new-terminal shell selector. */
  readonly shellCandidates: string[]
  /** Maximum retained terminals and pending allocations per Session. */
  readonly maxTerminals: number
  /** Maximum terminal width in columns. */
  readonly maxCols: number
  /** Maximum terminal height in rows. */
  readonly maxRows: number
  /** Screen history rows retained for reconnecting clients. */
  readonly scrollback: number
  /** Maximum queued UTF-8 frame bytes per output follower before disconnection. */
  readonly maxBufferedBytes: number
  /** Maximum UTF-8 bytes in one input request. */
  readonly maxInputBytes: number
  /** Maximum UTF-8 bytes of screen text returned by one model read. */
  readonly maxToolOutputBytes: number
  /** Provider process-termination grace period in milliseconds. */
  readonly disposeGraceMs: number
  /** Continuous confirmed idle time without window holds before reclamation; zero disables reclamation. */
  readonly unattendedTimeoutMs: number
  /** Interval between unattended shell and process observations. */
  readonly activityPollIntervalMs: number
  /** Delay before retrying failed owned terminal cleanup. */
  readonly cleanupRetryMs: number
  /** Columns of a shell the model opens, until the pane that shows it fits it to its width. */
  readonly openCols: number
  /** Rows of a shell the model opens, until the pane that shows it fits it to its height. */
  readonly openRows: number
  /** How long a model open waits for the window showing the Session to open its Terminal pill, and a send or close for its pointer. */
  readonly showTimeoutMs: number
}
```

来源：[`packages/api/terminal-controller/src/index.ts`](../packages/api/terminal-controller/src/index.ts)

<a id="aevenapi-text-to-speech"></a>

## `@aeven/api-text-to-speech`

需要：`textToSpeech` · `typert`

```ts config-catalog
/** Limits applied before calling a provider. */
export interface Config {
  /** Maximum characters of one synthesized utterance. */
  maxTextChars: number
}
```

来源：[`packages/speech/api-text-to-speech/src/index.ts`](../packages/speech/api-text-to-speech/src/index.ts)

<a id="aevenapi-workspace-controller"></a>

## `@aeven/api-workspace-controller`

需要：`typert` · `workspaceRegistry`

```ts config-catalog
/** Workspace Controller configuration. */
export interface Config {
  /**
   * Whether callers may give a Workspace a directory of this Host, by creating
   * one over a path or binding one. A Host that serves accounts of different
   * people sets `false`: a directory there would expose the Host's own files,
   * so its Workspaces are created by title and carry none. Defaults to `true`.
   */
  readonly folders?: boolean
}
```

来源：[`packages/api/workspace-controller/src/index.ts`](../packages/api/workspace-controller/src/index.ts)

<a id="aevenapi-workspace-files"></a>

## `@aeven/api-workspace-files`

需要：`fs` · `sandboxPolicy` · `typert`

```ts config-catalog
/** Deployment caps on one listing, one preview page and one search. */
export interface Config {
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
  /** Lines in one preview page; a longer file is reported not at EOF. */
  readonly maxLines: number
  /** Inclusive byte cap on one preview page; a longer page is cut at the last whole character within it and reported not at EOF. */
  readonly maxBytes: number
  /** Cap on the hits one search returns. */
  readonly searchMaxHits: number
  /** Cap on the directories one search lists before it stops. */
  readonly searchMaxDirectories: number
  /** Directory names a search never descends into, which listings mark ignored and the change stream leaves out. */
  readonly searchSkip: string[]
  /**
   * Whether file previews stay inside the workspace like listings and
   * searches do (default false: a preview follows the file tools' read
   * access). A Host whose readers must not see its own files sets true.
   */
  readonly confineReads?: boolean
  /** Inclusive byte cap on one file `/api/workspace-file` serves; a larger file is refused with `413`. */
  readonly maxFileBytes: number
  /** Inclusive byte cap on one file `POST /api/workspace-file` receives; a larger body is refused with `413`. */
  readonly maxUploadBytes: number
  /** Inclusive byte cap on one file the editor opens or saves whole; a larger file opens as a read-only view. */
  readonly maxEditBytes: number
  /** The longest line, in characters, the source view shows whole; a file with a longer line opens read-only, its long lines shortened. */
  readonly maxLineChars: number
  /** Inclusive byte cap on the text of one read-only view; a view that reaches it stops and is reported incomplete. */
  readonly maxViewBytes: number
  /** The folder earlier file versions are kept in; empty (the default) keeps none. */
  readonly historyDir: string
  /**
   * The file that keeps, across restarts, where each idle conversation's stored log says it ran, by stored revision;
   * empty (the default) keeps them in memory only.
   */
  readonly placesFile: string
  /** Versions kept per file; the oldest go first. */
  readonly historyMaxVersions: number
  /** Inclusive byte cap on one kept version; a larger file keeps none. */
  readonly historyMaxBytes: number
  /** How long after a change by the same author another change counts as the same burst, which keeps one version. */
  readonly historyCoalesceMs: number
  /**
   * Most files a conversation produced, newest first, whose content each turn keeps before its first tool runs, so a
   * command that changes one leaves the version it replaced; 0 keeps none.
   */
  readonly historyTurnFiles: number
  /** How long `sidebar_files` waits for the window showing the Session to answer one action. */
  readonly showTimeoutMs: number
  /** How long a turn's first step waits for the window showing the Session to report its Files tabs before it proceeds without them. */
  readonly statusTimeoutMs: number
  /** Delay gathering a burst of filesystem changes into one change-stream batch. */
  readonly watchDelayMs: number
  /**
   * How long a workspace stays watched after its last change-stream reader left, so a reader who returns within that
   * time, as one who switches tabs or chats does, waits for no new watch. Where the platform has no recursive watch
   * of its own a new watch walks every folder of the workspace. 0 closes the watch with its last reader.
   */
  readonly watchKeepMs: number
  /** Cap on the entries one delete confirmation counts inside a folder. */
  readonly countMaxItems: number
  /**
   * Longest wait for the workspace syncs to bring a Session's workspace here when a reader opens its explorer or reads
   * a file this device does not hold yet; the transfer goes on after the wait ends.
   */
  readonly arrivalWaitMs: number
}
```

来源：[`packages/api/workspace-files/src/index.ts`](../packages/api/workspace-files/src/index.ts)

<a id="aevenattachment-local"></a>

## `@aeven/attachment-local`

```ts config-catalog
/** Local attachment backend configuration. */
export interface Config {
  /** Explicit harness home; omitted follows `AVN_HOME`, then `~/.aeven`. */
  avnHome?: string
  /** Maximum encoded bytes accepted for one submitted image. Default: 20 MiB. */
  maxImageBytes?: number
  /** Maximum image count accepted in one submitted message. Default: 20. */
  maxImagesPerMessage?: number
  /** Maximum aggregate encoded image bytes accepted in one submitted message. Default: 200 MiB. */
  maxMessageImageBytes?: number
  /** Maximum intrinsic width multiplied by height accepted for one submitted image. Default: 64,000,000. */
  maxImagePixels?: number
  /** Maximum intrinsic width and maximum intrinsic height accepted for one submitted image. Default: 65535px. */
  maxImageDimension?: number
  /** Total-pixel budget of the stored provider-independent normalized image. */
  normalizedImageMaxPixels?: number
  /** Long-edge pixel cap of the stored provider-independent normalized image, applied after the total-pixel budget. */
  normalizedImageMaxDimension?: number
  /**
   * Encoded-byte target of the stored provider-independent normalized image;
   * the smallest quality-ladder output is kept when no quality fits.
   */
  normalizedImageMaxBytes?: number
  /** Maximum simultaneous normalization or request-image transformations in this service instance. */
  imageCompressionConcurrency?: number
  /** Maximum original bytes of one uploaded file. Default: 50 MiB. */
  maxFileBytes?: number
  /** Maximum bytes of one file a tool produced on disk; uploads keep `maxFileBytes`. Default: 4 GiB. */
  maxProducedFileBytes?: number
  /** Maximum files in one prompt. Default: 10. */
  maxFilesPerMessage?: number
  /** Maximum aggregate original file bytes in one prompt. Default: 200 MiB. */
  maxMessageFileBytes?: number
  /** Lifetime of an unclaimed file upload in milliseconds. Default: one hour. */
  uploadTtlMs?: number
  /**
   * How long the copies a newer copy of the same produced file replaced gather before one collection pass, which reads
   * every stored log, removes those no log still names. Default: ten minutes.
   */
  replacedCopyDelayMs?: number
}
```

来源：[`packages/attachment/attachment-local/src/index.ts`](../packages/attachment/attachment-local/src/index.ts)

<a id="aevenautomations"></a>

## `@aeven/automations`

需要：`storageDomain` · `agents` · `sessions` · `agentDefaultModel` · `agentPresets` · `permissionPresets` · `workspaceRegistry` · `identityUsers` · `connection` · `webServer` · `tools` · `sessionTitle`

```ts config-catalog
/** Deployment limits for unattended local agent work. */
export interface Config {
  /**
   * Most runs of one account that may execute at once on this Host; that account's next queued run starts when one
   * of them finishes. Each account counts only its own runs. Absent, every queued run starts at once.
   */
  readonly maxConcurrentRunsPerAccount?: number
  /** Budget of one run in minutes, counted from its start; a run still active at the deadline is cancelled. */
  readonly runTimeoutMinutes: number
  /**
   * Grace in minutes after a scheduled instant during which that occurrence may still start; a later one
   * is admitted as skipped, and `0` skips any occurrence whose instant has passed.
   */
  readonly misfireGraceMinutes: number
  /** Finished run records kept per owner; older ones are archived and removed, while queued and running records are never pruned. */
  readonly historyLimit: number
  /** Display title of the built-in workspace that holds every run conversation. */
  readonly workspaceTitle: string
  /**
   * Largest inbound trigger request accepted, in bytes. A larger request is refused
   * before it is read, and the accepted body becomes the run's untrusted payload.
   */
  readonly webhookMaxBodyBytes: number
  /**
   * Largest GitHub delivery accepted on a bot's GitHub endpoint, in bytes. The run reads a summary of the delivery
   * cut at `webhookMaxBodyBytes` characters, never the whole body.
   */
  readonly githubMaxBodyBytes: number
  /** Most occurrences of one `overlap: queue` bot that wait at once; a further one is recorded as skipped. */
  readonly queueDepth: number
  /** Days a saved approval answers before the next run asks again; absent saves approvals without an end. */
  readonly grantLifetimeDays?: number
  /** Seconds between two checks of a watched mail account for new email; each check is a search, not a model turn. */
  readonly mailPollSeconds: number
  /**
   * Seconds between two reads of an owner's calendars for calendar triggers; each read is one event listing per
   * connected calendar, not a model turn. A read covers the events that fire before the read after next, so a moved
   * or new event fires on time once a read has seen it.
   */
  readonly calendarPollSeconds: number
  /** Seconds between two checks of a linked WhatsApp number a bot waits on; each reads this Host's own copy of its messages. */
  readonly whatsappPollSeconds: number
  /** Most times one person's WhatsApp messages wake one bot in an hour, so two automatic answers never go on forever. */
  readonly whatsappWakesPerHour: number
  /**
   * What this Host is and which device capabilities its runs can use. A `cloud` Host runs the definitions that
   * need nothing from a computer; a `device` Host runs the ones whose requirements it provides.
   */
  readonly placement: {
    /** `cloud` for a Host on Aeven's infrastructure, `device` for one on the owner's computer. */
    readonly kind: HostProfile['kind']
    /** The device capabilities runs on this Host can use: any of `files`, `browser`, and `computer-use`. */
    readonly provides: DeviceCapability[]
  }
  /** How this device claims one automation for its scheduled runs while account sync serves its owner. */
  readonly sync: {
    /** Lifetime requested on each renewal of an automation's claim, in milliseconds. */
    readonly leaseTtlMs: number
    /** Interval between renewals of that claim, in milliseconds. */
    readonly leaseRenewMs: number
    /**
     * How long after a scheduled instant a `device` Host waits before it admits a run that the account's
     * cloud Host should have admitted, in milliseconds.
     */
    readonly fallbackDelayMs: number
  }
}

/** What one Host of an account is and offers, as the account's other Hosts read it. */
export interface HostProfile {
  /** `cloud` for a Host on Aeven's infrastructure, `device` for one on the owner's computer. */
  readonly kind: 'cloud' | 'device'
  /** The device capabilities runs on this Host can use. */
  readonly provides: readonly DeviceCapability[]
  /** The Host's device id in the account's vault; absent on a Host registered by a build that did not record it. */
  readonly device?: HostDevice | undefined
}

/** Something a task needs from one of its owner's own computers; everything else is available on every Host. */
export type DeviceCapability = 'files' | 'browser' | 'computer-use'

/** A device's id in its account's sync vault. */
export type HostDevice = NonNullable<SyncStatus['device']>
```

依赖：[`SyncStatus`](../packages/sync/sync/src/index.ts)

来源：[`packages/core/automations/src/index.ts`](../packages/core/automations/src/index.ts)

<a id="aevenbash-edit-guard"></a>

## `@aeven/bash-edit-guard`

需要：`tools`

```ts config-catalog
/** Plugin configuration; every field is changeable from `cordis.yml`. */
export interface Config {
  /** Shell tool names whose commands are checked. */
  tools: string[]
  /** File extensions, without the dot, that count as source files. */
  sourceExtensions: string[]
}
```

来源：[`packages/guard/bash-edit-guard/src/index.ts`](../packages/guard/bash-edit-guard/src/index.ts)

<a id="aevenbash-local"></a>

## `@aeven/bash-local`

需要：`subprocess`

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /** Default working directory for commands (default: process.cwd()). */
  cwd?: string
  /** Default foreground timeout in milliseconds. */
  timeoutMs?: number
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs?: number
  /** Per-stream in-memory output cap; overflow spills to a temp file when `spillOutput` is on. */
  maxOutputBytes?: number
  /**
   * Write a stream that outgrows `maxOutputBytes` to a file in the Host's temp directory (default true). The file stays
   * until the Host exits. Off, a long stream keeps only its in-memory tail, for Hosts whose commands cannot read the
   * Host's temp directory or whose disk must not grow with command output.
   */
  spillOutput?: boolean
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes?: number
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs?: number
}
```

来源：[`packages/shell/bash-local/src/index.ts`](../packages/shell/bash-local/src/index.ts)

<a id="aevenbash-sandbox"></a>

## `@aeven/bash-sandbox`

需要：`subprocess` · `sandbox` · `sandboxPolicy`

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@aeven/sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The runner
 * choice is likewise the `ctx.sandbox` provider's config, not this executor's.
 */
export type Config = LocalConfig
```

依赖：[`LocalConfig`](#aevenbash-local)

来源：[`packages/shell/bash-sandbox/src/index.ts`](../packages/shell/bash-sandbox/src/index.ts)

<a id="aevenbrowser-chromium"></a>

## `@aeven/browser-chromium`

```ts config-catalog
/** Where the browser runs and what it stores. */
export interface Config {
  /**
   * Executable of any Chromium-based browser. A blank or omitted value uses
   * `AVN_CHROME_PATH`, then the first platform install of Chrome, Chromium,
   * Chrome Canary, Edge, Brave, Vivaldi, or Opera. None found leaves the host up.
   */
  executablePath?: string
  /** Remote debugging port; chrome-devtools-mcp's `--browserUrl` names the same one. */
  port: number
  /** Profile directory. Omit for `<AVN_HOME>/runtime/chrome-profile`. */
  userDataDir?: string
  /**
   * MCP server whose tools drive this browser (chrome-devtools-mcp attached with
   * `--browserUrl` to `port`); a call to one of them launches the browser first
   * when it is not answering. Empty disables the launch-on-call.
   */
  mcpServerName: string
  /** Launch during plugin start when an executable is found. A missing browser does not fail the host. */
  launchOnStart: boolean
}
```

来源：[`packages/web/browser-chromium/src/index.ts`](../packages/web/browser-chromium/src/index.ts)

<a id="aevencapability"></a>

## `@aeven/capability`

```ts config-catalog
/** Service configuration. */
export interface Config {
  /** Absolute directory holding one subdirectory per owner. */
  root: string
  /** Successful executions of the current revision needed to become trusted; at least one must be verified. */
  trustAfter: number
  /** Consecutive failed executions of the current revision that degrade a capability, or retire a candidate. */
  degradeAfter: number
}
```

来源：[`packages/capability/capability/src/index.ts`](../packages/capability/capability/src/index.ts)

<a id="aevenclient-connection"></a>

## `@aeven/client-connection`

需要：`credentials`

```ts config-catalog
/** Plugin config: the deployment's non-loopback serving authorities. */
export interface ConnectionConfig {
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The /api trust fence refuses any
   * request whose Host is neither loopback nor listed here, so a
   * non-loopback (`0.0.0.0`) deployment must declare the names it is reached
   * by; the Web runtime derives LAN IP literals from an active all-interface
   * bind. An entry that is not a bare, canonical authority fails plugin load.
   */
  trustedHosts?: string[]
  /** Absolute browser-session lifetime in days. Default: 30. */
  cookieMaxAgeDays?: number
  /** Maximum buffered JSON body for every `/api` request. Default: 300 MiB. */
  maxRequestBodyBytes?: number
}
```

来源：[`packages/client/connection/src/index.ts`](../packages/client/connection/src/index.ts)

<a id="aevenclient-hmr"></a>

## `@aeven/client-hmr`

需要：`clientModules` · `webServer`

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /** Bundle stat-poll interval in milliseconds (default 500, the build-side watcher's polling default). */
  pollIntervalMs?: number
}
```

来源：[`packages/client/hmr/src/index.ts`](../packages/client/hmr/src/index.ts)

<a id="aevenclient-modules"></a>

## `@aeven/client-modules`

需要：`loader`

```ts config-catalog
/** Startup combo partitioning policy. */
export interface Config {
  /**
   * Maximum generated JavaScript bytes per initial combo when one bundle fits;
   * oversized bundles stand alone. @default 786432
   */
  readonly maxInitialBatchBytes?: number
}
```

来源：[`packages/client/modules/src/index.ts`](../packages/client/modules/src/index.ts)

<a id="aevenclient-ui-imagine"></a>

## `@aeven/client-ui-imagine`

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /**
   * Origin serving `slide-templates/` and `cv-templates/` in full, such as `https://chat.aeven.io`. Set by a
   * deployment whose own web assets hold only each template's cover; unset, every picture comes from the page's
   * own assets.
   */
  templatePicturesUrl?: string
}
```

来源：[`packages/client/ui-imagine/src/index.ts`](../packages/client/ui-imagine/src/index.ts)

<a id="aevencloud-meter"></a>

## `@aeven/cloud-meter`

需要：`credentials`

```ts config-catalog
/** Where reports go, how often, and which turns are already billed through inference. */
export interface Config {
  /** Aeven API origin, e.g. `https://aeven.io`. */
  apiUrl: string
  /**
   * Credentials holding each owner's Aeven session, presented in order until the API accepts one; defaults to
   * `['AEVEN_TOKEN']`. A deployment that stores each account's refresh token names it here as well, so reports and quotes
   * keep working while no browser of the account renews its access token.
   */
  credentialRefs?: string[]
  /** Milliseconds between sends of the queued reports. */
  flushIntervalMs?: number
  /** Milliseconds a quote of an owner's funding stays fresh. */
  quoteTtlMs?: number
  /** Directory whose direct children are account folders named by owner; omitted, storage is not metered. */
  accountsRoot?: string
  /** Milliseconds between storage measurements of every account folder. */
  storageIntervalMs?: number
  /**
   * Providers whose turns the Aeven API already bills as inference; a turn on any other provider is metered. Defaults to
   * the provider `@aeven/llm-aeven` registers, read from its own constant so a rename there cannot bill Aeven turns.
   */
  billedProviders?: string[]
  /** Most reports kept per owner while the API is unreachable; older reports are dropped first. */
  maxQueuedPerOwner?: number
  /**
   * File that keeps the unsent reports across Host restarts, written whenever they change and read at start. Omitted,
   * they live in memory, and a restart loses those the API has not taken.
   */
  queueFile?: string
  /**
   * Milliseconds before reports go out again under credentials the API refused without calling the account signed out;
   * changed credentials send at once.
   */
  refusedRetryMs?: number
  /** Most owners whose reports are sent, or whose folders are measured, at once. */
  accountConcurrency?: number
}
```

来源：[`packages/host/cloud-meter/src/index.ts`](../packages/host/cloud-meter/src/index.ts)

<a id="aevencode-runtime-worker-thread"></a>

## `@aeven/code-runtime-worker-thread`

```ts config-catalog
/** Plugin config: every execution cap, changeable from `cordis.yml` (no hardcoded tunables). */
export interface Config {
  /**
   * Busy-time budget in milliseconds: the run fails with kind `'timeout'`
   * once the worker's MEASURED event-loop active time
   * (`worker.performance.eventLoopUtilization()`) exceeds this. Metering
   * measured busy time — not wall time, not host-side pending-call
   * bookkeeping — is what makes the budget both fair (a program awaiting a
   * slow tool accrues nothing) and ungameable (a hot loop accrues whether
   * or not a decoy dispatch is in flight).
   */
  computeMs?: number
  /**
   * Wall-clock ceiling in milliseconds; never pauses for anything. The
   * backstop for what busy-time cannot see (a program awaiting a promise
   * nobody will resolve). At most `2_147_483_647` (Node's maximum
   * `setTimeout` delay, about 24.9 days): a longer value is rejected at load
   * because `setTimeout` would clamp it to 1 ms.
   */
  maxWallMs?: number
  /**
   * Hard cap for serialized log-array, completion-value, and failure-message payloads;
   * fixed result-envelope syntax is excluded.
   */
  maxOutputBytes?: number
  /** The worker's max old-generation heap in MiB (`resourceLimits`); overflow kills the worker, surfacing as kind `'worker-exit'`. */
  maxOldGenerationSizeMb?: number
}
```

来源：[`packages/code-runtime/code-runtime-worker-thread/src/index.ts`](../packages/code-runtime/code-runtime-worker-thread/src/index.ts)

<a id="aevencompaction-basic"></a>

## `@aeven/compaction-basic`

需要：`llm` · `tokenMeter` · `sessions`

```ts config-catalog
/** Basic compaction configuration with an optional exact-target policy table. */
export interface BasicCompactionConfig extends CompactionPolicyConfig {
  /** Exact provider/model overrides; duplicate targets fail plugin load. */
  modelPolicies?: ModelCompactPolicyConfig[]
  /** Enable automatic step-boundary pressure and overflow-recovery listeners. Defaults to `true`. */
  auto?: boolean
}

/** Policy fields shared by the default policy and exact model overrides. */
export interface CompactionPolicyConfig {
  /** Compact at this fraction of the model's context window. Defaults to `0.8`. */
  thresholdRatio?: number
  /** Recent context retained as a fraction of the model's window. Defaults to `0.16`. */
  retainRatio?: number
  /** Absolute recent-context budget; mutually exclusive with `retainRatio`. */
  retainTokens?: number
  /** Summary provider; set together with `summarizationModel`, or inherit the conversation target. */
  summarizationProvider?: string
  /** Summary model; set together with `summarizationProvider`, or inherit the conversation target. */
  summarizationModel?: string
  /** Provider generation cap for summarization. Defaults to `8192`. */
  maxTokens?: number
  /**
   * Extra attempts after the first compaction when pressure remains above threshold. A range that is only an earlier
   * checkpoint is never compacted again. Defaults to `1`.
   */
  compactionRetries?: number
  /**
   * Maximum retries after a provider rejection compaction can resolve — an
   * outgrown context window or more message entries than the endpoint accepts;
   * `0` disables recovery. Defaults to `1`.
   */
  maxOverflowRetries?: number
}

/** Exact provider/model override merged over the default compaction policy. */
export interface ModelCompactPolicyConfig extends CompactionPolicyConfig {
  /** Registered provider route to match. */
  provider: string
  /** Exact routed model id to match within `provider`. */
  model: string
}
```

来源：[`packages/compaction/compaction-basic/src/types.ts`](../packages/compaction/compaction-basic/src/types.ts)

<a id="aevencompaction-tool-result-pruner"></a>

## `@aeven/compaction-tool-result-pruner`

需要：`tokenMeter`

```ts config-catalog
/** Character-budget policy for deterministic tool-result pruning. */
export interface ToolResultPruneConfig {
  /** Prune when total text exceeds this many Unicode code points. Defaults to `8192`. */
  thresholdChars?: number
  /** Maximum leading Unicode code points retained. Defaults to `4096`. */
  headChars?: number
  /** Maximum trailing Unicode code points retained. Defaults to `1024`. */
  tailChars?: number
}
```

来源：[`packages/compaction/compaction-tool-result-pruner/src/types.ts`](../packages/compaction/compaction-tool-result-pruner/src/types.ts)

<a id="aevencomputer-use-cua-driver-mcp"></a>

## `@aeven/computer-use-cua-driver-mcp`

需要：`computerUse` · `tools`

```ts config-catalog
/** Installed executable and MCP connection overrides. */
export interface Config {
  /** Executable path or PATH command; defaults to `cua-driver`. */
  command: string
  /** Arguments passed without a shell; defaults to `['mcp']`. */
  args: string[]
  /**
   * Run the driver as an embedded child of the application hosting this process
   * instead of as the standalone CuaDriver app. On macOS the driver then holds
   * no permission identity of its own: Accessibility and Screen Recording are
   * the host application's grants, and the setup tool requests them for it.
   * On macOS the provider starts the driver as a `serve --embedded` daemon of
   * its own, which draws the agent cursor; elsewhere the MCP child owns the
   * runtime with `--direct`. Defaults to `false`.
   */
  embedded: boolean
  /** Per-call timeout in milliseconds; omission uses the MCP client's default. */
  toolCallTimeoutMs?: number
  /** Reconnection overrides; defaults to the MCP client's policy. */
  reconnect: McpClient.ReconnectConfig
  /**
   * Hold activation until the driver connects and its tools are discovered, and fail activation when it cannot
   * start. Off, the row activates at once, the driver's tools register when it connects, and a failed start is
   * logged while the client keeps reconnecting. Defaults to `true`.
   */
  awaitStartup: boolean
  /**
   * Raw driver tool names the model may call; every other discovered tool gets no executor. Defaults to
   * {@link DEFAULT_ALLOWED_TOOLS}, which leaves out driver configuration, updates, extension installs, process
   * killing, trajectory recording and replay, cursor styling, and deprecated tools.
   */
  allowedTools: string[]
  /**
   * Oldest driver version this provider accepts, as `major.minor.patch`. An older driver is not started; the
   * setup tool tells the person to update it. Defaults to `0.35.0`, the first release with the batched
   * `run_steps` and `run_script` tools the computer-use skill uses.
   */
  minimumVersion: string
  /**
   * How long the driver watches for a window an action opened, in milliseconds (0 to 10000). Shorter is faster
   * but ends the driver's protection against apps stealing focus sooner. Applies only where the driver runtime
   * runs in this child (`embedded`, or `--direct` in `args`). Omitted keeps the driver's default.
   */
  windowChangeTimeoutMs?: number
  /**
   * Gap between synthesized key events on macOS, in milliseconds (2 to 100). Shorter types faster; some apps
   * drop keys that arrive back to back. Same runtime condition as `windowChangeTimeoutMs`. Omitted keeps the
   * driver's default.
   */
  keyGapMs?: number
  /**
   * Hold a driver call while the person has used their mouse or keyboard within this many milliseconds, when
   * the call brings a window forward or moves the pointer, or when it clicks, types or scrolls in the app the
   * person has in front (macOS and Windows; Linux cannot name the front app). Input that arrives while a
   * driver call runs, or before the last driver call ended, counts as the driver's own. `0` turns the hold
   * off. Defaults to `3000`.
   */
  holdWhileActiveMs: number
  /**
   * How long a held call waits for the person to pause before it is refused, in milliseconds. `0` refuses at
   * once. Defaults to `10000`.
   */
  holdWaitMs: number
}
```

依赖：[`McpClient`](../packages/mcp/mcp-client/src/index.ts)

来源：[`packages/computer-use/computer-use-cua-driver-mcp/src/index.ts`](../packages/computer-use/computer-use-cua-driver-mcp/src/index.ts)

<a id="aevencomputer-use-macos-provider"></a>

## `@aeven/computer-use-macos-provider`

需要：`computerUse`

```ts config-catalog
/** Configuration a composition may supply. */
export interface Config {
  /**
   * Bundle ids whose Automation permission the readiness report should probe.
   *
   * Empty by default: probing sends an Apple Event, and on macOS the first event to an
   * application raises a consent prompt. Prompting for applications the user has not
   * asked for is exactly the behaviour this stack set out to remove, so a deployment
   * names its applications deliberately.
   */
  automationTargets?: string[]
  /**
   * Extra recipes merged over the starter book, so a deployment can add its own
   * without this package knowing about them.
   */
  recipes?: RecipeBook
  /**
   * Whether to claim the exclusive slot. Present so a deployment can load this row for
   * its readiness reporting while another provider drives, which is how a migration off
   * the MCP wrapper is staged rather than cut over.
   */
  register?: boolean
}
```

依赖：[`RecipeBook`](../packages/computer-use/computer-use-router/src/index.ts)

来源：[`packages/computer-use/computer-use-macos-provider/src/index.ts`](../packages/computer-use/computer-use-macos-provider/src/index.ts)

<a id="aevencomputer-use-windows-provider"></a>

## `@aeven/computer-use-windows-provider`

需要：`computerUse`

```ts config-catalog
/** Configuration a composition may supply. */
export interface Config {
  /**
   * PowerShell executable to invoke.
   *
   * Defaults to `powershell` on `PATH`, which the Windows adapter uses for the same
   * reason: Windows PowerShell ships with the platform and carries the .NET UI
   * Automation assemblies the adapter needs, and PowerShell 7 is only optionally
   * present.
   */
  powershell?: string
  /**
   * Extra recipes merged over the starter book, so a deployment can add its own
   * without this package knowing about them.
   */
  recipes?: RecipeBook
  /**
   * Whether to claim the exclusive slot. Present so a deployment can load this row
   * for its readiness reporting while another provider drives, which is how the
   * semantic batches mount beside the Cua Driver MCP provider.
   */
  register?: boolean
}
```

依赖：[`RecipeBook`](../packages/computer-use/computer-use-router/src/index.ts)

来源：[`packages/computer-use/computer-use-windows-provider/src/index.ts`](../packages/computer-use/computer-use-windows-provider/src/index.ts)

<a id="aevencordis-host-runner"></a>

## `@aeven/cordis-host-runner`

需要：`tools`

```ts config-catalog
/** Runner configuration. */
export interface Config {
  /** Maximum synchronous VM evaluation time in milliseconds. */
  vmTimeoutMs?: number
}
```

来源：[`packages/extensions/cordis-host-runner/src/index.ts`](../packages/extensions/cordis-host-runner/src/index.ts)

<a id="aevencredentials-local"></a>

## `@aeven/credentials-local`

```ts config-catalog
/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Keep personal credentials in separate account documents; defaults to false. */
  accounts?: boolean
  /** Credentials document path; defaults to `.credentials.yaml` under the harness home. */
  path?: string
  /** Aeven home used when `path` is omitted; defaults to `$AVN_HOME` or `~/.aeven`. */
  avnHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
}
```

来源：[`packages/credentials/credentials-local/src/index.ts`](../packages/credentials/credentials-local/src/index.ts)

<a id="aevendevice"></a>

## `@aeven/device`

```ts config-catalog
/** Deployment timeouts, the hub route mount, and the consent defaults. */
export interface Config extends DeviceConsent {
  /** Origin-relative path the hub proxy (hub-proxy.ts) serves the hub under. */
  hubMount: string
  /** Hub JSON request deadline, in ms. */
  requestTimeoutMs: number
  /** Simulator or emulator boot deadline, in ms. */
  bootTimeoutMs: number
  /** Screenshot deadline, in ms. */
  screenshotTimeoutMs: number
  /** How often an open simulator is checked for having been restarted outside Aeven, in ms. */
  simulatorCheckMs: number
  /** Where agent-device endpoint files and the launcher live. Omit for `<AVN_HOME>/runtime/device`. */
  stateDir?: string
}

/** The user's consent switches; defaults are the composed starting point. */
export interface DeviceConsent {
  /** Install and start the streaming hub on demand. */
  enabled: boolean
  /** Let the model start and drive devices. */
  agentAccessEnabled: boolean
  /** The setup flow was finished once. */
  onboardingCompleted: boolean
}
```

来源：[`packages/device/device/src/index.ts`](../packages/device/device/src/index.ts)

<a id="aevendevice-local"></a>

## `@aeven/device-local`

需要：`devices`

```ts config-catalog
/** Pinned tools, install location, and process deadlines. */
export interface Config {
  /** expo-device-hub version to install and run. */
  hubVersion: string
  /** agent-device version to install and run; `device_open`'s instructions are written for it. */
  agentVersion: string
  /** Root of the pinned installs. Omit for `<AVN_HOME>/runtime/device-tools`. */
  toolsDir?: string
  /** Node executable the tools run with. */
  nodePath: string
  /** npm executable used to install the tools. */
  npmPath: string
  /** Deadline for one tool install, in ms. */
  installTimeoutMs: number
  /** Deadline for the hub to answer after spawning, in ms. */
  hubReadyTimeoutMs: number
  /** Deadline for the agent-device daemon to answer, in ms. */
  agentReadyTimeoutMs: number
  /** Hub uptime after which a crash restarts it without backoff, in ms. */
  hubStableUptimeMs: number
  /** Longest backoff before restarting a crashing hub, in ms. */
  hubRestartMaxDelayMs: number
  /** Default deadline for one device command, in ms. */
  commandTimeoutMs: number
}
```

来源：[`packages/device/device-local/src/index.ts`](../packages/device/device-local/src/index.ts)

<a id="aevendocument-extract"></a>

## `@aeven/document-extract`

```ts config-catalog
/** Deployment policy for extracted text. */
export interface Config {
  /** Maximum characters kept from one document; longer text is cut and marked truncated. */
  maxTextChars: number
}
```

来源：[`packages/document/document-extract/src/index.ts`](../packages/document/document-extract/src/index.ts)

<a id="aevendocument-extract-js"></a>

## `@aeven/document-extract-js`

需要：`documentExtract`

```ts config-catalog
/** Worker resource policy. */
export interface Config {
  /** Wall-clock limit for one document before its worker is terminated. */
  timeoutMs: number
  /** Old-generation heap limit of one extraction worker, in MiB. */
  maxWorkerHeapMb: number
  /** Simultaneous extraction workers. */
  concurrency: number
}
```

来源：[`packages/document/document-extract-js/src/index.ts`](../packages/document/document-extract-js/src/index.ts)

<a id="aevendocument-extract-ocr"></a>

## `@aeven/document-extract-ocr`

需要：`documentExtract`

```ts config-catalog
/** OCR policy. */
export interface Config {
  /** Pages recognized at most, from the first. */
  maxPages: number
  /** Render scale relative to 72 DPI; 2 renders at 144 DPI. */
  scale: number
  /** Wall-clock limit for one document before its worker is terminated. */
  timeoutMs: number
  /** Old-generation heap limit of one OCR worker, in MiB. */
  maxWorkerHeapMb: number
  /** Simultaneous OCR workers. */
  concurrency: number
  /** Tesseract recognizers one document's pages are spread across. */
  recognizers: number
}
```

来源：[`packages/document/document-extract-ocr/src/index.ts`](../packages/document/document-extract-ocr/src/index.ts)

<a id="aevendocument-extract-office"></a>

## `@aeven/document-extract-office`

需要：`documentExtract`

```ts config-catalog
/** Office reader policy. */
export interface Config {
  /** Wall-clock limit of one conversion, measured from when it leaves the queue. */
  timeoutMs: number
  /** Simultaneous conversions; each runs its own engine process. */
  concurrency: number
  /** npm registry base URL used when downloading the optional LibreOffice engine on first use. */
  registryUrl: string
}
```

来源：[`packages/document/document-extract-office/src/index.ts`](../packages/document/document-extract-office/src/index.ts)

<a id="aevendocument-extract-video"></a>

## `@aeven/document-extract-video`

需要：`documentExtract`

```ts config-catalog
/** Probe policy for the host's own `ffprobe`. */
export interface Config {
  /** `ffprobe` executable, resolved through `PATH` unless it names a file. */
  ffprobePath: string
  /** Wall-clock limit for one probe before the reader falls back to file facts. */
  probeTimeoutMs: number
  /** Directory each clip is written to for the probe; defaults to the OS temp directory. */
  probeDirectory?: string
  /**
   * Argv the probe runs under, such as a bubblewrap jail that sees only
   * `/usr` and {@link probeDirectory}; the `ffprobe` and `ffmpeg` argv follow it. Omitted,
   * they run directly.
   */
  probeRunner?: string[]
  /** `ffmpeg` executable that decodes a clip's sound for transcription, resolved through `PATH` unless it names a file. */
  ffmpegPath: string
  /** Seconds of a clip's sound that are transcribed, from its start; 0 turns transcription off. */
  transcribeMaxSeconds: number
  /** Wall-clock limit for decoding one clip's sound before it is described without a transcript. */
  decodeTimeoutMs: number
}
```

来源：[`packages/document/document-extract-video/src/index.ts`](../packages/document/document-extract-video/src/index.ts)

<a id="aevene2b"></a>

## `@aeven/e2b`

```ts config-catalog
/** Configuration for the shared E2B sandbox owner. */
export interface Config {
  /** API key; omission reads `E2B_API_KEY`. It is never forwarded into the sandbox. */
  apiKey?: string
  /** Shared remote working directory, created before adapters receive the sandbox. */
  cwd?: string
  /** E2B sandbox lifetime in milliseconds; expiry always deletes the sandbox. */
  timeoutMs?: number
}
```

来源：[`packages/e2b/e2b/src/index.ts`](../packages/e2b/e2b/src/index.ts)

<a id="aevenexperimental-code-runtime-python"></a>

## `@aeven/experimental-code-runtime-python`

```ts config-catalog
/** Plugin config: every cap, changeable from `cordis.yml` (no hardcoded tunables). */
export interface Config {
  /**
   * RLIMIT_CPU in whole seconds (a positive integer — `setrlimit` in the child
   * rejects a float). The child sets the soft limit to `cpuSeconds` and the
   * hard limit to `cpuSeconds + 1`: the kernel delivers SIGXCPU at the soft
   * limit, which the host classifies as a `timeout`; the +1s hard limit is a
   * SIGKILL backstop for a program that traps SIGXCPU. Granularity is seconds —
   * a coarser counterpart to the worker backend's millisecond `computeMs`.
   */
  cpuSeconds?: number
  /** Wall-clock ceiling in milliseconds; backstops CPU time for programs awaiting a promise nobody resolves. */
  maxWallMs?: number
  /**
   * RLIMIT_AS in mebibytes; caps address space so a runaway allocation fails
   * cleanly. Not applied on Darwin, where the dyld shared cache mapped into
   * every process at exec exceeds any practical cap and the kernel rejects
   * the call; `cpuSeconds` and `maxWallMs` still bound the run there. Bounds
   * `maxLogBytes`/`maxValueBytes` at load on EVERY platform (this static check
   * runs on Darwin too, where only the runtime `setrlimit` is skipped): each
   * budget times a worst-case Unicode expansion must fit this byte count minus a
   * fixed interpreter baseline, so a near-budget output cannot breach the address
   * space during the child's build-and-encode.
   */
  addressSpaceMb?: number
  /**
   * Shared byte budget for captured log text (host-side ledger). Bounded at load
   * against `addressSpaceMb`: the child builds and encodes a near-budget entry
   * under RLIMIT_AS with several copies live at once, so this cap times the
   * worst-case Unicode expansion must fit the address space left after the
   * interpreter baseline (see `addressSpaceMb`) — a load-time rejection, not a
   * runtime clamp. Also bounded at load by the host's configured heap like
   * `maxValueBytes` (see its JSDoc): the effective frame cap minus the frame
   * envelope.
   */
  maxLogBytes?: number
  /**
   * Byte cap for the completion value. Bounded at load against `addressSpaceMb`
   * the same way `maxLogBytes` is: the child builds and encodes a near-budget
   * value under RLIMIT_AS with several copies live at once, so this cap times the
   * worst-case Unicode expansion must fit the address space left after the
   * interpreter baseline. Both budgets are ALSO bounded at load by the host's
   * configured heap: the effective frame cap (the protocol cap, or a lower
   * heap-derived ceiling when the host heap cannot safely parse a near-cap
   * frame — see `hostFrameParseCeiling`) minus the frame envelope, so a budget
   * whose honest frame could OOM the host's own JSON.parse is rejected up
   * front.
   */
  maxValueBytes?: number
  /** SIGTERM→SIGKILL grace period on kill, matching bash-local's default. */
  graceMs?: number
  /**
   * Absolute path, relative path, or basename of a CPython 3.10+ interpreter.
   * Resolved and validated once at plugin load under a five-second force-kill
   * deadline; a basename searches `PATH`.
   */
  pythonBin?: string
}
```

来源：[`packages/experimental/code-runtime-python/src/index.ts`](../packages/experimental/code-runtime-python/src/index.ts)

<a id="aevenexperimental-inspector"></a>

## `@aeven/experimental-inspector`

需要：`webServer`

```ts config-catalog
/** Host plugin configuration. Fetch capture is enabled by default. */
export interface Config extends Omit<InspectorOptions, 'clientOrigins'> {
  /** Browser origins allowed to open the Client ingest WebSocket. */
  clientOrigins?: string[]
}

/** User-facing Host options; every memory and lifecycle bound is configurable. */
export interface InspectorOptions {
  /** Loopback address used by the Worker HTTP and WebSocket endpoint. */
  readonly host?: '127.0.0.1'
  /** First port to bind; occupied ports advance until one is available. */
  readonly port?: number
  /** Additional exact browser origins admitted to the Client ingest socket. */
  readonly clientOrigins?: readonly string[]
  /** Whether to observe calls made through the current global fetch function. */
  readonly captureFetch?: boolean
  /** Maximum request-body prefix retained for one fetch. */
  readonly maxRequestBodyBytes?: number
  /** Maximum response-body prefix retained for one fetch. */
  readonly maxResponseBodyBytes?: number
  /** Maximum raw bytes encoded into one body observation. */
  readonly maxBodyChunkBytes?: number
  /** Maximum total request and response body bytes retained by the Worker. */
  readonly maxJournalBytes?: number
  /** Maximum active and completed fetch requests retained by the Worker. */
  readonly maxRetainedRequests?: number
  /** Maximum encoded bytes accepted in one source transport frame. */
  readonly maxSourceFrameBytes?: number
  /** Maximum observation records accepted in one source batch. */
  readonly maxSourceRecordsPerFrame?: number
  /** Maximum records waiting in one producer queue. */
  readonly maxQueuedRecords?: number
  /** Maximum encoded bytes waiting in one producer queue. */
  readonly maxQueuedBytes?: number
  /** Maximum time allowed for the Worker to become ready. */
  readonly startupTimeoutMs?: number
  /** Grace period before a stopping Worker is terminated. */
  readonly stopTimeoutMs?: number
  /** Initial upper bound for randomized Client reconnect delay. */
  readonly clientReconnectBaseMs?: number
  /** Maximum upper bound for randomized Client reconnect delay. */
  readonly clientReconnectMaxMs?: number
  /** Deadline for one Worker-to-Client Runtime or Sources request. */
  readonly clientRuntimeTimeoutMs?: number
  /** Deadline for one non-CDP semantic query. */
  readonly queryTimeoutMs?: number
  /** Maximum live object handles retained per Client Runtime session. */
  readonly maxClientRuntimeObjects?: number
  /** Maximum descriptors returned by one Client property request. */
  readonly maxClientRuntimeProperties?: number
  /** Maximum encoded bytes read for one Client script or source map. */
  readonly maxClientSourceBytes?: number
  /** Maximum Context and Fiber nodes retained in one realm snapshot. */
  readonly maxCordisNodes?: number
  /** Disconnected Cordis snapshots retained after their live realm closes. */
  readonly maxDisconnectedCordisTrees?: number
}
```

来源：[`packages/experimental/inspector/src/index.ts`](../packages/experimental/inspector/src/index.ts)

<a id="aevenfile-reference-local"></a>

## `@aeven/file-reference-local`

需要：`agents`

```ts config-catalog
/** Local file-reference discovery configuration. */
export interface Config {
  /** Maximum ranked candidates returned for one query. */
  maxResults?: number
  /** Maximum indexed files and directories per agent workspace. */
  maxEntries?: number
  /** Directory basenames never traversed or offered. */
  excludedDirectories?: string[]
}
```

来源：[`packages/context/file-reference-local/src/index.ts`](../packages/context/file-reference-local/src/index.ts)

<a id="aevenfile-sync-syncthing"></a>

## `@aeven/file-sync-syncthing`

需要：`subprocess`

```ts config-catalog
/** Provider configuration. */
export interface Config {
  /** Syncthing executable, absolute or a bare name on `PATH`. */
  binary: string
  /** Syncthing's configuration and database directory. */
  home: string
  /** Addresses Syncthing accepts peer connections on, in its own syntax; `default` is TCP and QUIC on port 22000 plus relays. */
  listenAddresses: string[]
  /** Global discovery servers, in Syncthing's syntax; `default` is the public Syncthing pool. */
  discoveryServers: string[]
  /** Whether peers on the same local network find each other by broadcast. */
  localDiscovery: boolean
  /** Whether connections may go through relays when no direct connection succeeds. */
  relays: boolean
  /** Filesystem-watcher delay of shared folders, in seconds. */
  watcherDelayS: number
  /** Wait between learning of a peer's change and pulling it, in seconds; Syncthing's own default is 1. */
  pullerDelayS: number
  /** Full rescan interval of shared folders, in seconds; the watcher reports changes in between. */
  rescanIntervalS: number
  /** Interval between full scans of a folder nothing watches, because watching it would end another folder's watch, in seconds. */
  unwatchedRescanIntervalS: number
  /** Days a file replaced or deleted by a peer is kept in the folder's `.stversions`. */
  versionRetentionDays: number
  /**
   * Whether shared folders leave permission bits out of sync: files and folders a peer sends are created with this
   * device's defaults instead of the sender's mode. A Host whose folders other local users write through ACLs sets
   * it, since a sender's `0755` would narrow the ACL mask and lock those users out.
   */
  ignorePerms: boolean
  /** Ignore patterns, in Syncthing's syntax, written for every shared folder. */
  ignores: string[]
  /** Most changed files whose versions a mark lists; a mark of more names only this device's change count. */
  markFiles: number
  /** Longest the process may take to answer its REST API after it starts, in milliseconds. */
  startupTimeoutMs: number
  /** Longest one REST request may take, in milliseconds. */
  requestTimeoutMs: number
  /** Longest one event long poll waits for an event, in seconds. */
  eventsWaitS: number
  /**
   * Time between asking the process to stop and killing it, in milliseconds. Syncthing can wait 10 s for a connection,
   * while an application that quits gives all its plugins 5 s together; a killed Syncthing keeps its database.
   */
  stopGraceMs: number
  /** First wait before restarting a process that exited unexpectedly, doubling per consecutive failure, in milliseconds. */
  restartMs: number
  /** Longest wait between restarts; a process that ran this long resets the backoff, in milliseconds. */
  restartMaxMs: number
  /**
   * The file cloud's endpoint, such as `https://aeven.io/api/cloud/files`; empty keeps every folder peer to peer. The
   * cloud stores an encrypted copy, so a device receives a folder while no other device of its account is online.
   */
  cloudUrl: string
  /** Credential reference holding each account's Aeven access token, which registers this device with the cloud. */
  credentialRef: string
  /** Wait before registering with the file cloud again after its token was missing or the request failed, in milliseconds. */
  cloudRetryMs: number
}
```

来源：[`packages/sync/file-sync-syncthing/src/index.ts`](../packages/sync/file-sync-syncthing/src/index.ts)

<a id="aevenfs-local"></a>

## `@aeven/fs-local`

```ts config-catalog
/** Configuration for the local filesystem backend. */
export interface Config {
  /** Base directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string
  /**
   * Exclusive UTF-8 byte limit on each overwrite-diff side, capped by the
   * runtime's safe allocation/decode maximum. Defaults to 10 MiB.
   */
  diffBasisMaxBytes?: number
}
```

来源：[`packages/fs/fs-local/src/index.ts`](../packages/fs/fs-local/src/index.ts)

<a id="aevenfs-sandbox"></a>

## `@aeven/fs-sandbox`

需要：`sandboxPolicy`

```ts config-catalog
/**
 * Plugin config: the local backend's knobs (`cwd` resolution default and
 * `diffBasisMaxBytes` overwrite-presentation bound) plus read verification.
 * The sandbox default (mode + `workspace-write` fallback root) is NOT here —
 * `ctx.sandboxPolicy` resolves each calling session for every enforcing
 * capability.
 */
export interface Config extends LocalConfig {
  /**
   * Read every file through a descriptor checked to be the resolved file
   * (default false; Linux only). A Host whose confined processes share the
   * directories its own readers serve sets true, so a path component swapped
   * for a symlink between resolve and read cannot redirect the read.
   */
  verifyReads?: boolean
}
```

依赖：[`LocalConfig`](#aevenfs-local)

来源：[`packages/fs/fs-sandbox/src/index.ts`](../packages/fs/fs-sandbox/src/index.ts)

<a id="aevengoal"></a>

## `@aeven/goal`

需要：`agents` · `sessionProjections`

```ts config-catalog
/** Deployment defaults for goal creation. */
export interface Config {
  /** Total rounds used when a create request omits its own cap. */
  defaultMaxGoalRounds?: number
}
```

来源：[`packages/goal/goal/src/index.ts`](../packages/goal/goal/src/index.ts)

<a id="aevenheadless"></a>

## `@aeven/headless`

需要：`agentDefaultModel` · `agents` · `sessions`

```ts config-catalog
/** Plugin config: the task resolved from this app's injected provider service. */
export interface Config {
  /** The prompt text for the single run. */
  task: string
  /**
   * Account id the run's session belongs to; absent leaves the session
   * without an owner, so per-user memory and capabilities stay off.
   */
  owner?: string
}
```

来源：[`packages/bundle/headless/src/index.ts`](../packages/bundle/headless/src/index.ts)

<a id="aevenhooks-claude-code"></a>

## `@aeven/hooks-claude-code`

需要：`shell` · `sessionProjections`

```ts config-catalog
/** Plugin config: where the CC hook config lives + substitution roots. */
export interface Config {
  /**
   * Path to a `hooks.json` or a settings file whose `hooks` key holds the config.
   * Process-level: read once at load, a relative path resolves against the process
   * launch cwd, so one config applies to the whole process.
   * TODO(per-session-hook-config): per-session discovery of a project-local
   * `hooks.json` from each `session/new.cwd`.
   */
  configPath: string
  /**
   * Replaces `${CLAUDE_PLUGIN_ROOT}` in command strings (the plugin's root dir).
   */
  pluginRoot?: string
  /**
   * Replaces `${CLAUDE_PROJECT_DIR}` in command strings AND is exported as the
   * `CLAUDE_PROJECT_DIR` env var for hook processes. When omitted, the env var
   * defaults per-run to the session's directory on this device (the one the hook
   * runs in) — Claude Code always exports this var, and common
   * unmodified hooks reference `$CLAUDE_PROJECT_DIR` for project-relative paths.
   */
  projectDir?: string
  /** Default per-hook timeout in ms when a hook sets none (CC default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```

来源：[`packages/hooks/hooks-claude-code/src/index.ts`](../packages/hooks/hooks-claude-code/src/index.ts)

<a id="aevenhooks-codex"></a>

## `@aeven/hooks-codex`

需要：`shell` · `sessionProjections`

```ts config-catalog
/** Plugin config: where the Codex hooks.json lives + the model name for payloads. */
export interface Config {
  /**
   * Path to a Codex `hooks.json`. Process-level: read once at load, a relative
   * path resolves against the process launch cwd.
   * TODO(per-session-hook-config): per-session project-local discovery from each
   * `session/new.cwd`.
   */
  configPath: string
  /** The model name stamped on every payload (Codex includes `model` on each event). */
  model?: string
  /** Default per-hook timeout in ms when a hook sets none (Codex default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```

来源：[`packages/hooks/hooks-codex/src/index.ts`](../packages/hooks/hooks-codex/src/index.ts)

<a id="aevenhost-account-data"></a>

## `@aeven/host-account-data`

需要：`connection`

```ts config-catalog
/** Deployment configuration. */
export interface Config {
  /** Aeven API origin, such as `https://aeven.io/api`. */
  apiUrl: string
  /** Credential reference holding each signed-in user's Aeven access token. */
  credentialRef: string
  /** Delay after start before the first purged-account check. */
  checkDelayMs: number
  /** Interval between purged-account checks. */
  checkIntervalMs: number
  /** Largest text file the export deflates; larger files and other files are stored. 0 stores everything. */
  compressMaxBytes: number
  /** Deflate level for compressed entries, 1 (fastest) to 9. */
  compressionLevel: number
  /**
   * A device-wide folder that sessions without a folder of their own write into, such as the desktop's chats
   * folder, included in every account's export. It is shared by the device's accounts, so erasing never removes it.
   * Absent on a Host whose fallback folder holds other people's files.
   */
  chatFiles?: string
  /** Exports this Host streams at once, across accounts; a request beyond it is refused as busy. 0 is unlimited. */
  maxConcurrentExports: number
  /** Most bytes per second one export streams, bounding its disk and network use. 0 is unlimited. */
  maxBytesPerSecond: number
  /** Directory names left out of every exported tree: installable tooling, not the account's data. */
  skipDirectories: string[]
}
```

来源：[`packages/host/account-data/src/index.ts`](../packages/host/account-data/src/index.ts)

<a id="aevenhost-account-integrations"></a>

## `@aeven/host-account-integrations`

需要：`typert` · `identityUsers` · `storageDomain` · `credentials` · `skills` · `agents` · `tools` · `workspaceRegistry` · `subprocess`

```ts config-catalog
/** Deployment upload, network, and connector settings; no connector credential is configured here. */
export interface Config {
  /** Private REA/Ghidra runtime installed when an enabled account skill is first invoked. */
  reverseEngineering?: ReverseEngineeringConfig
  /** Largest decoded skill bundle. */
  maxSkillBytes: number
  /** Claude Code configuration root whose `skills` and plugin skills Settings offers to import. */
  claudeHome: string
  /** Codex configuration root whose `skills` and vendored skills Settings offers to import. */
  codexHome: string
  /** Agent configuration root whose shared `skills` folder already supplies skills no import may replace. */
  agentsHome: string
  /** Skill root Aeven ships; when absent, this deployment has no bundled skills. */
  bundledSkillDir?: string
  /** Agent skill names Aeven already serves through its own tools, which Settings leaves out of the import picker. */
  agentSkillExclusions: string[]
  /** MCP discovery, tool, and OAuth request budget. */
  timeoutMs: number
  /**
   * Time a conversation's connector child processes keep running after its last step or tool call. A Google,
   * Microsoft, or Discord connector is one Node process per conversation; past this, the processes stop and the
   * conversation's next step starts them again. Must exceed `timeoutMs`, so a tool call in flight never loses its server.
   */
  connectorIdleMs: number
  /**
   * Time a connector that failed to connect is left out of conversation steps before a step tries it again. A new
   * token, endpoint, or server entry for the connector retries at once.
   */
  connectorRetryMs: number
  /** Maximum time between starting a consent and the provider returning to the Aeven API. */
  consentLifetimeMs: number
  /**
   * Interval at which pending consents are checked with the Aeven API, so a sign-in the provider completed becomes a
   * connector, and Settings shows it, while the reader is still on the provider's page.
   */
  consentPollMs: number
  /**
   * Aeven API origin whose connector broker holds every provider credential: OAuth
   * client secrets and refresh tokens, the Discord bot token, and the Telegram
   * application identifiers. Absent leaves Google, GitHub, Discord, and Telegram unavailable.
   */
  apiUrl?: string
  /** Credential reference holding each signed-in user's Aeven access token; the broker authenticates it. */
  credentialRef: string
  /** Email accounts one signed-in user may connect. */
  maxEmailAccounts: number
  /** WhatsApp numbers one signed-in user may link. */
  maxWhatsAppAccounts: number
  /** Telegram accounts one signed-in user may sign in. */
  maxTelegramAccounts: number
  /** Discord guilds one signed-in user may install the Aeven bot into. */
  maxDiscordGuilds: number
  /** Slack workspaces one signed-in user may connect. */
  maxSlackWorkspaces: number
  /**
   * Salesforce hosted MCP server a Salesforce connector mounts, such as `sobject-all`. The org's
   * administrator must have enabled it in Setup → API Catalog → MCP Servers.
   */
  salesforceMcpServer: string
  /**
   * The deployment's Slack app client id, which is public because Slack's PKCE client is a public
   * client. Absent leaves Slack unavailable, and no Slack secret exists for this Host to hold.
   */
  slackClientId?: string
  /**
   * Loopback callback port the Slack app registered as `http://127.0.0.1:<port>/callback`. Slack
   * matches the registered redirect exactly, so this value and the application agree or the
   * consent fails at the redirect.
   */
  slackCallbackPort: number
  /**
   * Public HTTPS address of this Host's own Slack callback route, for a Host the browser reaches over
   * the network (the hosted Host); the Slack app registers it as a redirect URL. Absent keeps the
   * loopback redirect on `slackCallbackPort`, which only reaches a browser on the Host's computer.
   */
  slackRedirectUrl?: string
  /** Whether a login also asks for direct-message search and history, which the app must register too. */
  slackDirectMessages: boolean
  /** Time a live Slack token is trusted before Slack is asked again. */
  slackVerifyIntervalMs: number
  /** WhatsApp daemon executable; defaults to the platform package installed for this host. */
  whatsappBinaryPath?: string
  /** Telegram daemon entry; defaults to the vendored package installed for this host. */
  telegramEntryPath?: string
  /** Discord connector server entry; defaults to the vendored package installed for this host. */
  discordEntryPath?: string
  /** Shopify connector server entry; defaults to the `@aeven/shopify-mcp` package installed for this host. */
  shopifyEntryPath?: string
  /** Shopify Admin API version the Shopify server calls, such as `2026-10`; Shopify supports each version for a year. */
  shopifyApiVersion: string
  /** Largest result text one Shopify tool call returns, in bytes; a longer one is cut and says so. */
  shopifyMaxResultBytes: number
  /**
   * Offer the Squarespace connector. While false, Settings does not list Squarespace and sign-in is refused; it stays
   * false until Squarespace has approved Aeven's app.
   */
  squarespaceEnabled: boolean
  /** Squarespace connector server entry; defaults to the `@aeven/squarespace-mcp` package installed for this host. */
  squarespaceEntryPath?: string
  /** Largest result text one Squarespace tool call returns, in bytes; a longer one is cut and says so. */
  squarespaceMaxResultBytes: number
  /** Largest image file one Squarespace `upload_product_image` call sends, in bytes; Squarespace itself accepts up to 20 MB. */
  squarespaceMaxUploadBytes: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`). A Squarespace site then uploads images only from
   * its owner's folder; absent, it uploads any image file the Host can read, which suits a single-user desktop Host only.
   */
  squarespaceReadRoot?: string
  /** Ghost connector server entry; defaults to the `@aeven/ghost-mcp` package installed for this host. */
  ghostEntryPath?: string
  /** Ghost Admin API version the Ghost server names in `Accept-Version`, such as `v5.0`. */
  ghostApiVersion: string
  /** Largest result text one Ghost tool call returns, in bytes; a longer one is cut and says so. */
  ghostMaxResultBytes: number
  /** Largest image file one Ghost `upload_image` call sends, in bytes. */
  ghostMaxUploadBytes: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A Ghost site then uploads images only from its owner's folder; absent, it uploads
   * any image file the Host can read, which suits a single-user desktop Host only.
   */
  ghostReadRoot?: string
  /** Discord permissions the install link requests, as a base-10 bitfield string. */
  discordPermissions?: string
  /** Whether connected guilds also serve the administration and moderation tools. */
  discordAdminTools: boolean
  /** Time a verified guild membership is trusted before Discord is asked again. */
  discordVerifyIntervalMs: number
  /** Largest file one Discord `send_file` call uploads, in bytes; a larger one is refused before approval is asked. */
  discordMaxUploadBytes: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A Discord server then uploads files only from its owner's folder; absent, it uploads
   * any file the Host can read, which suits a single-user desktop Host only.
   */
  discordReadRoot?: string
  /** Time allowed for a Telegram daemon to bind its loopback port. */
  telegramStartupTimeoutMs: number
  /** Time a stopping Telegram daemon gets to exit cleanly before it is killed. */
  telegramStopGraceMs: number
  /** Interval between sign-in state reads while a Telegram code or password is awaited. */
  telegramPairingPollMs: number
  /** First delay before restarting a Telegram daemon that exited unexpectedly; doubles per consecutive failure. */
  telegramRestartDelayMs: number
  /** Longest restart delay; a daemon that ran this long resets the failure count. */
  telegramMaxRestartDelayMs: number
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A signed-in Telegram account then sends files only from its owner's folder and saves
   * media only there or in its own download folder; absent, it reads and writes any path the Host can, which suits a
   * single-user desktop Host only.
   */
  telegramReadRoot?: string
  /** Time allowed for a WhatsApp daemon to bind its loopback port. */
  whatsappStartupTimeoutMs: number
  /** Time a stopping WhatsApp daemon gets to exit cleanly before it is killed. */
  whatsappStopGraceMs: number
  /**
   * Log every message of a WhatsApp linking handshake through the daemon's stderr into the Host log, to diagnose a
   * link WhatsApp refuses. The trace names the account's phone number, so it stays off outside diagnosis.
   */
  whatsappPairingTrace: boolean
  /**
   * Folder holding one working folder per account (`<root>/<owner>`), such as the managed root a jailed Host files
   * each account's sessions under. A linked WhatsApp number may send any file in its owner's folder there, so a file a
   * session made reaches `send_file` without a copy; absent, it sends only from its own media folder.
   */
  whatsappReadRoot?: string
  /** Interval between pairing-state reads while a QR code is shown. */
  whatsappPairingPollMs: number
  /** First delay before restarting a WhatsApp daemon that exited unexpectedly; doubles per consecutive failure. */
  whatsappRestartDelayMs: number
  /** Longest restart delay; a daemon that ran this long resets the failure count. */
  whatsappMaxRestartDelayMs: number
  /** Largest message media file a WhatsApp card reads through {@link AccountIntegrations.whatsAppMessageMedia}; larger shows no preview. */
  whatsappMediaMaxBytes: number
}

/** Versions and process budgets for the deployment's private analysis runtime. */
export interface ReverseEngineeringConfig {
  /** `rea-agents` version installed into the private runtime. */
  reaVersion: string
  /** Ghidra release tag whose archive is downloaded from the project's GitHub releases. */
  ghidraRelease: string
  /** Adoptium JDK feature version the runtime is built against. */
  javaVersion: number
  /** Budget for the whole setup: both downloads, extraction, the npm install, and the doctor run. */
  timeoutMs: number
  /** Wait after a failed setup before a later request may start another one; zero retries on every request. */
  retryDelayMs: number
  /** Time a stopping REA child gets to exit cleanly before it is killed. */
  stopGraceMs: number
  /** Largest stdout or stderr the runtime captures from one child process. */
  outputMaxBytes: number
}
```

来源：[`packages/host/account-integrations/src/index.ts`](../packages/host/account-integrations/src/index.ts)

<a id="aevenhost-app-preview"></a>

## `@aeven/host-app-preview`

需要：`webServer` · `connection` · `workspaceFiles` · `fs`

```ts config-catalog
/** Deployment settings. */
export interface Config {
  /**
   * The address of a site, with `{name}` where the site's name goes, such as `https://{name}.aeven.app`. The name
   * must be the first label of the host or end it after a prefix that ends in `--`, such as
   * `https://p--{name}.aeven.app`, which keeps these hosts apart from other sites on the same domain because no site
   * name contains `--`. Every such host must reach this Host's web server.
   */
  readonly origin: string
  /** Origins that may frame a site, such as `https://chat.aeven.io`; empty lets any page frame it. */
  readonly frameAncestors: string[]
  /** Absolute path of the file that keeps each conversation's site name. */
  readonly registryFile: string
  /** How long a grant can be exchanged for a credential, in milliseconds. */
  readonly grantTtlMs: number
  /**
   * How long a credential opens its site after its last renewal, in milliseconds. Use renews it, so it lapses only
   * once its reader stayed away this long.
   */
  readonly credentialTtlMs: number
  /** The least time between two renewals of one credential, in milliseconds; it bounds how often `credentialsFile` is written. */
  readonly credentialRenewEveryMs: number
  /**
   * Absolute path of the file that keeps the credentials across a restart, each under a hash of its token. Absent, a
   * restart ends every credential, and each reader's next opening passes the entry document.
   */
  readonly credentialsFile?: string
  /** Inclusive byte cap on one served file; a larger file is refused with `413`. */
  readonly maxFileBytes: number
  /** Absolute path of the directory that holds the published copies; a static file server may serve it. */
  readonly publishDir: string
  /** Inclusive byte cap on one published copy; a larger folder is not published. */
  readonly maxPublishBytes: number
  /** Most files one published copy holds; a folder with more is not published. */
  readonly maxPublishFiles: number
  /**
   * Origin of the Aeven API that holds site names across Hosts and the people an owner invited, such as
   * `https://aeven.io/api`. Absent, names are unique on this Host only and nobody can be invited.
   */
  readonly apiUrl?: string
  /** Name of the credential that holds an account's Aeven access token. */
  readonly credentialRef: string
  /** Budget for one call to the Aeven API, in milliseconds. */
  readonly apiTimeoutMs: number
  /** Budget for sending one file of a publish to the Aeven API, in milliseconds. */
  readonly apiUploadTimeoutMs: number
  /**
   * Budget for one `app_database` call to the Aeven API, in milliseconds; it covers the longest migration the API lets
   * an app database's owner run.
   */
  readonly databaseTimeoutMs: number
  /**
   * The public address of a published site, with `{name}` where the name goes, such as `https://{name}.aeven.app`;
   * absent, it is `origin`. With `apiUrl`, the Aeven API holds and serves the published copies at this address.
   */
  readonly publicOrigin?: string
  /** How long an invited reader's credential opens a site, in milliseconds; it bounds how long a withdrawn reader stays in. */
  readonly visitorCredentialTtlMs: number
  /**
   * Origin of the app an invited reader signs in to, such as `https://chat.aeven.io`: invitation mails and copied
   * links lead there, and the Aeven API must list it in `sites.linkOrigins`. Absent, it is the origin of the app that
   * asked, which suits a Host the app reaches at its public address; a desktop Host, which the app reaches on
   * loopback, sets it.
   */
  readonly appUrl?: string
  /**
   * Names of folders a publish leaves out, such as `node_modules`, apart from the files the site's pages, scripts and
   * stylesheets reference, and what those reference in turn.
   */
  readonly leftOutFolders: string[]
  /** Files of a publish sent to the Aeven API at once. */
  readonly uploadConcurrency: number
  /**
   * Whether a site whose folder holds a Vite project, such as a TanStack one, or an Expo project previews through the
   * project's own dev script and publishes what its `build` script writes. The scripts run as this Host's user, through the
   * subprocess service, so only a Host whose workspaces belong to that user turns it on.
   */
  readonly devServers: boolean
  /** How long a dev server may take to print the address it answers at, in milliseconds. */
  readonly devServerStartTimeoutMs: number
  /**
   * How long installing a phone app's packages may take, in milliseconds, when it opens on a device and its folder
   * holds none, such as an app made on another device.
   */
  readonly installTimeoutMs: number
  /**
   * How long a dev server keeps running with no preview connected and no request, in milliseconds; an app opened again
   * within it shows without waiting for a start.
   */
  readonly devServerIdleMs: number
  /** Most dev servers kept running with no preview connected; the least recently used stop first. */
  readonly maxIdleDevServers: number
  /** How long a stopped dev server or build has between SIGTERM and SIGKILL, in milliseconds. */
  readonly devServerGraceMs: number
  /** Most bytes of a dev server's or build's output kept for the log entry of its failure. */
  readonly devServerOutputBytes: number
  /**
   * Most source files read to tell whether an app's last build in `dist` is newer than its source. Such an app shows
   * that build, and its dev server starts at the first change to its source; an app with more files, one whose page
   * needs its server, and with 0 every app, starts its dev server as it opens.
   */
  readonly currentBuildFiles: number
  /**
   * Absolute directory Expo's dev servers and builds keep their compiled files in. Absent, Expo keeps them in the
   * system's folder for temporary files, which the system clears.
   */
  readonly devCacheDir?: string
  /** Most bytes kept there; past it the least recently used files go once no Expo dev server runs. */
  readonly devCacheBytes: number
  /**
   * How long a phone app may take to open on a simulator or emulator, in milliseconds; the first one on a device
   * downloads Expo Go to it.
   */
  readonly phoneOpenTimeoutMs: number
  /**
   * Absolute path of the directory that holds phone apps' Android builds, one native project per app. Absent, this Host
   * builds none. Needs `devServers`.
   */
  readonly phoneBuildsDir?: string
  /** How long one Android build may take, in milliseconds; the first one on a computer downloads Android's libraries. */
  readonly phoneBuildTimeoutMs: number
  /** How long a phone can download a finished Android build from this computer, in milliseconds. */
  readonly phoneDownloadMs: number
  /** Processor types an Android build runs on, as Android names them; each adds to the build's time and size. */
  readonly androidArchitectures: string[]
  /**
   * Program and arguments that make the Android file of the phone app in the current folder, with the file's place
   * added as the last argument. It runs in the jail of the account that asks. Empty, a Host with `serveBuilds` makes
   * none. Needs `serveBuilds` and `phoneFilesDir`.
   */
  readonly phoneFileCommand: string[]
  /** Absolute path of the directory that holds the files `phoneFileCommand` made while they can be downloaded. */
  readonly phoneFilesDir?: string
  /** Most bytes of such a file. */
  readonly maxPhoneFileBytes: number
  /**
   * Whether `POST /api/app-preview/open-in` opens a page's preview address in a browser of this Host's desktop, for
   * the Files pane's Open with menu. Only a Host whose desktop is the reader's own turns it on.
   */
  readonly openInApplications: boolean
  /** Most files read for the addresses the path pill lists: an app's source files, or a plain site's pages. */
  readonly routeScanFiles: number
  /**
   * Whether a site whose folder holds a Vite or Expo project serves what the project's build last wrote, on a Host that runs
   * no dev server: the first of the build outputs that holds an `index.html`, with that page answering every page
   * request that names no file, and a publish copies it without building. The project's own commands build it, such
   * as the agent's in a sandbox. Exclusive with `devServers`.
   */
  readonly serveBuilds: boolean
  /**
   * Absolute path of the directory that holds each account's kept copies of page folders, one folder per account
   * that file sync shares with the account's other devices. A site whose folder this Host does not hold is served
   * from its copy. Absent, no copy is kept or read.
   */
  readonly copiesDir?: string
  /**
   * Whether this Host keeps a copy of a page's folder when the page is opened or listed here, when a turn of its
   * conversation ends, and when the Files pane changes a file in it; it then also publishes the folders other devices
   * ask it to. A Host whose workspaces are another device's folders, such as a hosted one, only reads copies. Needs
   * `copiesDir`.
   */
  readonly keepCopies: boolean
  /**
   * How long a Host that does not hold a page's folder waits for the device that holds it to start a publish it asked
   * for, in milliseconds. A page published as files is then published from its copy; a project's publish fails.
   */
  readonly forwardAckMs: number
  /**
   * Longest a publish waits for what the account's other devices have already sent, such as that one of them just
   * changed the page, before it goes on with what is here.
   */
  readonly receiveMs: number
  /** How long a Host waits for a publish another device started for it to end, in milliseconds. */
  readonly forwardTimeoutMs: number
  /** How often a Host waiting on another device's publish reads its answer, in milliseconds. */
  readonly forwardPollMs: number
  /** How often a Host that keeps copies looks for publish requests of the folders it holds, in milliseconds. */
  readonly requestPollMs: number
  /**
   * Absolute path of the directory that holds earlier versions of each site's folder: its files as each turn of the
   * agent found them, which Earlier versions lists and puts back. Absent, no version is kept.
   */
  readonly versionsDir?: string
  /** Versions kept per site; the oldest go first. */
  readonly maxVersions: number
}
```

来源：[`packages/host/app-preview/src/index.ts`](../packages/host/app-preview/src/index.ts)

<a id="aevenhost-artifact-previews"></a>

## `@aeven/host-artifact-previews`

需要：`connection` · `workspaceFiles` · `fs`

```ts config-catalog
/** Deployment settings. */
export interface Config {
  /** Directory the pictures are cached in. */
  cacheDir: string
  /** Chromium executable for page previews; omitted, an installed Chrome, Chromium, Edge or Brave. */
  browserPath?: string
  /** Directory a headless shell is downloaded into when no browser is installed; omitted, nothing is downloaded. */
  browserCacheDir?: string
  /** Picture width in pixels. */
  width: number
  /** Picture height in pixels; the Artifacts cards are 4:5. */
  height: number
  /** Width in pixels of a video's poster, the uncropped frame a player shows before it plays. */
  posterWidth: number
  /** WebP quality, 1 to 100. */
  quality: number
  /** Drawings that run at once. */
  concurrency: number
  /** Budget for drawing one picture, in milliseconds. */
  timeoutMs: number
  /** How long the headless browser stays open with no preview to draw, in milliseconds. */
  browserIdleMs: number
  /** The longest wait for a loaded page's network to go quiet before its screenshot, in milliseconds. */
  networkIdleMs: number
  /** How long a loaded page is given to finish drawing, such as a script-built scene, before its screenshot, in milliseconds. */
  settleMs: number
  /**
   * Largest file read for a picture, in bytes; a larger file gets none, except a page on this disk, of which this many
   * characters of its opening are read and which the browser opens by path.
   */
  maxSourceBytes: number
  /**
   * Built pages to show for an app's source page, relative to its folder and tried in order, such as a Vite or
   * Create React App build beside its `index.html`.
   */
  builtPages: string[]
  /**
   * How long an app project must go without a change before its new picture is drawn in the background, in
   * milliseconds; a card that asks sooner has it drawn at once.
   */
  projectQuietMs: number
  /** Characters of a Markdown or text file set on its document page; the page shows only its top. */
  documentChars: number
  /** Heap ceiling of the PDF worker, in megabytes. */
  maxWorkerHeapMb: number
  /** Characters of a text file's opening the route answers; the card shows fewer. */
  openingChars: number
  /**
   * A page screenshot whose colour channels all vary less than this, as a standard deviation over 0 to 255, while
   * the page shows no text, control or media inside it, is blank, such as a page that drew nothing, and gets no picture.
   */
  blankStdev: number
  /**
   * `pdftocairo` executable that draws a PDF's first page instead of pdf.js, which it outpaces; omitted, pdf.js
   * draws it. A drawing the program fails falls back to pdf.js.
   */
  pdfToolPath?: string
  /**
   * LibreOffice `soffice` executable that turns an Office or iWork file with neither a PDF beside it nor an embedded
   * thumbnail into a PDF to draw; omitted, such a file has no picture.
   */
  officePath?: string
  /** `ffmpeg` executable that takes a video's card picture from its frames; omitted, a video has no picture. */
  ffmpegPath?: string
  /** Directory the programs above work in, one private directory per run; defaults to the OS temp directory. */
  toolDirectory?: string
  /**
   * Argv the programs above run under, such as a bubblewrap jail that sees only `/usr` and `toolDirectory`; their
   * own argv follows it. Omitted, they run directly.
   */
  toolRunner?: string[]
}
```

来源：[`packages/host/artifact-previews/src/index.ts`](../packages/host/artifact-previews/src/index.ts)

<a id="aevenhost-artifacts"></a>

## `@aeven/host-artifacts`

需要：`sessionPersistence` · `identityUsers`

```ts config-catalog
/** Deployment settings. */
export interface Config {
  /** Session logs one `list` call reads at most; Sessions whose list is kept do not count. */
  readonly readsPerPage: number
  /**
   * How often every account whose Sessions this Host stores is scanned in the background, in milliseconds, so its
   * card pictures are drawn and the files this device holds are recorded for the account's other devices without
   * anyone opening the page; 0 scans only when the page asks.
   */
  readonly backgroundScanMs: number
  /**
   * How long another device's changes to one conversation, or to the files it holds, must pause before this Host reads
   * them for the list, in milliseconds. A turn running elsewhere arrives in many parts; the list follows its end.
   */
  readonly followDelayMs: number
  /** File the derived lists and each account's last complete answer are kept in across restarts; absent, they are kept in memory only. */
  readonly cacheFile?: string
  /** Characters of a page's opening searched for its `<title>`, which names its card. */
  readonly titleChars: number
  /** Database file of the quick-search index; absent, the index lives in memory and is rebuilt after a restart. */
  readonly searchFile?: string
  /** Characters of a file's own text the search index keeps. */
  readonly searchContentChars: number
  /** Characters of a file's conversation context the search index keeps. */
  readonly searchContextChars: number
  /** Largest PDF, Word or other office file whose text is extracted for the search index, in bytes. */
  readonly searchExtractBytes: number
  /** Most results one search returns. */
  readonly searchLimit: number
  /** Most conversations the conversation search contributes, best first, whose files follow the files matched themselves. */
  readonly searchSessionLimit: number
  /**
   * Largest listed file, in bytes, this Host stores a copy of when the conversation's log names none and no folder
   * sync carries the file, so the account's other devices open it while this device is off; 0 stores no copies. It
   * requires `ctx.attachments`, and for a conversation not running on this Host `ctx.sessionController`.
   */
  readonly copyMaxBytes: number
  /**
   * Most stored conversations one scan changes to record copies in. Each is claimed for this device as a rename
   * claims it and its Session is resumed, so the limit bounds that work per scan; the rest follow at later scans.
   */
  readonly copySessionsPerScan: number
}
```

来源：[`packages/host/artifacts/src/index.ts`](../packages/host/artifacts/src/index.ts)

<a id="aevenhost-directory-picker-browse"></a>

## `@aeven/host-directory-picker-browse`

```ts config-catalog
/** Validated plugin configuration. */
export interface Config {
  /** Complete-result bound of one listing level; see {@link BrowseDirectoryPicker.Config}. */
  maxEntries: number
}
```

来源：[`packages/host/directory-picker-browse/src/index.ts`](../packages/host/directory-picker-browse/src/index.ts)

<a id="aevenhost-frontend-static"></a>

## `@aeven/host-frontend-static`

需要：`webServer` · `connection`

```ts config-catalog
/** Plugin config: the dist anchor. */
export interface Config {
  /** Absolute path of index.html inside the dist root. */
  distIndex: string
}
```

来源：[`packages/host/frontend-static/src/index.ts`](../packages/host/frontend-static/src/index.ts)

<a id="aevenhost-message-share"></a>

## `@aeven/host-message-share`

需要：`sessionPersistence` · `sessions` · `credentials` · `identityUsers`

```ts config-catalog
/** Deployment settings. */
export interface Config {
  /** Aeven API origin that stores and serves share links, such as `https://api.aeven.io`. */
  readonly apiUrl: string
  /** Credential holding each user's Aeven access token. */
  readonly credentialRef: string
  /** Budget for one API call, in milliseconds. */
  readonly timeoutMs: number
  /** Path prefix of the workspace-files route, so a Markdown image served from it is published; absent when that route is not mounted. */
  readonly workspaceMount?: string
  /** Images one share carries at most; the Aeven API's own ceiling must be at least this. */
  readonly maxImages: number
  /** Largest image one share carries, in bytes; the Aeven API's own ceiling must be at least this. */
  readonly maxImageBytes: number
  /** Pixel budget an image content block is scaled down to before it is sent. */
  readonly imageMaxPixels: number
  /** Encoded size an image content block is compressed toward before it is sent, in bytes. */
  readonly imageTargetBytes: number
  /** Largest file one file link carries, in bytes; the Aeven API's `shares.maxFileBytes` must be at least this. */
  readonly maxFileBytes: number
  /** Files one lookup call to the Aeven API names; the API's `shares.maxLookupFiles` must be at least this. */
  readonly maxLookupFiles: number
  /** Budget for building and sending a shared web page's app, in milliseconds. */
  readonly siteTimeoutMs: number
}
```

来源：[`packages/host/message-share/src/index.ts`](../packages/host/message-share/src/index.ts)

<a id="aevenhost-project-offer"></a>

## `@aeven/host-project-offer`

需要：`credentials` · `identityUsers` · `workspaceRegistry` · `sync`

```ts config-catalog
/** Deployment settings. */
export interface Config {
  /** Aeven API origin that stores offers, such as `https://api.aeven.io`. */
  readonly apiUrl: string
  /** The app's address the offer mail links to; the Aeven API must list its origin in `offers.linkOrigins`. */
  readonly appUrl: string
  /** Credential holding each user's Aeven access token. */
  readonly credentialRef: string
  /** Budget for one API call that carries no blob, in milliseconds. */
  readonly timeoutMs: number
  /** Budget for one blob upload or download, in milliseconds. */
  readonly blobTimeoutMs: number
  /** File and folder names a copy leaves out wherever they appear. */
  readonly excludes: string[]
  /** Largest plaintext chunk of one blob, in bytes; with its encryption overhead it must fit the Aeven API's `offers.maxBlobBytes`. */
  readonly chunkBytes: number
  /** Largest project a copy carries, in bytes; at most the Aeven API's `offers.maxBundleBytes`. */
  readonly maxBytes: number
  /** Folder under the recipient's Aeven folder that accepted copies are placed in. */
  readonly folder: string
  /** Folder under the Aeven folder that holds the folder of each chat shared on its own, for its owner and members. */
  readonly chatFolder: string
  /** Folder the encrypted blobs are written to while a copy is sent. */
  readonly scratchPath: string
  /**
   * Folder holding, per account, the members and roles of its shared projects as this Host last read them, so a
   * restarted Host lets members reach their projects' chats before it reads the projects again.
   */
  readonly knownPath: string
  /**
   * Shortest time between two scans of a shared project's folder for the account's app sites to link to the project,
   * in milliseconds; sharing the workspace scans at once.
   */
  readonly siteLinkIntervalMs: number
  /**
   * Most shared projects one read of an account's projects works on at once, listing this device, mirroring members
   * and sealing the project key; also the most members of one project the key is sealed to at once.
   */
  readonly projectConcurrency: number
  /** Most UTF-8 bytes of chat text a project brief is written from; the newest chats and messages are kept. */
  readonly briefInputBytes: number
  /** Most tokens the model writes for one project brief. */
  readonly briefMaxTokens: number
  /** Budget for writing one project brief, in milliseconds; past it the copy goes with the brief its folder holds. */
  readonly briefTimeoutMs: number
  /**
   * Model route a project brief is written with, as `provider` and `model` together; absent, the route of the
   * project's newest chat that made a model request.
   */
  readonly briefRoute?: {
    /** Provider id of the route, such as `deepseek`. */
    readonly provider: string
    /** Model id of the route at that provider. */
    readonly model: string
  } | undefined
}
```

来源：[`packages/host/project-offer/src/index.ts`](../packages/host/project-offer/src/index.ts)

<a id="aevenhost-webserver"></a>

## `@aeven/host-webserver`

```ts config-catalog
/** Web server listen and response-compression config. */
export interface Config {
  /** Listen host; the two supported values are loopback and all-interfaces. */
  host: '127.0.0.1' | '0.0.0.0'
  /** Listen port; zero requests an OS-assigned port. */
  port: number
  /**
   * What happens when another process already holds `port`: `fail` rejects
   * activation, `os-assigned` listens on a port the OS picks and reports it
   * through {@link WebServer.port}. @default 'fail'
   */
  portInUse?: 'fail' | 'os-assigned'
  /** Response compression for socket-backed HTTP requests. @default 'none' */
  compression?: 'none' | 'gzip'
  /** Gzip DEFLATE level from 0 through 9. @default 1 */
  compressionLevel?: number
  /** Minimum known response length eligible for gzip; unknown-length streams are eligible. @default 1024 */
  compressionThresholdBytes?: number
  /**
   * How long an idle keep-alive connection stays open for its next request, in milliseconds. Behind a reverse proxy
   * that pools connections to this server, it must exceed the proxy's idle timeout for those connections, so the
   * proxy always closes an idle connection first; a connection this server closes while the proxy sends a request on
   * it answers that request with a reset, which the proxy reports as 502. @default 5000
   */
  keepAliveTimeoutMs?: number
}
```

来源：[`packages/host/webserver/src/index.ts`](../packages/host/webserver/src/index.ts)

<a id="aevenhost-workspace-files"></a>

## `@aeven/host-workspace-files`

需要：`webServer` · `connection` · `workspaceRegistry`

```ts config-catalog
/** Plugin config: where the read-only workspace tree is mounted. */
export interface Config {
  /** Absolute route prefix, no trailing slash. */
  mount: string
}
```

来源：[`packages/host/workspace-files/src/index.ts`](../packages/host/workspace-files/src/index.ts)

<a id="aevenhosted-app"></a>

## `@aeven/hosted-app`

需要：`agents` · `llm`

```ts config-catalog
/** Hosted-only admission settings, the request header the edge states the reader's country in, and page analytics. */
export type Config = RequestLimits & {
  /** Lower-case request header carrying the reader's ISO 3166 alpha-2 country, such as Cloudflare's `cf-ipcountry`. */
  countryHeader: string
  /** Google Analytics 4 measurement id, such as `G-XXXXXXXXXX`, whose gtag every served page loads; absent loads none. */
  googleAnalyticsId?: string
  /**
   * Longest event-loop delay within one `eventLoopLagIntervalMs` window that is logged as a warning, in milliseconds.
   * Every account shares this process's event loop, so a delay is time no account's turn advanced; `0` logs none.
   */
  eventLoopLagWarnMs: number
  /** Length of one event-loop delay window, in milliseconds. */
  eventLoopLagIntervalMs: number
}

/** Deployment limits for active streams and their waiting requests. */
export interface RequestLimits {
  /** Streams one account may hold at once; a request over it waits behind that account's own queue. */
  readonly perAccount: number
  /** Streams the whole Host may hold at once, across every account and operator work. */
  readonly total: number
  /** Waiting requests one account may have; a further request is refused rather than queued. */
  readonly queuedPerAccount: number
  /** Waiting requests the Host may hold across every account; a further request is refused rather than queued. */
  readonly queuedTotal: number
}
```

来源：[`packages/bundle/hosted-app/src/index.ts`](../packages/bundle/hosted-app/src/index.ts)

<a id="aevenidentity-user-aeven"></a>

## `@aeven/identity-user-aeven`

需要：`identityUsers`

```ts config-catalog
/** Config for the Aeven authority. */
export interface Config {
  /** Registry key under the seam. Defaults to `aeven`. */
  id?: string
  /**
   * Least time between two fetches of the API's key set. A token naming a key the
   * Host does not hold starts a fetch, so a rotated key is picked up without a restart.
   */
  jwksRefreshIntervalMs?: number
  /** Budget for one key set fetch. */
  jwksTimeoutMs?: number
  /**
   * File keeping the last key set fetched. A Host that starts with it verifies
   * tokens at once and refreshes the set in the background, so a reader signed
   * in before keeps working while the API is unreachable. Absent keeps the keys
   * in memory only, and the Host waits for its first fetch.
   */
  jwksCacheFile?: string
  /** Cookie carrying the refresh token for a request that presents no bearer. */
  refreshCookieName?: string
  /**
   * Origin of the Aeven API the browser signs in against, such as
   * `http://localhost:9000`. Absent leaves the web client with no
   * authentication surface, which is how a harness without Aeven behaves.
   */
  apiUrl?: string
  /**
   * The Aeven API's account socket, such as `ws://localhost:9010`. A page opens
   * it with its access token and learns at once when its session ends on another
   * page or the account's language changes; absent, a page learns of an ended
   * session only when it next renews its token.
   */
  socketUrl?: string
  /** Provider sign-in URL; absent hides that provider's button. */
  xOAuthUrl?: string
  /** Provider sign-in URL; absent hides that provider's button. */
  appleOAuthUrl?: string
  /** Provider sign-in URL; absent hides that provider's button. */
  googleOAuthUrl?: string
  /** Passkey sign-in page on the Aeven site; absent hides the passkey button. */
  passkeyOAuthUrl?: string
  /**
   * How a provider sign-in reaches the provider, once any `*OAuthUrl` is set.
   *
   * Required with an oauth URL and meaningless without one, so a deployment
   * that offers a provider states which shape it serves rather than inheriting
   * one that suits a different deployment. A public site states `redirect`; an
   * installed application serving its own page states `window`.
   */
  oauthFlow?: OAuthFlow
  /**
   * Origin of the Aeven web client, such as `http://localhost:3030`. The
   * account menu links there; absent leaves the menu with no account rows,
   * because a harness that cannot name the account page must not invent one.
   */
  webUrl?: string
  /**
   * Origin serving Aeven's uploaded media, such as `http://localhost:9020`.
   * Profile-image paths are relative to it; absent leaves every reader on the
   * generated gradient.
   */
  mediaUrl?: string
  /**
   * Origin of the Aeven help center, such as `https://helpcenter.aeven.io`.
   * The sign-in screens link its Terms of Service and Privacy Policy pages in
   * the reader's language; absent leaves those names as plain text.
   */
  helpCenterUrl?: string
  /**
   * Page the sign-in screens' brand mark links to, such as the Aeven website;
   * absent makes the mark lead to the sign-in page.
   */
  brandUrl?: string
  /**
   * The Host's own public hostnames, such as `chat.aeven.io` and `chat.aeven.app`.
   *
   * A URL above that is configured on one of these hosts is handed to a page that
   * arrived on another of them under the page's own host, so a deployment reachable
   * under several names stays one origin per page. URLs on any other host pass
   * through as configured. Empty, every URL is handed over as configured, apart
   * from loopback spellings.
   */
  pageHosts?: string[]
  /**
   * Credential reference the access token this authority verifies answers to.
   *
   * The token is the caller's Aeven session, and `llm-aeven` presents one to
   * Aeven's own `/v1` on the caller's behalf, so the two must name the same
   * reference. Stated here as well as there because this authority is what
   * proves the token, and a name only one side knows publishes nothing. An
   * operator pointing a custom endpoint at Aeven sets both to the same value.
   */
  credentialRef?: string
  /**
   * Credential reference the verified refresh-token cookie is stored under for each account, as this authority's
   * {@link UserResolver.unattendedCredential}.
   *
   * The access token under `credentialRef` expires two hours after the browser last renewed it, so work that runs while
   * the account has no page open, such as `cloud-meter` reports, presents the refresh token instead. A consumer names
   * this reference to read it.
   */
  unattendedCredentialRef?: string
}

/**
 * How a provider sign-in reaches the provider's consent screen.
 *
 * `redirect` navigates the page's own document: the reader leaves this origin,
 * the provider returns them to `<this origin>/oauth-result/<session>/<challenge>`,
 * and the kernel boots again on that document. A public deployment wants this —
 * it is the shape provider registrations and popup blockers both expect.
 *
 * `window` reaches the provider from a separate window and never moves the
 * application's document, so a reader who signs in keeps the page they were on.
 * An installed application serves its own page from a scheme or a loopback
 * origin, where a redirected document would be a second shell to boot and, on
 * the desktop, a new window to open. The landing document reports its result
 * back to the window that opened it and closes.
 */
export type OAuthFlow = 'redirect' | 'window'
```

来源：[`packages/identity/user-aeven/src/index.ts`](../packages/identity/user-aeven/src/index.ts)

<a id="aeveninvariants"></a>

## `@aeven/invariants`

```ts config-catalog
/** Runtime invariant selection configured on the service plugin. */
export interface Config {
  /** Global switch; defaults to `true`. */
  readonly enabled?: boolean
  /** Case-sensitive JavaScript regex sources that admit package names; empty admits all. */
  readonly package_allowlist?: string[]
  /** Case-sensitive JavaScript regex sources that exclude package names after allowlist matching. */
  readonly package_blocklist?: string[]
}
```

来源：[`packages/runtime-diagnostics/invariants/src/index.ts`](../packages/runtime-diagnostics/invariants/src/index.ts)

<a id="aevenjobs-local"></a>

## `@aeven/jobs-local`

```ts config-catalog
/** Configuration for the process-local job registry. */
export interface Config {
  /**
   * Maximum `running` plus `stopping` jobs per exact owner or in the shared unowned bucket;
   * omission defaults to 10.
   */
  maxConcurrentJobsPerOwner?: number
  /** Live ring retention per job in UTF-8 bytes; omission defaults to 262144. */
  retainBytes?: number
  /**
   * Ring retention kept after a job settles, in UTF-8 bytes; omission defaults to 16384.
   * Settlement keeps every byte the model cursor has not consumed on top of
   * this cap; the first terminal model read then trims to it.
   */
  settledRetainBytes?: number
  /** Poll interval for a job's pull sources, in milliseconds; omission defaults to 150. */
  pumpPollMs?: number
  /**
   * Longest a job may run, in milliseconds, keyed by job kind. A job of a
   * listed kind still running at its limit is killed with a reason naming the
   * limit; unlisted kinds run until they settle, are killed, or their owner is
   * disposed. Omission limits no kind.
   */
  runtimeLimitMs?: Record<string, number>
}
```

来源：[`packages/jobs/jobs-local/src/index.ts`](../packages/jobs/jobs-local/src/index.ts)

<a id="aevenllm-aeven"></a>

## `@aeven/llm-aeven`

需要：`llm`

```ts config-catalog
/**
 * Entry and user-settings configuration.
 *
 * Declared rather than inferred, because schemastery's `z` is a callable generic
 * rather than a namespace — the same shape `@aeven/llm-deepseek` uses.
 */
export interface Config {
  /** Aeven API origin; `/v1` is appended. Defaults to the development gateway. */
  apiUrl?: string
  /** Credential holding the signed-in session; defaults to `AEVEN_TOKEN`. */
  apiKeyEnv?: string
  /**
   * Credential presented for the request's user when the `apiKeyEnv` value is an access token whose `exp` claim has
   * passed, such as the refresh token a hosted Host stores per account (`AEVEN_REFRESH_TOKEN`). Aeven's `/v1` accepts
   * it as a bearer while the account has a live session, so a turn that runs after the account's last page has closed,
   * such as an automation, still authenticates. Absent, the `apiKeyEnv` value is presented even when expired.
   */
  unattendedApiKeyEnv?: string
  /** Advisory catalog shown to the picker; defaults to the shipped Aeven models. */
  models?: DeepSeekCatalogModel[]
  /** Forwarded to the gateway, which accepts both values. */
  thinking?: 'enabled' | 'disabled'
  /** Default thinking effort; `off` disables thinking per request. */
  reasoningEffort?: 'off' | 'low' | 'high' | 'max'
  /** Default per-request output cap; a model's own cap and explicit request values win. */
  maxTokens?: number
  /** Positive context capacity used when the selected model has no exact value. */
  defaultContextWindow?: number
  /** Maximum provider idle time while one stream read is outstanding. */
  streamIdleTimeoutMs?: number
  /**
   * The gateway accepts images inline as `image_url` parts and has no files
   * API, so only the inline byte budget, the image-count cap, and their
   * offload quanta act on this route; the Files knobs are declared because
   * {@link DeepSeekConnectionOptions} requires a complete set.
   */
  /** High watermark for retained request-image bytes before oldest-first offload. */
  maxRequestFilesBytes?: number
  /** Independent base64 fallback high watermark, applied when Files mode is unavailable. */
  maxInlineRequestImageBytes?: number
  /** High watermark for retained request-image count. */
  maxImagesPerRequest?: number
  /** Files-mode oldest-prefix removal quantum, in bytes. */
  imageOffloadByteQuantum?: number
  /** Inline-mode oldest-prefix removal quantum, in bytes. */
  inlineImageOffloadByteQuantum?: number
  /** Count-overflow removal quantum, in images. */
  imageOffloadCountQuantum?: number
  /** Per-image Files resolution deadline. */
  filesApiTimeoutMs?: number
  /** Chat request body encoding; `none` for a gateway deployment whose proxy rejects `Content-Encoding: gzip`. */
  requestCompression?: 'none' | 'gzip'
  /** Requested uploaded-image lifetime; the provider clamps values outside its own range. */
  fileExpiresAfterSeconds?: number
  /** Remaining lifetime below which a cached upload id is replaced rather than reused. */
  fileRefreshMarginSeconds?: number
  /** Oldest harness-owned files removed before one upload retry after a quota refusal. */
  fileQuotaCleanupBatch?: number
  /** Transport retry policy, resolved once at registration. */
  retryPolicy?: RetryPolicyConfig
}
```

依赖：[`DeepSeekCatalogModel`](../packages/llm/llm-deepseek/src/index.ts) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts)

来源：[`packages/llm/llm-aeven/src/index.ts`](../packages/llm/llm-aeven/src/index.ts)

<a id="aevenllm-antigravity"></a>

## `@aeven/llm-antigravity`

需要：`llm` · `agents` · `subprocess` · `tools`

```ts config-catalog
/** Configuration for the Antigravity LLM route. */
export interface Config {
  /** Provider route name. */
  route?: string
  /** Route display name in model pickers and settings. */
  displayName?: string
  /** Explicit path to an `agy` binary; overrides managed and PATH detection. */
  binaryPath?: string
  /** Directory where Aeven stores its on-demand managed `agy` binary. */
  managedDir?: string
  /** Optional isolated HOME directory for Antigravity credentials and state. */
  profileHome?: string
  /** Keep Antigravity sign-in, model selection, and ACP processes per signed-in Aeven account. */
  accounts?: boolean
  /** Sandbox accounts root (e.g. `avnHomePath('sandbox', 'accounts')`) where per-account profiles live when jailed. */
  accountsRoot?: string
  /** Confine every account `agy` call inside `ctx.sandbox` and bridge MCP tools over a per-account Unix domain socket. */
  sandboxed?: boolean
  /** Path to `aeven-mcp-relay.mjs` visible inside the jail when `sandboxed` is true. */
  bridgeRelayScript?: string
  /** Path to Node.js visible inside the jail when `sandboxed` is true. */
  bridgeNodePath?: string
  /** Release manifest base URL for optional CLI downloads. */
  manifestBaseUrl?: string
  /** File holding hidden model ids; defaults to `antigravity-model-selection.json` in Aeven home. */
  modelSelectionFile?: string
  /** ACP execution mode for `read-only` or unknown sandbox modes. */
  permissionMode?: AntigravityMode
  /** ACP execution mode for `workspace-write` chats. */
  workspaceWritePermissionMode?: AntigravityMode
  /** Explicit environment entries layered over the scrubbed parent environment. */
  env?: Record<string, string>
  /** Grace in milliseconds before a CLI process tree is killed. */
  disposeGraceMs?: number
  /** Idle duration in milliseconds before an unused `agy acp` process shuts down. */
  idleTimeoutMs?: number
  /** Disable CLI telemetry on `agy acp` invocations. */
  disableTelemetry?: boolean
  /** Total-pixel budget of each image sent to Antigravity. */
  requestImagePixelBudget?: number
  /** Encoded-byte target of each image sent to Antigravity. */
  requestImageMaxBytes?: number
  /** Maximum characters of prior conversation handed to Antigravity when taking over from another route. */
  handoffMaxChars?: number
  /** Maximum characters per tool call or result in a handoff transcript. */
  handoffToolTextMaxChars?: number
  /**
   * Aeven tools never offered to Antigravity: those it has its own tool for
   * (shell, files, search, web, subagents, plan mode, git) and those that serve
   * another model's loop. Every other tool of the chat, including connected
   * accounts (`mcp__*`) and `skill`, reaches Antigravity through the `aeven`
   * MCP server.
   */
  bridgeExcludedTools?: string[]
}

/** One ACP execution mode. */
export type AntigravityMode = typeof ANTIGRAVITY_MODES[number]
```

来源：[`packages/llm/llm-antigravity/src/index.ts`](../packages/llm/llm-antigravity/src/index.ts)

<a id="aevenllm-cache-warm"></a>

## `@aeven/llm-cache-warm`

需要：`llm`

```ts config-catalog
/** Plugin configuration; every field is changeable from `cordis.yml`. */
export interface Config {
  /** Per-provider warming schedule, keyed by provider name; a provider absent here is never warmed. */
  providers: Record<string, ProviderSchedule>
  /** Tool names whose block is a human wait rather than model work. */
  excludeTools: string[]
  /** Prefix size below which a cache miss costs less than a warm. */
  minPrefixChars: number
  /** Warms allowed in flight across all sessions. */
  maxConcurrentPings: number
  /** Warm dispatches allowed per UTC day. */
  dailyPingBudget: number
  /** Cap on one warm request's lifetime. */
  pingTimeoutMs: number
  /** Warms per tool call when the provider entry sets no cap. */
  maxPings: number
  /** Journal each warm as a `cache-warm/start` event and dispatch nothing. */
  dryRun: boolean
}

/** One provider's warming schedule; its presence in the table enables that provider. */
export interface ProviderSchedule {
  /** Delay between warms while a tool call is in flight, under that provider's cache lifetime. */
  readonly intervalMs: number
  /** Warms per tool call for this provider; absent uses the plugin-wide cap. */
  readonly maxPings?: number
}
```

来源：[`packages/llm/llm-cache-warm/src/index.ts`](../packages/llm/llm-cache-warm/src/index.ts)

<a id="aevenllm-claude-code"></a>

## `@aeven/llm-claude-code`

需要：`llm` · `agents` · `subprocess` · `tools`

```ts config-catalog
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

/** One Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]

/** One effort level Claude Code accepts, such as `high`. */
export type ClaudeCodeEffort = SdkEffortLevel
```

依赖：`SdkEffortLevel` （`@anthropic-ai/claude-agent-sdk`）

来源：[`packages/llm/llm-claude-code/src/index.ts`](../packages/llm/llm-claude-code/src/index.ts)

<a id="aevenllm-deepseek"></a>

## `@aeven/llm-deepseek`

需要：`llm`

```ts config-catalog
/**
 * Plugin config, validated by the same-named schemastery schema and doubling
 * as the `llm-deepseek` settings-section shape. Every field is optional in
 * yml: a missing API key resolves through {@link Config.apiKeyEnv} at each
 * request (a request without any key fails with `MISSING_CREDENTIAL`, not at
 * plugin load), omitted thinking mode uses the provider default, and omitted
 * reasoning effort resolves to `high`.
 */
export interface Config {
  /**
   * Whether the `deepseek-official` route serves requests (default true).
   * `false` keeps the route declared to configuration surfaces, which may
   * enable it, while registering no route and advertising no model.
   */
  enabled?: boolean
  /** Credential reference (environment-variable name) resolved per request; defaults to `DEEPSEEK_API_KEY`. */
  apiKeyEnv?: string
  /** Endpoint base; falls back to $DEEPSEEK_BASE_URL from a trusted environment layer, then the public API. */
  baseURL?: string
  /** Deployment thinking policy; `disabled` limits every conversation request to `off`. */
  thinking?: 'enabled' | 'disabled'
  /** Default thinking effort (default `high`); `off` disables thinking per request. */
  reasoningEffort?: 'off' | 'low' | 'high' | 'max'
  /** Default per-request output cap (default 256,000); a model's own cap and explicit request values win. */
  maxTokens?: number
  /** Positive context capacity used when the selected model has no exact value (default 1,000,000). */
  defaultContextWindow?: number
  /** Advisory models shown by discovery consumers; defaults to V4 Flash, V4 Pro, and V4 Flash Vision Exp. */
  models?: DeepSeekCatalogModel[]
  /** Maximum provider idle time while one stream read is outstanding (default five minutes). */
  streamIdleTimeoutMs?: number
  /** Maximum accumulated file-referenced image bytes per chat request (default 128 MiB). */
  maxRequestFilesBytes?: number
  /** Maximum accumulated base64 image payload after Files API fallback (default 20 MiB). */
  maxInlineRequestImageBytes?: number
  /** Maximum number of represented images per chat request (default 600). */
  maxImagesPerRequest?: number
  /** Raw-byte removal step after the request exceeds its file bound (default 64 MiB). */
  imageOffloadByteQuantum?: number
  /** Base64-byte removal step after inline fallback exceeds its bound (default 10 MiB). */
  inlineImageOffloadByteQuantum?: number
  /** Image-count removal step after the request exceeds its count bound (default 20). */
  imageOffloadCountQuantum?: number
  /** Maximum duration of one request-image Files API resolution (default one minute). */
  filesApiTimeoutMs?: number
  /** Explicit lifetime assigned to each uploaded image (default seven days). */
  fileExpiresAfterSeconds?: number
  /** Remaining lifetime below which an indexed file is replaced (default one hour). */
  fileRefreshMarginSeconds?: number
  /** Oldest harness-owned files deleted before one quota-recovery upload retry (default 100). */
  fileQuotaCleanupBatch?: number
  /** Provider-owned model-request retry policy; omission uses normal mode with five retries. */
  retryPolicy?: RetryPolicyConfig
}

/** One optional model entry advertised by the direct-fetch adapter. */
export interface DeepSeekCatalogModel {
  /** Wire model id accepted by the configured endpoint. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Optional selector detail for deployments with similar model variants. */
  description?: string
  /** Known combined request/response context capacity; omitted when deployment metadata is unavailable. */
  contextWindow?: number
  /** Per-request output cap for this model; omission falls back to the profile's {@link DeepSeekConnectionOptions.maxTokens}. */
  maxTokens?: number
  /** Accepted request modalities; omission is text-only. */
  inputModalities?: ModelModality[]
  /** Total-pixel budget for one deterministic request preview, or the 512-by-512 `low` preset. */
  imagePixelBudget?: number | 'low'
  /** Encoded-byte target for one deterministic request preview; the smallest quality-ladder output is used when no quality fits. */
  imageMaxBytes?: number
}
```

依赖：[`ModelModality`](../packages/llm/llm/src/index.ts) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts)

来源：[`packages/llm/llm-deepseek/src/index.ts`](../packages/llm/llm-deepseek/src/index.ts)

<a id="aevenllm-pi-ai"></a>

## `@aeven/llm-pi-ai`

需要：`llm`

```ts config-catalog
/** Plugin configuration: the provider routes this instance owns. */
export interface Config {
  /**
   * pi-ai provider routes, keyed by provider. An empty (or omitted) dict is
   * the dormant settings-driven posture: the adapter mounts with no routes
   * and registers them the moment a settings section supplies profiles.
   */
  providers?: Record<string, PiAiProviderProfile>
}

/** Configuration for one pi-ai provider route; the `providers` dict key IS the route. */
export interface PiAiProviderProfile {
  /** Credential reference (environment-variable name) resolved per request through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Name shown by configuration surfaces; defaults to the route key. */
  displayName?: string
  /**
   * Wire protocol every model on this route speaks. Omission keeps each
   * installed catalog model's own protocol, which is why a catalog route needs
   * no protocol at all; a route the catalog does not ship must name one.
   */
  api?: string
  /** Endpoint for this route's models; defaults to the installed catalog's endpoint. */
  baseURL?: string
  /**
   * This route's model catalog. Omission serves the installed catalog for the
   * route unchanged; an explicit list replaces it, each entry defaulting its
   * unset fields from the installed model of the same id.
   */
  models?: PiAiModelProfile[]
  /**
   * Installed-catalog customizations by model id: each entry reshapes that
   * one model with the same fields a {@link models} entry takes, while the
   * rest of the catalog keeps serving untouched. Only meaningful on a catalog
   * route with no `models` list — `models` already replaces the catalog, so
   * an override beside it, on a route the catalog does not ship, or naming a
   * model the catalog does not describe is refused rather than skipped.
   */
  modelOverrides?: Record<string, PiAiModelOverride>
  /**
   * Model ids switched off for selectors. The route keeps serving them — a
   * Session that already selected one still runs — but the advisory catalog
   * the model pickers read omits them.
   */
  disabledModels?: string[]
  /**
   * Live model-list refresh for a route whose provider publishes an
   * OpenRouter-style `GET /models` document. Absent, the route serves the
   * installed pi-ai snapshot alone, which lags whatever the provider
   * currently lists.
   *
   * The refresh is additive: it adds the published models the snapshot does
   * not describe and never rewrites one it does, because the snapshot carries
   * tuned reasoning and compatibility values the document does not express.
   * A failed or slow refresh leaves the route serving the snapshot.
   */
  catalogRefresh?: PiAiCatalogRefresh
  /**
   * pi-ai wire-compatibility switches defaulting every model on this route
   * whose protocol declares them; each model's own `compat` overrides per
   * field. What neither sets keeps the installed catalog entry's value, then
   * pi-ai's own detection. A switch no model on the route could read is
   * refused rather than left looking applied.
   */
  compat?: PiAiCompatProfile
  /**
   * Context capacity for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 262,144). A guess by construction, so
   * a deployment whose gateway serves smaller models corrects it here.
   */
  defaultContextWindow?: number
  /**
   * Output capability for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 32,768). This sizes the model; it
   * never becomes a per-request cap on its own.
   */
  defaultMaxTokens?: number
  /**
   * Request modalities for a model this route lists that neither its entry's
   * {@link PiAiModelProfile.input} nor the installed catalog declares (default
   * `[text]`). A fallback like the capacities above, not an override: a
   * catalog model keeps the modalities the catalog records for it, and this
   * value never narrows one. A gateway serving vision models the catalog does
   * not describe declares `[text, image]` once here instead of on every entry.
   * Unlike an entry's list, this one may not be empty — nothing sits below it
   * to answer instead.
   */
  defaultInput?: PiAiModality[]
  /** Provider request headers, validated against Fetch when the profile resolves; Aeven attribution wins reserved names. */
  headers?: Record<string, string>
  /** Provider-neutral pi-ai reasoning level. */
  reasoning?: ModelThinkingLevel
  /** Token budgets used by reasoning providers that support them. */
  thinkingBudgets?: ThinkingBudgets
  /** Prompt-cache retention preference. */
  cacheRetention?: CacheRetention
  /** Streaming transport preference. */
  transport?: Transport
  /** HTTP/provider SDK timeout in milliseconds. */
  timeoutMs?: number
  /** WebSocket connection timeout in milliseconds. */
  websocketConnectTimeoutMs?: number
  /** Maximum provider idle time while one stream read is outstanding. */
  streamIdleTimeoutMs?: number
  /**
   * Maximum base64-encoded image payload per request. When a request's
   * accumulated images exceed it, the oldest images are replaced by text
   * placeholders until the request fits, so a long session keeps completing
   * requests instead of being rejected by a request-size cap.
   */
  maxRequestImageBytes?: number
  /** Total-pixel budget for each deterministic inline request version. */
  requestImagePixelBudget?: number
  /**
   * Raw encoded-byte target for each deterministic inline request version;
   * the smallest quality-ladder output is used when no quality fits.
   */
  requestImageMaxBytes?: number
  /** Provider-owned model-request retry policy; omission uses normal mode with five retries. */
  retryPolicy?: RetryPolicyConfig
}

/** One configured model entry: an id plus the catalog fields it overrides. */
export interface PiAiModelProfile {
  /** Model id sent to the provider and accepted by {@link GenerateOptions.model}. */
  id: string
  /** Display name for selectors; defaults to the catalog name, then the id. */
  name?: string
  /** Maximum combined request and response context in tokens. */
  contextWindow?: number
  /**
   * Maximum output tokens. Configuring one also makes it this model's
   * per-request default; a value inherited from the installed catalog, or the
   * route's fallback, is the model's capability and never becomes a request
   * default on its own.
   */
  maxTokens?: number
  /**
   * Request modalities this model accepts. Absent — or empty, which describes
   * a model that accepts nothing and so states no answer either — keeps the
   * installed catalog entry's modalities, then the route's `defaultInput`.
   * Declaring images is what makes a hand-declared vision model usable, and
   * declaring text alone corrects a catalog model whose gateway does not serve
   * what the catalog records. This is a claim about the endpoint, not a check
   * of it: nothing interrogates a gateway for what it accepts, so a model
   * claiming images its endpoint refuses is refused by the provider instead,
   * mid-turn.
   */
  input?: PiAiModality[]
  /**
   * Selectable reasoning efforts. Absent inherits the installed catalog
   * entry's capability (a hand-declared model has none and does not reason);
   * `false` declares a non-reasoning model, which is how a profile strips
   * reasoning from a catalog model its gateway cannot serve; a non-empty dict
   * declares the offered levels and their wire spellings.
   */
  reasoningEfforts?: false | PiAiReasoningEfforts
  /** pi-ai wire-compatibility switches for this model, winning over the route's per field; one its protocol does not declare is refused. */
  compat?: PiAiCompatProfile
}

/**
 * Customization of one installed catalog model, keyed by its id in the
 * route's `modelOverrides` dict — the same fields a `models` entry may set,
 * with the id living in the key. Unlike a `models` list, overrides leave the
 * rest of the catalog serving untouched, which is what makes "correct one
 * model, keep the other thirty-seven" a three-line edit.
 */
export type PiAiModelOverride = Omit<PiAiModelProfile, 'id'>

/**
 * Live model-list refresh for one route: where to fetch the provider's
 * published model document, and how long to wait for it.
 */
export interface PiAiCatalogRefresh {
  /** Absolute URL of the provider's model document. */
  url?: string
  /** Published layout of that document; resolution defaults it to `openrouter`. */
  format?: LiveCatalogFormat
  /**
   * Capability tags an entry must carry to be added. Absent or empty accepts
   * every entry; `[chat]` is what keeps a provider's image, audio, and
   * embedding models out of a text route.
   */
  requireTags?: string[]
  /** Abort the request after this many milliseconds; resolution defaults it. */
  timeoutMs?: number
}

/**
 * pi-ai wire-compatibility switches, set on the route (its models' default) or
 * per model (winning over the route, field by field).
 *
 * pi-ai decides each of these from the provider id and baseURL when no layer
 * sets it, and a private gateway's URL says nothing: for an endpoint it does
 * not recognize the detection answers as though it were OpenAI itself, which
 * is wrong for most OpenAI-compatible gateways. So every field here is one a
 * deployment must be able to state because nothing can infer it, while the
 * fields pi-ai's catalog sets for a named vendor stay withheld.
 *
 * A field belongs to the protocols whose upstream compat type declares it: a
 * model-level switch its protocol does not take fails resolution, and a
 * route-level one skips past models it cannot fit. "The three Responses
 * protocols" below means `openai-responses`, `azure-openai-responses`, and
 * `openai-codex-responses`, which pi-ai gives one shared compat type, so a
 * switch settable on one is settable on all three.
 */
export interface PiAiCompatProfile {
  /** Whether the endpoint accepts `store`; `openai-completions`. */
  supportsStore?: boolean
  /**
   * Whether the endpoint accepts the `developer` role for the system prompt,
   * which pi-ai sends only to a reasoning model; `false` keeps `system`.
   * `openai-completions` and the three Responses protocols.
   */
  supportsDeveloperRole?: boolean
  /** Whether the endpoint accepts `reasoning_effort`; `openai-completions`. */
  supportsReasoningEffort?: boolean
  /** Whether the endpoint accepts `stream_options: {include_usage: true}`; `openai-completions`. */
  supportsUsageInStreaming?: boolean
  /**
   * Whether streams include `finish_reason`; `false` lets pi-ai infer the
   * terminal reason when the stream ends; `openai-completions`.
   */
  supportsFinishReason?: boolean
  /** Which output-cap field the endpoint reads; `openai-completions`. */
  maxTokensField?: NonNullable<OpenAICompletionsCompat['maxTokensField']>
  /** Whether tool results must carry `name`; `openai-completions`. */
  requiresToolResultName?: boolean
  /** Whether a user message after tool results needs an assistant message between; `openai-completions`. */
  requiresAssistantAfterToolResult?: boolean
  /** Whether a replayed assistant message with no text sends `""` instead of `null` content; `openai-completions`. */
  requiresNonNullAssistantContent?: boolean
  /**
   * Whether a request without tools sends `"tools": []` once the conversation
   * holds tool calls or results, as some proxies in front of Anthropic require;
   * `openai-completions`.
   */
  requiresToolsWithToolHistory?: boolean
  /** Whether thinking blocks must travel as text in `<thinking>` delimiters; `openai-completions`. */
  requiresThinkingAsText?: boolean
  /** Whether replayed assistant messages need an empty `reasoning_content` while reasoning is on; `openai-completions`. */
  requiresReasoningContentOnAssistantMessages?: boolean
  /** Reasoning parameter format the endpoint expects; `openai-completions`. */
  thinkingFormat?: PiAiThinkingFormat
  /**
   * Kwargs sent as `chat_template_kwargs`, which pi-ai reads only under the
   * two `chat-template` thinking formats; `openai-completions`. Nothing checks
   * that pairing: the format in force may come from the installed catalog
   * entry or from pi-ai's own baseURL detection, neither of which resolution
   * can read, so kwargs set beside another format are sent nowhere.
   */
  chatTemplateKwargs?: Record<string, PiAiChatTemplateKwargValue>
  /** Arguments sent as `chat_template_args` under the `baseten` thinking format; `openai-completions`. */
  chatTemplateArgs?: Record<string, PiAiChatTemplateKwargValue>
  /** Whether the endpoint accepts `thinking_token_budget` to cap vLLM reasoning; `openai-completions`. */
  supportsThinkingTokenBudget?: boolean
  /**
   * Whether the endpoint accepts `strict` in tool definitions;
   * `openai-completions`, the three Responses protocols, `bedrock-converse-stream`,
   * `mistral-conversations`, `google-generative-ai`, `google-vertex`.
   */
  supportsStrictMode?: boolean
  /** Prompt-cache marker convention; `openai-completions`. */
  cacheControlFormat?: NonNullable<OpenAICompletionsCompat['cacheControlFormat']>
  /**
   * When to send `prompt_cache_key`: `auto` is pi-ai's endpoint detection,
   * `enabled` sends it whenever caching is active, `disabled` never sends it;
   * `openai-completions` and the three Responses protocols.
   */
  promptCacheKeyMode?: PiAiPromptCacheKeyMode
  /**
   * Whether the endpoint accepts long prompt-cache retention;
   * `openai-completions`, the three Responses protocols, `anthropic-messages`.
   */
  supportsLongCacheRetention?: boolean
  /** Whether the endpoint accepts per-tool `eager_input_streaming`; `anthropic-messages`. */
  supportsEagerToolInputStreaming?: boolean
  /** Whether the endpoint accepts `cache_control` on tool definitions; `anthropic-messages`. */
  supportsCacheControlOnTools?: boolean
  /** Whether the endpoint accepts the `temperature` request field; `anthropic-messages`. */
  supportsTemperature?: boolean
  /** Whether to force adaptive thinking regardless of model id; `anthropic-messages`. */
  forceAdaptiveThinking?: boolean
  /** Whether to replay an empty thinking signature instead of converting thinking to text; `anthropic-messages`. */
  allowEmptySignature?: boolean
  /** Whether the endpoint accepts Anthropic strict tool schemas; `anthropic-messages`. */
  supportsStrictTools?: boolean
  /**
   * Whether the endpoint continues Anthropic message threads, sending only the
   * messages after the previous reply; pi-ai enables it for `api.anthropic.com`
   * alone, so a gateway that forwards the `thread` field states it; `anthropic-messages`.
   */
  supportsMessageThreads?: boolean
}

/** One request modality a pi-ai model may accept. */
export type PiAiModality = Model<Api>['input'][number]

/**
 * Selectable reasoning efforts for one model: each key is a level the model
 * offers (and selectors show), and its value is the wire spelling dispatch
 * sends for it. `off` alone may leave its value empty — "supported, send
 * nothing" — because for most providers not thinking is the parameter's
 * absence; every other declared level must name a wire value. A level absent
 * from the dict is not offered.
 */
export type PiAiReasoningEfforts = Partial<Record<ModelThinkingLevel, string | null>>

/**
 * Which published layout a provider's document uses.
 *
 * `openrouter` states capacities, modalities, and accepted parameters at the
 * top of each entry. `openai-models` is the plain OpenAI `GET /models` listing
 * — an id and little else — which providers extend under `metadata`; DeepInfra
 * puts capacities, per-token prices, and capability tags there.
 */
export type LiveCatalogFormat = 'openrouter' | 'openai-models'

/** One reasoning-dispatch wire format a profile may name. */
export type PiAiThinkingFormat = NonNullable<OpenAICompletionsCompat['thinkingFormat']>

/**
 * One `chat_template_kwargs` or `chat_template_args` value as a profile states
 * it. {@link EveryProfileFieldMatchesUpstream} proves it equals pi-ai's value
 * under {@link WithoutExplicitUndefined}.
 */
export type PiAiChatTemplateKwargValue = string | number | boolean | null | PiAiChatTemplatePlaceholder

/** The `prompt_cache_key` sending modes pi-ai accepts. */
export type PiAiPromptCacheKeyMode = NonNullable<OpenAICompletionsCompat['promptCacheKeyMode']>

/** A `chat_template_kwargs` or `chat_template_args` value that dispatch fills from the request's thinking state. */
export interface PiAiChatTemplatePlaceholder {
  /** The request-state value sent in this position. */
  $var: PiAiChatTemplateVar
  /** Whether the key is left out of the request while thinking is off. */
  omitWhenOff?: boolean
}

/**
 * The request-state placeholders a `chat_template_kwargs` value may name.
 * {@link EveryProfileFieldMatchesUpstream} fails compilation when pi-ai's set differs.
 */
export type PiAiChatTemplateVar = 'thinking.enabled' | 'thinking.effort' | 'thinking.budget'
```

依赖：`Api` （`@earendil-works/pi-ai`） · `CacheRetention` （`@earendil-works/pi-ai`） · `Model` （`@earendil-works/pi-ai`） · `ModelThinkingLevel` （`@earendil-works/pi-ai`） · `OpenAICompletionsCompat` （`@earendil-works/pi-ai`） · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · `ThinkingBudgets` （`@earendil-works/pi-ai`） · `Transport` （`@earendil-works/pi-ai`）

来源：[`packages/llm/llm-pi-ai/src/config.ts`](../packages/llm/llm-pi-ai/src/config.ts)

<a id="aevenllm-replay"></a>

## `@aeven/llm-replay`

需要：`llm`

```ts config-catalog
/** Plugin config: the {@link ReplayConfig} inputs, each defaulting to its `AVN_SNAPSHOT_*` env var in `apply`. */
export interface Config {
  /** Override the fixture path; defaults to `$AVN_SNAPSHOT_FILE`. */
  file?: string
  /** Override the sidecar path; defaults to `$AVN_SNAPSHOT_OVERRIDE`. */
  overrideFile?: string
  /**
   * Override the child-log paths; defaults to `$AVN_SNAPSHOT_CHILD_FILES` (a
   * path-separator-delimited list). Each is a recorded subagent session log for
   * a nested-agent scenario; absent/empty for a single-session scenario.
   */
  childFiles?: string[]
  /** Optional replay-only provider catalog; absent or empty selects catch-all waterfall replay. */
  providers?: ReplayProviderConfig[]
  /** Optional per-chunk pacing delay in ms (see {@link ReplayConfig.paceMs}); absent keeps burst yield. */
  paceMs?: number
}

/** One provider route exposed by the replay adapter. */
export interface ReplayProviderConfig {
  /** Provider route used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Advisory models exposed to replay scenarios that exercise discovery. */
  models?: ReplayModelConfig[]
  /** Optional provider-owned retry policy used by assembled recovery snapshots. */
  retryPolicy?: RetryPolicyConfig
}

/** One model exposed by a replay-only provider catalog. */
export interface ReplayModelConfig {
  /** Model id used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Optional selector description. */
  description?: string
  /** Optional positive integer context capacity published by the replay adapter. */
  contextWindow?: number
  /** Optional declared input modalities, so a scenario can exercise capability gates (e.g. image-capable `read_image`). */
  inputModalities?: readonly ModelModality[]
  /**
   * Optional per-request output cap the replay route materializes when callers
   * omit one, so replay reconstructs the request header a live catalog produced.
   */
  defaultMaxTokens?: number
  /**
   * Optional flat visual-token price the replay route declares for every
   * retained request image, so keyless scenarios exercise route-priced
   * request pressure; each occurrence is priced at this value plus its
   * request-preview handle text. Requires {@link inputModalities} to include
   * `image` — a text-only route never sends visual tokens. Absent declares
   * no image pricing.
   */
  imageRequestTokens?: number
  /** Optional reasoning-effort ids the replay route accepts, in display order. */
  reasoningEfforts?: string[]
  /**
   * Optional effort materialized when callers omit one; must appear in
   * {@link reasoningEfforts} or call resolution rejects the route.
   */
  defaultReasoningEffort?: string
}
```

依赖：[`ModelModality`](../packages/llm/llm/src/index.ts) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts)

来源：[`packages/test-support/llm-replay/src/index.ts`](../packages/test-support/llm-replay/src/index.ts)

<a id="aevenllm-retry"></a>

## `@aeven/llm-retry`

需要：`agents` · `sessionProjections`

```ts config-catalog
/** This policy executor has no config; providers own `retryPolicy`. */
export type Config = Readonly<Record<string, never>>
```

来源：[`packages/llm/llm-retry/src/index.ts`](../packages/llm/llm-retry/src/index.ts)

<a id="aevenlsp-stdio"></a>

## `@aeven/lsp-stdio`

需要：`fs` · `lsp` · `subprocess`

```ts config-catalog
/** Plugin configuration: provider id → local language-server configuration. */
export interface Config {
  /** Non-empty table of stable provider ids to independent local server configurations. */
  servers: Record<string, LspLocalServerConfig>
}

/** One configured local language server and its host bounds. */
export interface LspLocalServerConfig {
  /** Executable to spawn (absolute, or resolved on PATH at load). */
  command: string
  /** Lowercase leading-dot extension → LSP language id (e.g. `{ '.ts': 'typescript' }`). */
  extensionToLanguage: Record<string, string>
  /** Arguments passed to the executable (no shell). Default `[]`. */
  args?: string[]
  /** Extra env vars merged on top of the scrubbed ambient env. Default `{}`. */
  env?: Record<string, string>
  /** Static `initialize` options forwarded to the server. Default `null`. */
  initializationOptions?: unknown
  /** Static answer to every `workspace/configuration` item. Default `null`. */
  configuration?: unknown
  /** Largest single framed message accepted from the server (bytes). Default 16000000. */
  maxMessageBytes?: number
  /** Largest stderr tail retained for diagnostics (bytes). Default 1000000. */
  maxStderrBytes?: number
  /** Largest source file this host will open (bytes). Default 4000000. */
  maxDocumentBytes?: number
  /** Graceful `shutdown`/`exit` budget before escalation (ms). Default 5000. */
  shutdownTimeoutMs?: number
  /** Request-cancel and SIGTERM→SIGKILL grace (ms). Default 2000. */
  killGraceMs?: number
}
```

来源：[`packages/lsp/lsp-stdio/src/index.ts`](../packages/lsp/lsp-stdio/src/index.ts)

<a id="aevenmac-export"></a>

## `@aeven/mac-export`

```ts config-catalog
/** Plugin configuration. Invalid values fail plugin load. */
export interface Config {
  /**
   * Whether this device makes files for the account's other devices (default false). Only a Mac makes them, and only
   * the formats whose app is installed.
   */
  exporter: boolean
  /** The exporter script of each format; omitted, the shipped CV and slides skills' `scripts/export.mjs`. */
  scripts?: Partial<Record<MacExportFormat, string>>
  /** Most milliseconds one export may take on this Mac, waiting for the page to arrive included. */
  exportMs: number
  /** Most milliseconds a requesting device waits for the Mac's answer. */
  answerMs: number
  /** Most milliseconds a requesting device waits for the made file to arrive after the answer. */
  arriveMs: number
}

/** A Mac app file format a Mac of the account can make: `pages` from a CV page, `keynote` from a deck page. */
export type MacExportFormat = 'pages' | 'keynote'
```

来源：[`packages/sync/mac-export/src/index.ts`](../packages/sync/mac-export/src/index.ts)

<a id="aevenmail"></a>

## `@aeven/mail`

```ts config-catalog
/** Deployment limits and timing for every mail account. */
export interface Config {
  /** TCP, TLS, and greeting budget in milliseconds. */
  timeoutMs: number
  /** Socket inactivity budget in milliseconds. */
  socketTimeoutMs: number
  /** How long an unused IMAP connection stays open. */
  idleTimeoutMs: number
  /** Upper bound on envelopes returned by one search. */
  searchMaxResults: number
  /** Upper bound on body characters returned by one read. */
  bodyMaxChars: number
  /** Largest message read or attachment saved, in bytes. */
  messageMaxBytes: number
  /** Newest POP3 messages whose headers one search reads. */
  pop3ScanLimit: number
  /** Messages one account may send per rolling hour. */
  sendsPerHour: number
}
```

来源：[`packages/mail/mail/src/index.ts`](../packages/mail/mail/src/index.ts)

<a id="aevenmcp-client"></a>

## `@aeven/mcp-client`

需要：`tools`

```ts config-catalog
/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** What the server's tools act on, for the model's tool index (`Chrome the user can see`); omission shows the server name. */
  title?: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /**
   * Start the server through the mounted subprocess provider (`ctx.subprocess`), which owns how it starts and ends its
   * whole process tree. Absent or false, the MCP SDK forks the Host for it, which holds the event loop of a large Host
   * for tens of milliseconds per server. On, a missing provider fails the connection.
   */
  managedProcess?: boolean
  /** Raw MCP tool names admitted to the registry; omission admits every discovered tool. */
  allowedTools?: string[]
  /** Per-tool-call timeout in milliseconds. */
  toolCallTimeoutMs: number
  /**
   * A note appended to a tool's result, by raw tool name: `{arg}` is replaced by that call argument and
   * `{arg|fallback}` by the argument or, when it is absent or empty, the fallback. For a tool whose result covers
   * only the range it was asked for, the note says which range, so the result cannot be read as wider than it is.
   */
  resultNotes?: Record<string, string>
  /**
   * Type long or multi-line `fill` / `fill_form` text values with keystrokes. chrome-devtools-mcp only: its fill
   * assigns a value of 100 characters or more to the element directly, which a framework-controlled field (React,
   * HubSpot forms) drops on its next render, and types a shorter one with a plain Enter per line break, which sends a
   * chat message or submits a form. On, each such value is sent as `click`, select-all `press_key`, then `type_text`
   * per line with a `Shift+Enter` `press_key` between lines; other values and elements keep the single fill call.
   * Absent or false sends every call unchanged.
   */
  fillByTyping?: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /**
   * Hold plugin activation until the initial connection and tool discovery settle. Off, the plugin activates at
   * once and the server's tools register when it connects, so a slow server does not delay its tree's readiness;
   * `failOnStartupError` then cannot apply and is refused at load. Absent waits.
   */
  awaitStartup?: boolean
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** What the server's tools act on, for the model's tool index (`Chrome the user can see`); omission shows the server name. */
  title?: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /** Per-tool-call timeout in milliseconds. */
  toolCallTimeoutMs: number
  /**
   * A note appended to a tool's result, by raw tool name: `{arg}` is replaced by that call argument and
   * `{arg|fallback}` by the argument or, when it is absent or empty, the fallback. For a tool whose result covers
   * only the range it was asked for, the note says which range, so the result cannot be read as wider than it is.
   */
  resultNotes?: Record<string, string>
  /**
   * Type long or multi-line `fill` / `fill_form` text values with keystrokes. chrome-devtools-mcp only: its fill
   * assigns a value of 100 characters or more to the element directly, which a framework-controlled field (React,
   * HubSpot forms) drops on its next render, and types a shorter one with a plain Enter per line break, which sends a
   * chat message or submits a form. On, each such value is sent as `click`, select-all `press_key`, then `type_text`
   * per line with a `Shift+Enter` `press_key` between lines; other values and elements keep the single fill call.
   * Absent or false sends every call unchanged.
   */
  fillByTyping?: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /**
   * Hold plugin activation until the initial connection and tool discovery settle. Off, the plugin activates at
   * once and the server's tools register when it connects, so a slow server does not delay its tree's readiness;
   * `failOnStartupError` then cannot apply and is refused at load. Absent waits.
   */
  awaitStartup?: boolean
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}
```

来源：[`packages/mcp/mcp-client/src/index.ts`](../packages/mcp/mcp-client/src/index.ts)

<a id="aevenmedia"></a>

## `@aeven/media`

```ts config-catalog
/**
 * Config for the media seam. Each field pins which provider wins for one kind;
 * both are optional, and a single registered usable provider auto-selects. A
 * request may also name its provider, which outranks both.
 */
export interface MediaRuntimeConfig {
  /** Explicit image provider id. Omitted = auto-select when exactly one usable. */
  readonly imageProvider?: string
  /** Explicit video provider id. Omitted = auto-select when exactly one usable. */
  readonly videoProvider?: string
  /**
   * ffmpeg executable, a path or a name on PATH, that takes the frames a clip is checked by. Omitted = the bundled
   * `@aeven/ffmpeg-<platform>-<arch>` copy. A deployment with neither makes no video for a turn that is checked,
   * through a provider that does not check its own. Looked for only when such a turn asks for a video.
   */
  readonly ffmpegPath?: string
  /** How many frames, spread over the clip, one clip is checked by. */
  readonly checkFrames?: number
  /** Width of a checked frame in pixels. */
  readonly checkFrameWidth?: number
  /** Wall-clock limit for taking one clip's frames, in milliseconds. */
  readonly checkFramesTimeoutMs?: number
}
```

来源：[`packages/media/media/src/index.ts`](../packages/media/media/src/index.ts)

<a id="aevenmedia-aeven"></a>

## `@aeven/media-aeven`

需要：`media`

```ts config-catalog
/** Config for the Aeven media providers. */
export interface Config {
  /** Registry key under `ctx.media`. Defaults to `aeven`. */
  id?: string
  /** Aeven API origin; `/v1` is appended. Defaults to the development gateway. */
  apiUrl?: string
  /** Credential reference holding the signed-in session; defaults to `AEVEN_TOKEN`. */
  apiKeyEnv?: string
  /** Largest finished clip one download accepts, in bytes. */
  maxVideoBytes?: number
  /** Wall-clock limit for one content check, in milliseconds; past it nothing is made. */
  checkTimeoutMs?: number
}
```

来源：[`packages/media/media-aeven/src/index.ts`](../packages/media/media-aeven/src/index.ts)

<a id="aevenmedia-deepinfra"></a>

## `@aeven/media-deepinfra`

需要：`media`

```ts config-catalog
/** Config for the DeepInfra media provider. */
export interface Config {
  /** Registry key under `ctx.media`. Defaults to `deepinfra`. */
  id?: string
  /** Credential reference resolved through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Ceiling on one retrieved clip, in bytes. */
  maxVideoBytes?: number
  /** Ceiling on one downloaded native image, in bytes. */
  maxImageBytes?: number
}
```

来源：[`packages/media/media-deepinfra/src/index.ts`](../packages/media/media-deepinfra/src/index.ts)

<a id="aevenmedia-openrouter"></a>

## `@aeven/media-openrouter`

需要：`media`

```ts config-catalog
/** Config for the OpenRouter media provider. */
export interface Config {
  /** Registry key under `ctx.media`. Defaults to `openrouter`. */
  id?: string
  /** Credential reference resolved through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Ceiling on one retrieved clip, in bytes. */
  maxVideoBytes?: number
}
```

来源：[`packages/media/media-openrouter/src/index.ts`](../packages/media/media-openrouter/src/index.ts)

<a id="aevenmedia-pi-ai"></a>

## `@aeven/media-pi-ai`

需要：`media`

```ts config-catalog
/**
 * Config for the pi-ai images provider. `id` is the registry key a request or
 * the seam's config names; it defaults to the upstream provider's own id so a
 * single-provider deployment needs no configuration at all.
 */
export interface Config {
  /** Registry key under `ctx.media`. Defaults to `openrouter`. */
  id?: string
  /** Credential reference resolved through `ctx.credentials`. */
  apiKeyEnv?: string
}
```

来源：[`packages/media/media-pi-ai/src/index.ts`](../packages/media/media-pi-ai/src/index.ts)

<a id="aevenmemory-context"></a>

## `@aeven/memory-context`

需要：`agents` · `memory` · `systemPrompt`

```ts config-catalog
/** Consumer configuration. */
export interface Config {
  /** Recall memory for every accepted user or approved automation turn. */
  recall: boolean
  /** Hand completed turns to the memory provider. */
  capture: boolean
  /** Hard budget for one turn-start recall, in milliseconds; the turn proceeds without memory when it elapses. */
  recallTimeoutMs: number
  /** Maximum characters of one injected memory block, framing included. */
  contextMaxChars: number
  /**
   * Maximum characters of one memory line in the block; a longer memory keeps its opening fact, and its
   * detail stays behind `memory_get`.
   */
  itemMaxChars: number
  /**
   * Maximum recalled items from each domain when the provider did not judge relevance, or the judgment failed and the
   * hits are a mechanical fallback.
   */
  domainMaxItems: Record<MemoryDomain, number>
  /** Maximum recalled items in one unjudged block, chosen in rank order across domains. */
  maxItems: number
  /**
   * Maximum recalled items in one block whose hits the provider's relevance judgment chose. The judgment already
   * dropped every memory that does not help the reply, so no domain is capped: a question about one subject receives
   * all the facts about it that fit, up to this count.
   */
  judgedMaxItems: number
  /** Most memories one block states when the provider delivered every candidate without a relevance judgment. */
  unjudgedMaxItems: number
  /** Character budget of a block of unjudged candidates, in place of `contextMaxChars`. */
  unjudgedMaxChars: number
  /**
   * Most lines from each domain in a block of unjudged candidates. Nothing checked that task experience and general
   * knowledge fit the message, so they get few lines; memories about the person and the project are bounded by
   * `unjudgedMaxItems` alone.
   */
  unjudgedDomainMaxItems: Record<MemoryDomain, number>
  /**
   * Most memories listed for a past time the message names, such as yesterday or last week; they lead the block,
   * oldest first. 0 lists none.
   */
  periodItems: number
  /** Hour of the next morning up to which a named day runs, so an evening recorded after midnight belongs to it. */
  dayEndHour: number
  /**
   * Characters of the person's earlier messages in the same session that join the turn's own text in the recall
   * query, newest first. A follow-up such as "what should I reply to her?" names nobody, so without the earlier
   * messages recall searches for the follow-up's words alone. `0` recalls on the turn's text alone.
   */
  queryContextChars: number
  /**
   * Hours back from which a session's first turn, and any later turn the relevance judgment finds personal, also
   * offers the person's newest memories about themselves as recall candidates: recall searches the turn's words, so
   * without them the reply cannot know what the person is going through unless their words happen to match it. They
   * pass the same relevance judgment as every other candidate. `0` turns it off.
   */
  recentPersonHours: number
  /** Most memories about the person one recall offers from the last `recentPersonHours`. */
  recentPersonItems: number
  /**
   * Most of those memories taken from any one conversation, newest first. Every recent conversation is sampled, so a
   * long one (a biography session that stored dozens of facts) cannot hide a short one about how the person is doing.
   */
  recentPersonPerSession: number
  /**
   * Deliver the person-profile block: today's date, the yearly dates memory records that fall today or within
   * `upcomingDays` with the ages they make, current ages from recorded birth dates, and the profile the provider
   * distilled from all of the person's memories regardless of age. It enters a session's first turn and the first
   * turn of each later day.
   */
  profile: boolean
  /** Days ahead whose recorded birthdays and anniversaries the profile block lists. */
  upcomingDays: number
  /** System-prompt section order of the memory guidance. */
  promptOrder: number
}
```

依赖：[`MemoryDomain`](../packages/memory/memory/src/index.ts)

来源：[`packages/memory/memory-context/src/index.ts`](../packages/memory/memory-context/src/index.ts)

<a id="aevenmemory-invariants"></a>

## `@aeven/memory-invariants`

```ts config-catalog
/** Provider configuration. */
export interface Config {
  /** Absolute directory holding one document per owner. */
  root: string
  /**
   * Bound on the rendered content of one owner's block, framing and item lines included. It is paid for on every
   * request, so it stays bounded, and every write is refused rather than clipped when a statement would not fit.
   * The shipped default holds roughly twenty statements: the block is stable while the user leaves it alone, so it
   * sits in the cached prompt prefix, and it is the user's own floor rather than retrieved context.
   */
  maxChars: number
}
```

来源：[`packages/memory/memory-invariants/src/index.ts`](../packages/memory/memory-invariants/src/index.ts)

<a id="aevenmemory-memos"></a>

## `@aeven/memory-memos`

需要：`memory` · `llm`

```ts config-catalog
/** Provider configuration. */
export interface Config {
  /** Absolute MemOS runtime root holding the `config.yaml` every account's core uses; `MEMOS_HOME` overrides it. */
  home: string
  /** Absolute directory of per-account subtrees; each account's MemOS data lives in `<account>/memory`. */
  accounts: string
  /** Route MemOS auxiliary LLM calls through the owning session's `ctx.llm` route when `config.yaml` names no provider. */
  hostLlm: boolean
  /** How long one route's reasoning capability stays cached, in milliseconds. */
  capabilityTtlMs: number
  /** Deadline of one auxiliary LLM call whose MemOS request names none, in milliseconds. */
  auxiliaryTimeoutMs: number
  /**
   * Longest one background write (a turn's capture, a session close) holds its session's write queue, in
   * milliseconds; past it the next write starts and the late one is reported when it settles.
   */
  writeTimeoutMs: number
  /**
   * Language of stored summaries and learned knowledge written through the Host bridge; `auto` detects
   * English or Chinese from each request's text.
   */
  language: MemoryLanguage
  /**
   * Classify each captured turn as person, project, or world memory and detect corrections on the session's route; needs `hostLlm`.
   * The judgment rides on MemOS's summarize request for the turn's final reply, with one short classification call as the fallback.
   */
  classifyDomains: boolean
  /** Bound on one fallback domain classification call, in milliseconds. */
  classifyTimeoutMs: number
  /** Number of trace candidates MemOS ranks for turn-start recall before Aeven orders them. */
  candidateTraces: number
  /**
   * Longest request or reply text one stored memory keeps; longer text keeps its beginning and end. A learned
   * procedure is stored as one request text, so this bounds the procedure `memory_get` can read back.
   */
  maxTextChars: number
  /**
   * Run MemOS's learning pipeline — reward scoring, policy induction, world models, skill crystallization, and
   * feedback — on each closed episode; false keeps the lightweight capture-and-recall pipeline. Overrides
   * `algorithm.lightweightMemory.enabled` in `config.yaml`. Each stage spends auxiliary calls on the owning session's route.
   */
  learning: boolean
  /**
   * Local embedding model behind vector recall, applied when `config.yaml` keeps MemOS's `local` embedding
   * provider; it overrides that file's `embedding.model`, prefixes, `device`, `dtype`, and `maxInputTokens`. Changing the model,
   * a prefix, or the piece size re-embeds each account's stored memory once, in the background, when its core opens.
   */
  embedding: EmbeddingConfig
  /** Vectors re-embedded per batch when an account's memory is re-indexed. */
  reindexBatchSize: number
  /** How this device publishes memory changes to the account's other devices while account sync serves it. */
  sync: MemorySyncTuning
  /**
   * Open an account's memory as soon as its sync vault is served here, instead of at its first session, so the
   * memory its other devices hold is in place before the account's first turn. A Host that serves an account's
   * browser sessions sets it; a device the user signs in to opens memory with its first session either way.
   */
  openOnSync: boolean
  /**
   * Load an account's memory when it signs in on this Host, instead of during its first turn: the first recall
   * after a start otherwise opens the database, builds the vector index, and lists the person memories inside
   * its own time limit, and delivers nothing when they take longer. Only an account that already has a memory
   * database is loaded. A personal device sets it; a Host serving many accounts would hold every signed-in
   * account's index in memory.
   */
  warmOnSignIn: boolean
  /** Use account workspace ids for project memory on a hosted Host; desktop keeps directory-based namespaces. */
  workspaceIdentity: boolean
  /**
   * Where the local embedding model runs. `worker` loads it in one worker thread when the provider starts and
   * embeds there, so neither the load nor an embedding batch occupies the Host's event loop; `host` loads it in
   * the Host process at the first embedding.
   */
  embeddingExecution: 'host' | 'worker'
  /**
   * Worker threads that run the MemOS cores. Each account's core, with its database connection and in-memory
   * vector index, lives on one worker, so search, ranking, and capture never occupy the Host's event loop and
   * accounts on different workers run in parallel. `0` runs every core in the Host process.
   */
  coreWorkers: number
  /** How long a core worker waits for the Host's maintenance verdict before it skips that maintenance run. */
  coreGateTimeoutMs: number
  /**
   * Core calls whose session route is kept for the LLM requests their work issues after the call returned, such as
   * a turn's capture. Work of a call dropped from this window fails its LLM requests as work outside a session does.
   */
  coreCallContexts: number
  /** Delay between an account's sign-in and the load `warmOnSignIn` starts, so a Host start serves its window first. */
  warmDelayMs: number
  /** Unfinished embedding requests accepted per account. */
  embeddingQueuePerAccount: number
  /** Unfinished embedding requests accepted across the Host. */
  embeddingQueueTotal: number
  /**
   * Separate episodes whose traces must support a pattern before MemOS induces a policy from it
   * (`l2Induction.minEpisodesForInduction`); one episode is a single example, not a pattern.
   */
  minEpisodesForInduction: number
  /** Recall `candidate` policies beside `active` ones (`retrieval.includeCandidatePolicies`). */
  candidatePolicies: boolean
  /** MemOS Skills one recall delivers at most (`retrieval.tier1TopK`). */
  skillsPerTurn: number
  /**
   * Learned value a remembered or imported fact ranks with at least (`retrieval.rememberedFactValue`). Such a fact
   * never takes part in a rewarded task, so its own value stays 0 and rewarded conversation traces, tool-step logs
   * included, would always outrank it.
   */
  rememberedFactValue: number
  /**
   * Trace tags that rank with at least `rememberedFactValue` (`retrieval.rememberedFactTags`). A fact the turn
   * judgment filed under the person or a project carries its conversation's reward, which is lowest exactly when the
   * person had to correct the assistant, so it ranks like a remembered fact.
   */
  rememberedFactTags: string[]
  /**
   * Sentences of the person's message that get their own turn-start retrieval beside the conversation query; 0 runs
   * the conversation query alone. A message that opens on one subject and asks about another is otherwise matched
   * only to memories of its first subject.
   */
  sentenceRetrievals: number
  /** Top hits each sentence retrieval adds to the candidates the relevance judgment reads. */
  sentenceHits: number
  /**
   * Most learned procedures a turn-start recall offers the relevance judgment beside what retrieval found, chosen by
   * how close their name and description are to the request (see `procedureMinMargin`) or by the words they share
   * with it. Procedures are few among all memories and are written as steps, so retrieval on the person's words
   * seldom returns them. `0` offers none.
   */
  procedureCandidates: number
  /**
   * How far above the median similarity of the owner's procedures a procedure's cosine similarity to the request
   * must stand to be offered. The embedding model's similarities sit in a narrow band, so the cutoff is relative;
   * `multilingual-e5-small` puts a matching procedure 0.036 to 0.11 above the median and an unrelated one within
   * 0.03. Used with the local embedding provider; other providers choose by shared words alone.
   */
  procedureMinMargin: number
  /**
   * Longest the turn-start relevance judgment may take, in milliseconds, inside the recall's own budget; when it fails
   * or runs out, at most two mechanically ranked memories are delivered and the recall is marked degraded.
   */
  relevanceTimeoutMs: number
  /**
   * Milliseconds after which an unanswered relevance judgment is sent a second time with the same prompt; the first
   * usable answer is kept and the other request is cancelled. A judgment that fails earlier is resent at once while
   * time remains. `0` sends one request only.
   */
  relevanceHedgeMs: number
  /**
   * Shortest window the relevance judgment gets, in milliseconds, even when retrieval used most of the recall budget;
   * the recall then finishes up to this long after its budget. Capped by `relevanceTimeoutMs`; `0` gives the judgment
   * only what retrieval left.
   */
  relevanceMinMs: number
  /**
   * Person profile distilled from all of the owner's person memories regardless of age, delivered at the start of
   * every conversation; needs `hostLlm`. Recorded dates are delivered whether or not it is enabled.
   */
  profile: ProfileConfig
}

/** Natural language MemOS writes stored memory in; `auto` follows the language of the captured user text. */
export type MemoryLanguage = 'auto' | 'en' | 'zh'

/** Local embedding model settings. */
export interface EmbeddingConfig {
  /** Hugging Face model id loaded through transformers.js. */
  model: string
  /** Prepended to every recall query; E5 models require `query: `. */
  queryPrefix: string
  /** Prepended to every stored text; E5 models require `passage: `. */
  documentPrefix: string
  /** transformers.js execution device, such as `cpu`, `coreml`, or `webgpu`. */
  device: string
  /** transformers.js weight precision, such as `q8`, `fp16`, or `fp32`. */
  dtype: string
  /**
   * Estimated tokens per embedded piece; MemOS splits a longer text into pieces and pools their vectors. Keep it
   * within the model's input window (512 for E5), or the model truncates each piece.
   */
  maxInputTokens: number
  /**
   * Cosine cutoffs on this model's scale. A model's similarity scale is its own: E5 scores unrelated texts
   * around 0.8 where MiniLM scores them near 0.1, so MemOS's defaults admit everything under E5. The defaults
   * map MemOS's MiniLM values to E5 by matching the share of memory pairs each cutoff keeps.
   */
  similarity: SimilarityConfig
}

/** Tuning the provider configures. */
export interface MemorySyncTuning {
  /** Interval between drains of recorded changes, in milliseconds. */
  drainMs: number
  /** Changes published per drain. */
  drainBatch: number
  /** Pause between two shard documents applied from other devices, in milliseconds. */
  applyPauseMs: number
  /** Queued sync frames above which a drain waits for the next interval. */
  outboxLimit: number
  /** Lifetime of this device's claim on the account's memory maintenance, in milliseconds. */
  maintenanceTtlMs: number
  /** Interval between renewals of that claim, in milliseconds. */
  maintenanceRenewMs: number
  /**
   * Memory sessions whose forgotten rows this device withdraws when its mirror starts, before it applies other
   * devices' changes, to restore the memories of a conversation erased by mistake: the forget marks of the rows this
   * device holds for the session (its session row, episodes, traces, and the policy links, skill trials, and feedback
   * that name them) are removed and those rows publish again. Each session is withdrawn once per device, so forgetting
   * it again later stands.
   */
  withdrawForgotten: string[]
}

/** Person profile settings. */
export interface ProfileConfig {
  /** Distill and deliver the profile. */
  enabled: boolean
  /** Longest profile, in characters. */
  maxChars: number
  /** Memories folded into the profile per distillation call. */
  batchFacts: number
  /** Shortest interval between two checks of one owner for memories newer than the profile, in milliseconds. */
  refreshMs: number
  /** Longest one distillation call may take, in milliseconds. */
  timeoutMs: number
}

/** Embedding-scale cosine cutoffs applied to MemOS's algorithm configuration. */
export interface SimilarityConfig {
  /** Minimum query-to-memory cosine for a recalled trace (`retrieval.minTraceSim`). */
  trace: number
  /** Minimum query-to-episode-goal cosine (`retrieval.episodeGoalMinSim`). */
  episodeGoal: number
  /** Minimum cosine to attach a new trace to an existing policy (`l2Induction.minSimilarity`). */
  policyAssociation: number
  /** Minimum cosine to merge feedback into an existing policy (`feedback.mergeSimilarity`). */
  policyMerge: number
  /** Minimum cosine for two policies to share a world model (`l3Abstraction.clusterMinSimilarity`). */
  policyCluster: number
}
```

来源：[`packages/memory/memory-memos/src/index.ts`](../packages/memory/memory-memos/src/index.ts)

<a id="aevenmessage-feedback"></a>

## `@aeven/message-feedback`

需要：`storageDomain` · `sessionPersistence` · `sessions`

```ts config-catalog
/** Required deployment policy for optional notes. */
export interface Config {
  /** Maximum UTF-8 byte length accepted for one note. */
  readonly maxNoteBytes: number
}
```

来源：[`packages/feedback/message-feedback/src/index.ts`](../packages/feedback/message-feedback/src/index.ts)

<a id="aevenmotion"></a>

## `@aeven/motion`

```ts config-catalog
/** Composition defaults for requests that omit a field. */
export interface Config {
  /** Frame rate of a request that names none. */
  fps: MotionFps
  /** Quality tier of a request that names none. */
  quality: MotionQuality
  /** Thresholds an audited render's samples are judged against. */
  audit: MotionAuditRules
}

/** Frame rates a motion film is rendered at. */
export type MotionFps = 24 | 30 | 60

/** Encoding quality tiers, from fastest and smallest to slowest and sharpest. */
export type MotionQuality = 'draft' | 'standard' | 'high'

/** Thresholds of {@link summarizeAudit}. */
export interface MotionAuditRules {
  /** Smallest reading text, as a share of the frame's short side. */
  readonly typeFloorFraction: number
  /** Opacity below which text counts as too faint to read, and above which it counts as reading text. */
  readonly readOpacity: number
  /** Seconds a problem must hold before it is reported, which leaves out entrances, exits, and scene changes. */
  readonly minHeldSeconds: number
  /** Share of an element's time on screen a layout problem must cover before it is reported. */
  readonly minHeldShare: number
  /** Seconds any line needs on screen before its words. */
  readonly holdBaseSeconds: number
  /** Further seconds a line needs per word. */
  readonly holdPerWordSeconds: number
  /** Most findings returned; errors come first. */
  readonly maxFindings: number
}
```

来源：[`packages/motion/motion/src/index.ts`](../packages/motion/motion/src/index.ts)

<a id="aevenmotion-hyperframes"></a>

## `@aeven/motion-hyperframes`

需要：`motion`

```ts config-catalog
/** Executables, browser, and fallback encoding of the HyperFrames renderer. */
export interface Config {
  /** ffmpeg executable; omitted, the bundled `@aeven/ffmpeg-<platform>-<arch>` copy. */
  ffmpegPath?: string
  /** ffprobe executable; omitted, the bundled copy beside ffmpeg. */
  ffprobePath?: string
  /** Chromium executable; omitted, an installed Chrome, Chromium, Edge, or Brave, else a downloaded headless shell. */
  browserPath?: string
  /** Directory the downloaded headless shell is installed into. */
  browserCacheDir: string
  /** H.264 encoders tried in order when HyperFrames finds no hardware encoder. */
  fallbackEncoders: string[]
  /** ProRes profile of the intermediate the fallback encoder reads. */
  intermediateProfile: IntermediateProfile
  /** Fallback encoder video bitrate per quality tier. */
  fallbackBitrate: Record<MotionQuality, string>
  /** Width in pixels of the stills a render returns. */
  stillWidth: number
  /** How long the audit page may take to load a composition and report its player ready, in milliseconds. */
  auditReadyMs: number
}

/** ProRes profiles the intermediate may use; all are 4:2:2 without alpha. */
export type IntermediateProfile = 'hq' | '422' | 'lt'
```

依赖：[`MotionQuality`](../packages/motion/motion/src/index.ts)

来源：[`packages/motion/motion-hyperframes/src/index.ts`](../packages/motion/motion-hyperframes/src/index.ts)

<a id="aevenmotion-sandbox"></a>

## `@aeven/motion-sandbox`

需要：`motion` · `fs` · `shell`

```ts config-catalog
/** Bounds on a bundle and on a render. */
export interface Config {
  /** Most files one composition folder may hold. */
  maxFiles: number
  /** Most bytes the folder's files may total. */
  maxBytes: number
  /** The sandbox command that renders a page to an MP4. */
  command: string
  /** How long one render may run, in milliseconds. */
  timeoutMs: number
  /** Most bytes of the command's JSON result, which carries the stills. */
  resultMaxBytes: number
  /** H.264 constant rate factor per quality tier for a page that is no HyperFrames composition; lower is sharper and larger. */
  crf: Record<MotionQuality, number>
  /** Pixel width of returned stills. */
  stillWidth: number
}
```

依赖：[`MotionQuality`](../packages/motion/motion/src/index.ts)

来源：[`packages/motion/motion-sandbox/src/index.ts`](../packages/motion/motion-sandbox/src/index.ts)

<a id="aevenpermission-presets"></a>

## `@aeven/permission-presets`

需要：`shell` · `approval` · `sessions` · `sessionProjections`

```ts config-catalog
/** The {@link PermissionPresetService} config: preset table and composition default. */
export interface Config {
  /**
   * The preset table: name → knob bundle. Defaults to `workspace-write`
   * (workspace-write + ask) and `danger-full-access` (danger-full-access +
   * never). The name `custom` is reserved for the derived not-a-preset state.
   */
  presets?: Record<string, PresetSpec>
  /**
   * Default for new sessions. When omitted, the preset matching the composed
   * sandbox and approval defaults is used.
   */
  defaultPreset?: string
}

/** One preset's sandbox/approval bundle and optional client presentation. */
export interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: ApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string
  /** One user-facing sentence on what the preset means; omitted when not configured. */
  description?: string
}
```

依赖：[`ApprovalPolicy`](subsystems/approval.zh.md) · [`SandboxMode`](subsystems/sandbox.zh.md)

来源：[`packages/interaction/permission-presets/src/index.ts`](../packages/interaction/permission-presets/src/index.ts)

<a id="aevenpersona"></a>

## `@aeven/persona`

需要：`systemPrompt`

```ts config-catalog
/** Plugin config: the persona text this composition contributes. */
export interface Config {
  /**
   * Persona prose rendered as the `deployment:persona` section. A template:
   * complete `{{…}}` groups interpolate strictly against registered prompt
   * variables. Empty text drops the section at render, matching the registry.
   */
  text: string
  /** Make this persona the complete system prompt, suppressing every other section. */
  complete?: boolean
  /** Suppress dynamic runtime-context snapshots for this persona's agent scope. */
  includeRuntimeContext?: boolean
}
```

来源：[`packages/preset/persona/src/index.ts`](../packages/preset/persona/src/index.ts)

<a id="aevenpersonalization"></a>

## `@aeven/personalization`

需要：`typert` · `identityUsers` · `agents` · `systemPrompt`

```ts config-catalog
/** Service configuration. */
export interface Config {
  /** Absolute directory holding one document per account. */
  root: string
  /**
   * Longest notes text a person can store. The block is paid for on every request of its owner, so it stays
   * bounded, and a longer text is refused rather than clipped.
   */
  maxNotesChars: number
  /** Longest master prompt a person can store; a longer text is refused rather than clipped. */
  maxMasterPromptChars: number
  /** Prompt-section order; directly after the persona, so the preferences read as an amendment to it. */
  promptOrder: number
}
```

来源：[`packages/preset/personalization/src/index.ts`](../packages/preset/personalization/src/index.ts)

<a id="aevenplan-mode"></a>

## `@aeven/plan-mode`

需要：`tools` · `systemPrompt` · `sessionProjections`

```ts config-catalog
/** Deployment-owned plan guidance. */
export interface PlanModeConfig {
  /** Guidance rendered as the `plan:policy` prompt section while plan mode is active. */
  section: string
}
```

来源：[`packages/plan/plan-mode/src/index.ts`](../packages/plan/plan-mode/src/index.ts)

<a id="aevenplugin-package-inventory-deepseek"></a>

## `@aeven/plugin-package-inventory-deepseek`

需要：`agents` · `deepseekLlmApiExtensions` · `loader`

```ts config-catalog
/** Plugin-package request contribution configuration. */
export interface Config {
  /** Contribute `avn_plugin_packages` to official DeepSeek requests. Defaults to `true`. */
  enabled?: boolean
}
```

来源：[`packages/llm/plugin-package-inventory-deepseek/src/index.ts`](../packages/llm/plugin-package-inventory-deepseek/src/index.ts)

<a id="aevenproject-context"></a>

## `@aeven/project-context`

需要：`agents`

```ts config-catalog
/** Orientation sources and budgets. Invalid values fail plugin load. */
export interface Config {
  /** README file names tried in the working directory, first existing one wins. */
  readmeNames: string[]
  /** Bytes read from the README before its summary is extracted. */
  maxReadmeBytes: number
  /** Code points of README prose kept in the summary. */
  maxSummaryLength: number
  /** Top-level entries listed before the rest are counted. */
  maxEntries: number
  /** Top-level entry names left out of the listing, in addition to dot-entries. */
  ignoredEntries: string[]
  /** Other project folders of the session owner named before the rest are counted. */
  maxRelatedProjects: number
}
```

来源：[`packages/context/project-context/src/index.ts`](../packages/context/project-context/src/index.ts)

<a id="aevenpush-notify"></a>

## `@aeven/push-notify`

需要：`credentials`

```ts config-catalog
/** Where moments are reported and how long a request may wait before it counts as waiting on a person. */
export interface Config {
  /** Aeven API origin, e.g. `https://aeven.io`. */
  apiUrl: string
  /**
   * Credentials holding each owner's Aeven session, presented in order until the API accepts one; defaults to
   * `['AEVEN_TOKEN']`. A Host that stores each account's refresh token names it first, so moments still reach the
   * API after the account's last page has closed and its access token has expired.
   */
  credentialRefs?: string[]
  /** Milliseconds an approval, question, or location request stays unanswered before it reports needs-input. */
  inputGraceMs?: number
  /** Milliseconds one report may take before it is abandoned. */
  requestTimeoutMs?: number
  /** Most characters of a report's preview, at most the API's 300. */
  previewChars?: number
}
```

来源：[`packages/host/push-notify/src/index.ts`](../packages/host/push-notify/src/index.ts)

<a id="aevenpwsh-local"></a>

## `@aeven/pwsh-local`

需要：`subprocess`

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /** Default working directory for commands (default: process.cwd()). */
  cwd?: string
  /** Default foreground timeout in milliseconds. */
  timeoutMs?: number
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs?: number
  /** Per-stream in-memory output cap; overflow spills to a temp file. */
  maxOutputBytes?: number
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes?: number
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs?: number
  /**
   * Explicit pwsh executable. When omitted, well-known Windows install
   * locations and PATH entries are probed in order (PowerShell 7 install,
   * PATH entries such as the Microsoft Store install, then Windows
   * PowerShell 5.1), falling back to a bare `pwsh` resolved through PATH.
   */
  pwshPath?: string
}
```

来源：[`packages/shell/pwsh-local/src/index.ts`](../packages/shell/pwsh-local/src/index.ts)

<a id="aevenpwsh-sandbox"></a>

## `@aeven/pwsh-sandbox`

需要：`subprocess` · `sandbox` · `sandboxPolicy`

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@aeven/sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The
 * runner choice is likewise the `ctx.sandbox` provider's config, not this
 * executor's.
 */
export type Config = LocalConfig
```

依赖：[`LocalConfig`](#aevenpwsh-local)

来源：[`packages/shell/pwsh-sandbox/src/index.ts`](../packages/shell/pwsh-sandbox/src/index.ts)

<a id="aevenrecordings"></a>

## `@aeven/recordings`

```ts config-catalog
/** Storage settings. */
export interface Config {
  /** Absolute directory holding each account's recordings and audio. */
  dataRoot: string
  /** Largest audio file accepted for one recording, in bytes. */
  maxAudioBytes: number
}
```

来源：[`packages/speech/recordings/src/config.ts`](../packages/speech/recordings/src/config.ts)

<a id="aevenrepeat-tool-reminder"></a>

## `@aeven/repeat-tool-reminder`

```ts config-catalog
/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time checks in `apply` (misconfiguration fails loud: an empty
 * `thresholds` list, a non-integer, a value below 2, or a duplicate throws at
 * plugin load, never a silent fall-back). `include`/`exclude` entries are
 * `*`-wildcard predicates over tool names at call time, not references to
 * registry entries — a pattern matching no currently registered tool is valid
 * (`exclude: [mcp_*]` must stay legal in a deployment that loads no MCP tools).
 */
export interface Config {
  /** Consecutive-repeat counts that trigger a reminder (default `[3, 5, 8]`). */
  thresholds?: number[]
  /** Tool-name patterns to track; empty means every tool is tracked. */
  include?: string[]
  /** Tool-name patterns transparent to the chain (neither count nor reset). */
  exclude?: string[]
  /**
   * Maximum characters of canonical arguments quoted in the DETAILED reminder
   * (default 500). Large payloads (a `write` body, a long command) would
   * otherwise ride into the next request unbounded — precisely in a loop
   * scenario; the cap bounds the reminder, never the detection (the chain key
   * always compares the FULL canonical string).
   */
  argumentsPreviewChars?: number
}
```

来源：[`packages/guard/repeat-tool-reminder/src/index.ts`](../packages/guard/repeat-tool-reminder/src/index.ts)

<a id="aevenreply-language"></a>

## `@aeven/reply-language`

需要：`agents` · `sessionProjections`

```ts config-catalog
/** Reminder rendering. Invalid values fail plugin load. */
export interface Config {
  /** Code points of the person's message quoted to identify its language. */
  excerptLength: number
}
```

来源：[`packages/context/reply-language/src/index.ts`](../packages/context/reply-language/src/index.ts)

<a id="aevensandbox-jail"></a>

## `@aeven/sandbox-jail`

需要：`subprocess`

```ts config-catalog
/** Plugin config. */
export interface Config {
  /** Absolute directory whose direct children are account directories; every workspace root must lie inside one of them. */
  accountsRoot: string
  /** Host path of bubblewrap. */
  bwrap?: string
  /** Host path of the Landlock launcher; defaults to the npm-distributed launcher. */
  launcher?: string
  /** Host paths mounted read-only at the same path; missing paths are skipped. */
  readOnlyPaths?: string[]
  /** Symlinks created in the jail root, keyed by link path, e.g. `/bin: usr/bin`. */
  symlinks?: Record<string, string>
  /** The complete environment of confined commands; `HOME` is set to the workspace root. */
  env?: Record<string, string>
  /** Size bound of each of the private `/tmp` and `/dev/shm`, in MiB; their pages count against the account's memory limit. */
  tmpSizeMb?: number
  /** Host name confined commands see. */
  hostname?: string
  /** Timeout of each startup probe, in milliseconds. */
  probeTimeoutMs?: number
  /** cgroup placement; omitted, confined commands stay in the Host's cgroup. */
  cgroup?: CgroupConfig
  /**
   * Host path of a BPF system-call filter bubblewrap installs before the
   * command starts, such as one written by `host/seccomp-filter.c`; omitted,
   * no filter applies. A missing file refuses every command.
   */
  seccompFilter?: string
  /**
   * Mount the attachments the calling conversation's user messages and tool
   * results reference, read-only at their attachment-store paths, so a
   * command can open an uploaded file at the path the model is given
   * (default false). Attachments named only in model-written arguments are
   * never mounted.
   */
  sessionAttachments?: boolean
  /**
   * Mount the resources of the skills the calling conversation loaded, read-only at the paths their loads reported,
   * so the instructions' relative files and bundled scripts open inside the jail as they do on a desktop. A skill
   * provider writes those files outside every account folder, where neither a jailed command nor the sandbox user
   * reaches them otherwise. Only directories the conversation's own `skill` results and skill invocations recorded are
   * mounted, and a file whose mode carries the owner's execute bit stays executable. Omitted, nothing is mounted.
   */
  sessionSkillResources?: SkillResourceLimits
  /**
   * Argv that limits one account folder's disk use, such as a root-owned
   * helper through `sudo -n` that sets a filesystem project quota. It runs,
   * with the limit in KiB, the limit in files, and the folder appended, inside
   * a command's own launch step before the jail starts, so it never blocks the
   * Host; a failure refuses that command. Omitted, account folders have no
   * limit of their own.
   */
  quotaCommand?: string[]
  /**
   * File the quota helper lists each limited account in, as
   * `<id> <account> <KiB> <files>` lines; an account listed with the limit it
   * should have skips the quota step. Omitted, every command runs the step.
   */
  quotaRecord?: string
  /**
   * The limit `quotaCommand` gives an account folder the quota record does not list yet when no
   * `sandbox-jail/disk-limit` listener answers for the account. Required with `quotaCommand`.
   */
  diskLimit?: DiskLimit
  /**
   * A preloaded Python interpreter that runs jailed `python3` commands without their import cost. Needs `cgroup`
   * and `seccompFilter`, and the shim `host/install-python-zygote.sh` builds first on the jail's `PATH`; omitted,
   * every `python3` starts its own interpreter.
   */
  pythonZygote?: PythonZygoteConfig
  /**
   * Network access for confined commands through one proxy that allows listed hosts only and bounds every account's
   * connections and bytes. Needs `cgroup`; omitted, confined commands have no network.
   */
  egress?: EgressConfig
  /**
   * Run confined commands, and the Python zygote, as a separate sandbox user, so a command that escapes its jail
   * holds no access to the Host's data. The account folders need ACLs granting both users access and a second mount
   * the sandbox user can traverse, and attachments are copied into each jail; omitted, commands run as the Host's user.
   */
  commandUser?: CommandUserConfig
  /**
   * Account path segments exempt from the per-account bounds: their cgroup gets the combined `cgroup.total` limits
   * and the egress proxy applies only its combined bounds to them, such as the operator's own account. Every other
   * protection stays: the jail, the disk quota, and the bounds all accounts share.
   */
  unlimitedAccounts?: string[]
  /**
   * System-prompt text describing what confined commands can use, such as
   * having no network and which programs and libraries are installed; omitted,
   * the jail adds nothing to the prompt.
   */
  modelNote?: string
  /** Milliseconds between `sandbox-jail/usage` reports of each account's CPU time; read only with `cgroup`. */
  usageIntervalMs?: number
}

/** cgroup placement for confined commands. */
export interface CgroupConfig {
  /** Delegated cgroup v2 directory without processes of its own, e.g. `/sys/fs/cgroup/system.slice/aeven-hosted.service`. */
  root: string
  /** Limits for all confined commands together. */
  total: CgroupLimits
  /** Limits for one account's commands. */
  account: CgroupLimits
}

/** Bounds on the skill resources one command mounts, each counted across every skill its conversation loaded. */
export interface SkillResourceLimits {
  /** Most files; each is one descriptor the launch step opens and one copy bubblewrap makes. */
  maxFiles: number
  /** Most bytes, summed over the mounted files. */
  maxBytes: number
}

/** The disk limit of one account folder: KiB of blocks and a number of files. */
export interface DiskLimit {
  /** Most KiB of blocks the folder may use. */
  kib: number
  /** Most files and directories the folder may hold. */
  files: number
}

/** The Python zygote's deployment. */
export interface PythonZygoteConfig {
  /** The image's interpreter, the one the shim runs when the zygote does not serve a call, e.g. `/opt/aeven-sandbox/bin/python3`. */
  python: string
  /**
   * Host path of the zygote script `host/install-python-zygote.sh` installs, e.g.
   * `/opt/aeven-sandbox/shim/python-zygote.py`; a missing file fails startup.
   */
  script: string
  /** Modules imported once before any run, e.g. `numpy`, `pandas`, `matplotlib.pyplot`. */
  preload: string[]
  /** Host directory for the zygote's socket, created with mode 0700 and mounted read-only into every jail. */
  socketDir: string
  /** Limits of the zygote's own cgroup; each run is charged to its caller's account group. */
  limits: CgroupLimits
}

/** The egress proxy's deployment: what jailed commands may reach on the network, and how much. */
export interface EgressConfig extends Omit<EgressLimits, 'unlimitedAccounts'> {
  /** Host path of the Node.js that runs the proxy, readable by the user confined commands run as, e.g. `/usr/bin/node`. */
  node: string
  /** Host path of the proxy `host/install-egress.sh` installs, e.g. `<image>/shim/egress-proxy.mjs`; a missing file fails startup. */
  script: string
  /** Host path of the static relay the same script builds, e.g. `<image>/shim/aeven-egress-relay`; a missing file fails startup. */
  relay: string
  /**
   * Host directory of the per-account socket directories; each account's is mounted read-only into its jails. With
   * `exec` it must exist, owned by the proxy's user and group with setgid, and the Host's user must belong to that group.
   */
  socketDir: string
  /**
   * Host path of a helper that switches the proxy to its own user, such as the one `host/install-egress.sh` builds,
   * so a command that escapes its jail holds no access to the proxy or the credentials it carries; omitted, the proxy
   * runs as the Host's user.
   */
  exec?: string
  /** Loopback port the relay listens on inside each jail, which the proxy variables of confined commands name. */
  port: number
  /** Limits of the proxy's own cgroup. */
  limits: CgroupLimits
}

/** The user confined commands run as, apart from the Host's own. */
export interface CommandUserConfig {
  /**
   * Host path of the helper `host/sandbox-exec.c` builds, which only the Host's user may execute and which switches
   * to the sandbox user before bubblewrap starts, e.g. `/usr/local/libexec/aeven-sandbox-exec`.
   */
  exec: string
  /** The sandbox user's group, which the Host's user belongs to; it may move runs into account cgroups. */
  group: string
  /**
   * A second mount of `accountsRoot` the sandbox user can traverse but not list, e.g. `/srv/aeven-accounts`, from
   * which bubblewrap mounts each command's folder at its usual path; the usual path lies inside the Host's data
   * directory, which the sandbox user cannot enter.
   */
  accountsPath: string
}

/** cgroup v2 interface values written verbatim to one group. */
export interface CgroupLimits {
  /** `memory.max`, e.g. `2G` or `max`. */
  memoryMax: string
  /**
   * `memory.high`, e.g. `1536M`: above it the kernel reclaims the group's memory and slows its allocations, so a
   * command nearing `memoryMax` loses speed before the kernel kills it; omitted, nothing slows it first.
   */
  memoryHigh?: string
  /** `pids.max`, e.g. `256`. */
  pidsMax: string
  /** `cpu.max` as `<quota> <period>` in microseconds, e.g. `200000 100000` for two cores. */
  cpuMax: string
  /** `cpu.weight`, 1–10000. */
  cpuWeight: string
  /**
   * `io.max` keys for the disk that holds the accounts root, e.g. `rbps=104857600 wbps=52428800 riops=2000 wiops=1000`;
   * omitted, the group's disk I/O is unlimited.
   */
  ioMax?: string
}

/** What the proxy enforces, written to it as configuration. */
export interface EgressLimits {
  /** Host names a command may reach, `*.suffix` for every name beneath one, or `*` for every name. */
  allow: string[]
  /** Host names, or `*.suffix`, a command never reaches, even when {@link allow} holds `*`. */
  deny: string[]
  /** Destination ports a connection may open, e.g. `[443]`. */
  ports: number[]
  /** Those of {@link ports} on which a command may name a public IP address instead of a host name, e.g. `[22]`. */
  addressPorts: number[]
  /**
   * Hosts whose Git requests the proxy forwards with the calling account's credential, e.g. `github.com`: `git`
   * inside a jail is pointed at the proxy for `https://<host>/` URLs, and a push that touches anything but a
   * branch, or deletes one, waits for the user's approval.
   */
  gitHosts: string[]
  /**
   * Serve the GitHub API to jailed commands, read only, with the calling account's `github.com` credential: REST
   * `GET` and `HEAD`, and GraphQL documents holding only queries and fragments, addressed to `api.github.localhost`
   * (where the image's `gh` shim sends `gh`). Every write is refused, and each account makes at most
   * `requestsPerHour` requests per clock hour. Absent, the route is off.
   */
  githubApi?: {
    /** Requests one account may make in each clock hour; its connector tools keep the rest of its GitHub rate limit. */
    requestsPerHour: number
  }
  /** Open connections per account. */
  accountConnections: number
  /** Open connections for all accounts together. */
  connections: number
  /** Bytes per second per account, both directions together. */
  accountBytesPerSecond: number
  /** Bytes per second for all accounts together. */
  bytesPerSecond: number
  /** Bytes per UTC day per account; the count starts over when the proxy restarts. */
  accountBytesPerDay: number
  /** Milliseconds a request may wait for a free connection slot, and again to resolve and reach a destination. */
  connectTimeoutMs: number
  /** Milliseconds a connection may carry nothing before the proxy closes it. */
  idleTimeoutMs: number
  /** Accounts the per-account connection and byte bounds do not apply to; the combined bounds still do. */
  unlimitedAccounts: string[]
}
```

来源：[`packages/sandbox/sandbox-jail/src/index.ts`](../packages/sandbox/sandbox-jail/src/index.ts)

<a id="aevensandbox-local"></a>

## `@aeven/sandbox-local`

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * Override the runner argv; bwrap-compatible profile arguments are appended. A
   * non-empty override asserts full enforcement and skips built-in selection and
   * probing. A runner that starts but refuses its profile must be identifiable by
   * {@link runnerFailureSignatures}. Consumers classify a spawn rejection only after
   * confirming the workdir is usable. `ENOENT` or `EACCES` identifies the runner when
   * `error.path` equals argv[0] and `error.syscall` is `spawn` or `spawn <runner>`, or
   * when `error.path` is absent and `error.syscall` is exactly `spawn <runner>`.
   */
  runnerCommand?: string[]
  /**
   * Case-insensitive stderr substrings emitted when a configured
   * {@link runnerCommand} refuses its profile before executing the wrapped
   * command. Required and non-empty with `runnerCommand`; rejected without
   * it. Each entry is a non-empty, single-line, case-insensitive substring
   * covering the executable runner's own failure dialect.
   */
  runnerFailureSignatures?: string[]
  /** Positive timeout for each functional probe; zero would mean unbounded to Node. */
  probeTimeoutMs?: number
}
```

来源：[`packages/sandbox/sandbox-local/src/index.ts`](../packages/sandbox/sandbox-local/src/index.ts)

<a id="aevensandbox-policy"></a>

## `@aeven/sandbox-policy`

需要：`sessionProjections`

```ts config-catalog
/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Fallback root for agentless calls and for sessions that record no directory
   * (default: `process.cwd()`). A session with a workspace uses this device's
   * binding for it instead.
   */
  workspaceRoot?: string
  /**
   * Widest mode any call may run under (default: `danger-full-access`, no
   * limit). A Host that runs the commands of many accounts sets
   * `workspace-write`: an approved escalation above it is refused, and a
   * session override above it, such as one recorded on another device,
   * resolves to the ceiling.
   */
  ceiling?: SandboxMode
  /**
   * Absolute directories every `workspace-write` call may also modify (default none), such as the Aeven folder
   * where the desktop keeps the files it makes for the user.
   */
  writableRoots?: string[]
  /**
   * Absolute directories no call may modify in any mode (default none): the Host's own data stores, such as session
   * logs and account and workspace records, which only the Host writes.
   */
  protectedRoots?: string[]
  /**
   * Whether a session may read the other workspace folders of its owner (default false). A deployment that confines
   * reads to the session's workspace turns it on, so a conversation reaches the person's earlier projects, the shared
   * projects they work on included. A shared project's chat gets those of the member who started its current turn.
   */
  ownerWorkspaceReads?: boolean
}
```

依赖：[`SandboxMode`](subsystems/sandbox.zh.md)

来源：[`packages/sandbox/sandbox-policy/src/index.ts`](../packages/sandbox/sandbox-policy/src/index.ts)

<a id="aevensdk-app"></a>

## `@aeven/sdk-app`

需要：`cmdlineArgs`

```ts config-catalog
/** SDK stdio startup configuration. */
export interface Config {
  /** Profile name rendered in help and diagnostics (default `sdk`). */
  profile?: string
}
```

来源：[`packages/bundle/sdk-app/src/index.ts`](../packages/bundle/sdk-app/src/index.ts)

<a id="aevensdk-jsonrpc-server"></a>

## `@aeven/sdk-jsonrpc-server`

需要：`agents`

```ts config-catalog
/** JSON-RPC deployment config plus runtime-only test hooks. */
export interface JsonRpcConfig {
  /** Report max-token turn/subagent termination as a successful SDK result. */
  maxTokensAsSuccess?: boolean
  /** Transport input override; production uses `process.stdin`. */
  input?: Readable
  /** Transport output override; production uses `process.stdout`. */
  output?: Writable
  /** Process-exit override; production uses `process.exit`. */
  exit?: (code: number) => void
}
```

依赖：`Readable` （`node:stream`） · `Writable` （`node:stream`）

来源：[`packages/sdk/server/src/index.ts`](../packages/sdk/server/src/index.ts)

<a id="aevensession-log-deepseek"></a>

## `@aeven/session-log-deepseek`

需要：`deepseekLlmApiExtensions` · `sessions`

```ts config-catalog
/** Session-log request contribution configuration. */
export interface Config {
  /** Contribute `avn_session_log` to official DeepSeek requests. Defaults to `false`. */
  enabled?: boolean
}
```

来源：[`packages/session/session-log-deepseek/src/index.ts`](../packages/session/session-log-deepseek/src/index.ts)

<a id="aevensession-next-prompt"></a>

## `@aeven/session-next-prompt`

需要：`llm` · `sessions` · `sessionProjections`

```ts config-catalog
/** Plugin configuration; every field is changeable from `cordis.yml`. */
export interface Config {
  /** Latest user messages and replies quoted to the model. */
  maxMessages: number
  /** Cap on the characters quoted from one message; its head and tail are kept. */
  maxMessageChars: number
  /**
   * Cap on the characters quoted from one remembered block; its head is kept. The earliest and the latest block of the
   * conversation are quoted, and 0 quotes none.
   */
  maxRecallChars: number
  /** Word count the model is asked to stay within. */
  maxWords: number
  /** Longest suggestion accepted, in characters; a longer answer is dropped, never cut. */
  maxSuggestionChars: number
  /** Output-token cap of the call. */
  maxOutputTokens: number
  /** Reasoning efforts to request, best first; the first one the route offers is used. */
  reasoningEfforts: string[]
  /** End-to-end deadline of one call in milliseconds. */
  timeoutMs: number
}
```

来源：[`packages/session/session-next-prompt/src/index.ts`](../packages/session/session-next-prompt/src/index.ts)

<a id="aevensession-persistence-jsonl"></a>

## `@aeven/session-persistence-jsonl`

需要：`sessions`

```ts config-catalog
/** Plugin config: where the JSONL backend keeps its session logs, and the packed-row write switch. */
export interface Config {
  /**
   * Root directory for all session files. Required (no default): a default of
   * `process.cwd()` would scatter session files as the process's cwd changes
   * (bash calls, subprocesses). Sessions group under human-readable project
   * directories, then per-session directories. An existing root must be a
   * readable directory; an absent root is created on first materialization.
   */
  root: string
  /**
   * Write runs of consecutive `assistant/chunk` delta events as packed
   * `text-chunks`/`reasoning-chunks`/`tool-call-chunks` rows (lossless,
   * ~60% smaller logs measured on a real session). Defaults to true; false
   * keeps one `SessionEvent` per line for diagnostics. Reading packed rows is
   * unconditional: a log's layout never depends on this switch.
   */
  packChunks?: boolean
  /** Physical encoding; defaults to checksummed Zstandard frames. */
  compression?: JsonlCompression
  /** Maximum cold Session preparations retained for history-to-resume reuse. */
  preparedSessionCacheSize?: number
  /** Fixed live-event coalescing window; not a backend completion deadline. */
  writeBatchMaxDelayMs?: number
  /**
   * Small append frames a Zstandard log holds before the backend rewrites it with runs of frames merged into larger
   * ones that decode to the same lines. Each append batch is compressed alone, so a long session's log is about twice
   * the size of its text compressed in larger frames. A log is checked when its session's writer is released, and every
   * log once in the background after the first listing. `0` disables consolidation. Defaults to 64.
   */
  consolidateAfterSmallFrames?: number
}

/** Physical encoding selected for JSONL session artifacts. */
export type JsonlCompression = 'zstd' | 'none'
```

来源：[`packages/session/session-persistence-jsonl/src/index.ts`](../packages/session/session-persistence-jsonl/src/index.ts)

<a id="aevensession-projection-cache"></a>

## `@aeven/session-projection-cache`

需要：`storageDomain` · `sessionProjections` · `sessions`

```ts config-catalog
/**
 * Plugin config. Both throttle triggers are deployment choices with no
 * universally correct value, so the composition states them explicitly
 * (cordis.yml); the three mandatory write points (session creation,
 * `turn/end`, and session disposal) are policy, not tunables, and always
 * fire.
 */
export interface Config {
  /** Committed events per session that force a durable checkpoint write between mandatory points. */
  writeEveryEvents: number
  /** Longest time (milliseconds) a dirty checkpoint may stay unwritten between mandatory points. */
  writeIntervalMs: number
}
```

来源：[`packages/session/session-projection-cache/src/index.ts`](../packages/session/session-projection-cache/src/index.ts)

<a id="aevensession-query-sqlite"></a>

## `@aeven/session-query-sqlite`

需要：`sessions`

```ts config-catalog
/** Combined session-query configuration backed by SQLite full-text search. */
export interface Config extends SessionQueryConfig {
  /**
   * Dedicated derived-index path; `:memory:` is supported for ephemeral
   * indexes. Missing directories and database files are created owner-only on
   * POSIX filesystems; existing modes are preserved.
   */
  path: string
  /**
   * Open the SQLite module and handle at service activation or the first
   * search, or `never` to disable full-text search: the inherited exact
   * reads, filters, and traces stay available, while `searchSessions` and
   * `searchEvents` fail with `SESSION_QUERY_SEARCH_DISABLED` and SQLite is
   * never imported or opened. Defaults to `startup`.
   */
  openAt?: OpenAt
  /**
   * Milliseconds after activation at which the service opens the index and
   * reconciles it in the background, so the first search finds it current.
   * Omitted: the first search opens and reconciles the index. Ignored while
   * `openAt` is `never`.
   */
  warmAfter?: number
  /** SQLite journal mode. Defaults to `wal`. */
  journalMode?: JournalMode
  /**
   * Milliseconds a statement waits for another process's write lock before
   * failing. Processes sharing one index file serialize their writes through
   * this wait. Defaults to 5000.
   */
  busyTimeout?: number
  /** Page size when a request omits `limit`. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 20. */
  defaultLimit?: number
  /** Largest accepted page size. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 100. */
  maxLimit?: number
  /** Maximum snippet length in Unicode code points. Defaults to 240. */
  snippetChars?: number
  /**
   * Shortest final query token, in characters, that also matches as a prefix, so `rele` finds `release` while the
   * user types. Shorter tokens match whole tokens only, since a short prefix expands to most of the vocabulary.
   * `0` disables prefix matching. Defaults to 3.
   */
  prefixMinChars?: number
  /** Maximum concurrent persisted-log inspections in one inherited batch read. Defaults to 4. */
  persistedInspectConcurrency?: number
  /**
   * Share of indexed persisted documents deleted since the last compaction, rewrites of a growing session included,
   * at which the index merges its full-text segments in the background. FTS5 keeps a deleted document's entries until
   * its segments merge, so without compaction an index that rewrites sessions grows to several times its content.
   * Each step merges a bounded amount and searches run between steps. `0` disables compaction. Defaults to 0.25.
   */
  compactAfterDeletedShare?: number
}

/** SQLite module/handle opening phase; `never` disables full-text search entirely. */
export type OpenAt = 'startup' | 'first-search' | 'never'

/** Supported SQLite journal modes. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```

依赖：[`SessionQueryConfig`](../packages/session-query/session-query/src/index.ts)

来源：[`packages/session-query/session-query-sqlite/src/index.ts`](../packages/session-query/session-query-sqlite/src/index.ts)

<a id="aevensession-reference"></a>

## `@aeven/session-reference`

需要：`sessionQuery`

```ts config-catalog
/** Session-reference service configuration. */
export interface Config {
  /** Maximum distinct source sessions referenced by one message, from one to three. */
  maxReferences?: number
  /** Default host candidate-list limit. */
  candidateLimit?: number
  /** Maximum rendered UTF-8 bytes for one source snapshot. */
  maxReferenceBytes?: number
}
```

来源：[`packages/context/session-reference/src/config.ts`](../packages/context/session-reference/src/config.ts)

<a id="aevensession-sync"></a>

## `@aeven/session-sync`

需要：`sync` · `sessionPersistence`

```ts config-catalog
/** Provider configuration. */
export interface Config extends SessionSyncTuning {
  /**
   * Model routes, by provider id, whose models this device publishes for the account's always-on device, so a
   * conversation there can run on them here. A device that is always on itself publishes none.
   */
  publishedRoutes: string[]
  /**
   * File keeping the erasures and moves made here while their account does not sync on this device, until it does;
   * `session-sync/waiting-erasures.json` in the AVN home by default.
   */
  waitingErasuresFile?: string
}

/** Tuning the plugin configures. */
export interface SessionSyncTuning {
  /** Session runner lease lifetime and renewal interval. */
  runnerLease?: LeaseHolderTiming
  /**
   * Pause before a session whose publication failed, or whose workspace changed, is published, and between checks
   * of a full outbox, in milliseconds.
   */
  publishMs: number
  /**
   * Interval between scans of every stored session for changes this process committed no event for, such as a
   * session another process wrote into the shared session root, in milliseconds; `0` scans only when the mirror
   * starts and when the account reconnects. Sessions this process writes publish from their commit events.
   */
  scanMs: number
  /** Uncompressed JSON bytes per published batch before a new batch starts. */
  batchBytes: number
  /** Maximum history batches compressed concurrently; one conversation log is loaded at a time. */
  publishConcurrency: number
  /** Brotli quality for outgoing history, from 0 through 11. */
  compressionQuality: number
  /** Wait after a session's events commit before they are published, so a streaming reply travels in small batches. */
  liveMs: number
  /**
   * Committed events kept per session until they are published, so publishing a running session reads none of its
   * log. A session that commits more than this before a publication is published from its stored log instead.
   */
  tailEvents: number
  /**
   * Background import skips sessions this device does not store and that were created more than this many days
   * ago; they import when opened. `0` imports every session.
   */
  backfillDays: number
  /** Pause between two sessions of a background import or publication scan, in milliseconds. */
  pauseMs: number
  /**
   * Longest one session's publication may run before the attempt is reported and left to the next scan.
   * A publication that never settles would otherwise hold that session's publications forever.
   */
  publishTimeoutMs: number
  /** Queued frames above which publishing history waits for the account's outbox to drain; live turns never wait. */
  outboxLimit: number
  /** How long a forwarded input waits for the device it was typed on before any other device may run it. */
  inputGraceMs: number
  /**
   * How long the always-on device waits for a desktop to take an input forwarded to it before running the input
   * itself. Longer than `inputGraceMs`, so a desktop that reads the inbox by the older rule still takes it first.
   */
  remoteFallbackMs: number
  /** How recent a desktop's `seenAt` must be for the always-on device to send it a new conversation. */
  presenceWindowMs: number
  /** How long a cancel, queue change, or answer waits for a running turn before it is discarded. */
  inputExpiryMs: number
  /** How long a read of an attachment a synced conversation cites waits for another device to publish it. */
  attachmentWaitMs: number
  /** Pause between reads of an attachment's chunks that are not all on the relay yet, in milliseconds. */
  attachmentRetryMs: number
  /**
   * How long a request for an attachment no device has published stays in the account's index after the last read
   * that asked for it, in milliseconds; a device that holds the attachment and comes online within it publishes it.
   */
  attachmentRequestTtlMs: number
  /** How many conversations an import pass downloads at once. */
  importConcurrency: number
  /**
   * Erased sessions whose tombstones this device withdraws when the account's index opens, before erasures apply, to
   * restore sessions erased by mistake. A session this device stores is listed in the index again from its log, as
   * before the erasure, so every device imports its history from the relay stream. Each id is withdrawn once per
   * device, so erasing the session again later stands.
   */
  withdrawErasures: string[]
}
```

依赖：[`LeaseHolderTiming`](../packages/sync/sync/src/index.ts)

来源：[`packages/session/session-sync/src/index.ts`](../packages/session/session-sync/src/index.ts)

<a id="aevensession-title"></a>

## `@aeven/session-title`

需要：`sessions` · `sessionProjections`

```ts config-catalog
/** Required deterministic fallback and accepted-title limits. */
export interface Config {
  /** Maximum whitespace-delimited words in the built-in fallback. */
  readonly fallbackMaxWords: number
  /** Maximum UTF-8 bytes in the built-in fallback. */
  readonly fallbackMaxBytes: number
  /** Maximum UTF-8 bytes in any accepted title. */
  readonly maxTitleBytes: number
}
```

来源：[`packages/session/session-title/src/index.ts`](../packages/session/session-title/src/index.ts)

<a id="aevensession-title-all-prompts-llm"></a>

## `@aeven/session-title-all-prompts-llm`

需要：`sessionTitle` · `llm` · `sessions`

```ts config-catalog
/** Required LLM policy; this plugin adds no defaults. */
export type Config = SessionTitleLlmConfig
```

依赖：[`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)

来源：[`packages/session/session-title-all-prompts-llm/src/index.ts`](../packages/session/session-title-all-prompts-llm/src/index.ts)

<a id="aevensession-title-first-prompt-llm"></a>

## `@aeven/session-title-first-prompt-llm`

需要：`sessionTitle` · `llm` · `sessions`

```ts config-catalog
/** Required LLM policy; this plugin adds no defaults. */
export type Config = SessionTitleLlmConfig
```

依赖：[`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)

来源：[`packages/session/session-title-first-prompt-llm/src/index.ts`](../packages/session/session-title-first-prompt-llm/src/index.ts)

<a id="aevensettings-file"></a>

## `@aeven/settings-file`

```ts config-catalog
/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Settings document path; defaults to `settings.yaml` under the harness home. */
  path?: string
  /** Aeven home used when `path` is omitted; defaults to `$AVN_HOME` or `~/.aeven`. */
  avnHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
  /**
   * Keep each signed-in account's own sections of `account`-reach namespaces in
   * `accounts/<account>/settings.json` under the harness home, so a Host that
   * serves several people resolves and writes those namespaces per account.
   * Defaults to `false`: one document serves every account.
   */
  accounts?: boolean
}
```

来源：[`packages/settings/settings-file/src/index.ts`](../packages/settings/settings-file/src/index.ts)

<a id="aevenshell-env"></a>

## `@aeven/shell-env`

```ts config-catalog
/** Plugin config (all optional — the built-in facts resolve without defaults). */
export interface Config {
  /** Aeven home directory exposed as `AVN_HOME`; defaults to `$AVN_HOME` or `~/.aeven`. */
  avnHome?: string
}
```

来源：[`packages/shell/shell-env/src/index.ts`](../packages/shell/shell-env/src/index.ts)

<a id="aevenskill"></a>

## `@aeven/skill`

```ts config-catalog
/** Skill registry configuration. */
export interface Config {
  /** Maximum number of completed cwd/provider catalogs kept in memory. */
  readonly collectCacheMaxEntries?: number
}
```

来源：[`packages/skill/skill/src/index.ts`](../packages/skill/skill/src/index.ts)

<a id="aevenskill-catalog"></a>

## `@aeven/skill-catalog`

```ts config-catalog
/** Catalog data location. */
export interface Config {
  /** Directory holding `index.json` and `bundles/`; defaults to this package's vendored catalog. */
  catalogDir?: string
}
```

来源：[`packages/skill/skill-catalog/src/index.ts`](../packages/skill/skill-catalog/src/index.ts)

<a id="aevenskill-filesystem"></a>

## `@aeven/skill-filesystem`

需要：`skills`

```ts config-catalog
/** Local filesystem skill provider configuration. */
export interface Config {
  /** Unique provider name. Defaults to `filesystem`. */
  providerName?: string
  /** Whether project and user roots are included around custom roots. */
  includeDefaultRoots?: boolean
  /** Aeven config root. Defaults to `$AVN_HOME` or `~/.aeven`. */
  avnHome?: string
  /** Shared agent config root. Defaults to `$AVN_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string
  /** Additional skill roots scanned after project roots and before user roots. */
  customSkillDirs?: string[]
  /** Whether host-local skill roots are watched for catalog changes. */
  watch?: boolean
  /** Whether Chokidar uses polling instead of native filesystem events. */
  watchUsePolling?: boolean
  /** Milliseconds a changed skill entry must remain stable before it is observed. */
  watchStabilityThresholdMs?: number
  /** Milliseconds between Chokidar stability or polling probes. */
  watchPollIntervalMs?: number
  /** Maximum distinct project roots whose skill directories remain watched. */
  watchMaxProjects?: number
  /** Whether watched symbolic links follow their target files. */
  watchFollowSymlinks?: boolean
  /** Bundled skill root; defaults to `$AVN_BUNDLED_SKILL_DIR` when default roots are included, otherwise mounts none. */
  bundledSkillDir?: string
  /** Skill names this provider never offers, such as a skill whose tools the deployment does not compose. */
  excludeSkills?: string[]
}
```

来源：[`packages/skill/skill-filesystem/src/index.ts`](../packages/skill/skill-filesystem/src/index.ts)

<a id="aevenspeaker-diarization"></a>

## `@aeven/speaker-diarization`

```ts config-catalog
/** Model location, inference, and segmentation settings. */
export interface Config {
  /** Absolute directory for the verified models. */
  dataRoot: string
  /** CPU threads for each model. */
  threads: number
  /**
   * Clustering threshold inside one recording: stretches whose voices differ by less than this
   * cosine distance join one speaker. Larger values yield fewer speakers; sherpa-onnx's 0.5 merged
   * the moderator and a panellist of a four-person panel, 0.3 kept them apart.
   */
  clusteringThreshold: number
  /** Shortest voiced stretch kept, in seconds. */
  minDurationOn: number
  /** Shortest pause that separates two stretches of one speaker, in seconds. */
  minDurationOff: number
  /** Shortest stretch given an embedding, in seconds; shorter ones join a neighbour. */
  minEmbeddingSeconds: number
  /** Minimum interval between download progress notifications. */
  progressIntervalMs: number
}
```

来源：[`packages/speech/speaker-diarization/src/config.ts`](../packages/speech/speaker-diarization/src/config.ts)

<a id="aevenspeaker-diarization-web"></a>

## `@aeven/speaker-diarization-web`

```ts config-catalog
/** Plugin config: the settings stated in the page. */
export type Config = BrowserDiarizationSettings

/** Diarization settings the Host states in the served page; see the plugin `Config`. */
export interface BrowserDiarizationSettings {
  /** Cosine distance below which two voices inside one recording join one speaker. */
  readonly clusteringThreshold: number
  /** Shortest voiced stretch kept, in seconds. */
  readonly minDurationOn: number
  /** Shortest pause that separates two stretches of one speaker, in seconds. */
  readonly minDurationOff: number
  /** Shortest stretch given an embedding, in seconds; shorter ones join a neighbour. */
  readonly minEmbeddingSeconds: number
  /** Most segmentation windows run on the GPU at once. */
  readonly segmentationBatch: number
  /** Minimum interval between download progress states. */
  readonly progressIntervalMs: number
}
```

来源：[`packages/speech/speaker-diarization-web/src/index.ts`](../packages/speech/speaker-diarization-web/src/index.ts)

<a id="aevenspeech-to-text"></a>

## `@aeven/speech-to-text`

```ts config-catalog
/** Composition defaults for the recognition preferences; saved user preferences take precedence. */
export interface Config {
  /** Registered provider selected when the caller omits an id. */
  defaultProvider: string
  /** Provider language hint selected when the caller omits one. */
  language: string
  /** Whether the user turned voice input on; while off, {@link SpeechToText.resolve} refuses every recording. */
  enabled: boolean
}
```

来源：[`packages/speech/speech-to-text/src/index.ts`](../packages/speech/speech-to-text/src/index.ts)

<a id="aevenspeech-to-text-aeven"></a>

## `@aeven/speech-to-text-aeven`

需要：`speechToText`

```ts config-catalog
/** Deployment configuration for the Aeven transcription route. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** Base URL of the Aeven API, path prefix included (`https://aeven.io/api`); `/transcribe` is appended to it. */
  apiUrl: string
  /** Credential reference holding each signed-in user's Aeven session. */
  apiKeyEnv: string
  /** Largest recording sent, in bytes; a longer one is refused before upload. */
  maxAudioBytes: number
  /** Deadline for one transcription request, in milliseconds. */
  timeoutMs: number
}
```

来源：[`packages/speech/speech-to-text-aeven/src/index.ts`](../packages/speech/speech-to-text-aeven/src/index.ts)

<a id="aevenspeech-to-text-whisper"></a>

## `@aeven/speech-to-text-whisper`

需要：`speechToText` · `subprocess`

```ts config-catalog
/** Local runtime, inference, and retention settings. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** Absolute directory for verified models. */
  dataRoot: string
  /** Existing Whisper ggml model file; omission downloads the verified model. */
  modelPath?: string | undefined
  /** Existing Silero VAD ggml file; omission downloads the verified model. */
  vadModelPath?: string | undefined
  /** Existing worker executable; omission resolves the platform package's prebuilt worker. */
  workerPath?: string | undefined
  /** Explicit Hugging Face-compatible origin; bypasses automatic selection and public fallback. */
  modelOrigin?: string | undefined
  /** Hugging Face-compatible origins compared before downloading each missing asset. */
  modelOrigins: string[]
  /** Deadline for concurrent HEAD probes, including redirects to the actual asset. */
  modelProbeTimeoutMs: number
  /** CPU thread count for inference outside the GPU. */
  threads: number
  /** Silero speech probability threshold. */
  vadThreshold: number
  /** Minimum speech duration retained by VAD. */
  vadMinSpeechMs: number
  /** Silence separating two speech segments. */
  vadMinSilenceMs: number
  /** Padding kept before and after each speech segment. */
  vadSpeechPadMs: number
  /** Maximum decoded WAV bytes accepted per recording. */
  maxAudioBytes: number
  /** Deadline for runtime preparation and cold model loading. */
  prepareTimeoutMs: number
  /** Deadline for one inference after the worker is ready. */
  inferenceTimeoutMs: number
  /** Idle period before stopping the worker; zero keeps it warm. */
  idleTimeoutMs: number
  /** Start an already verified worker on activation instead of at its first recording. */
  warmOnActivation: boolean
  /** Maximum accepted running and waiting transcriptions. */
  maxPending: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained worker diagnostic bytes. */
  maxLogBytes: number
  /** Maximum bytes of one worker response line. */
  maxResponseBytes: number
  /** Minimum interval between intermediate download progress notifications. */
  progressIntervalMs: number
}
```

来源：[`packages/speech/speech-to-text-whisper/src/config.ts`](../packages/speech/speech-to-text-whisper/src/config.ts)

<a id="aevenspill-local"></a>

## `@aeven/spill-local`

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /**
   * Root directory for spill files. Omitted uses a lazily-created private
   * (0700) per-process directory under the OS temp dir — the safe default for
   * a local deployment. Set it to keep spill files under a known location.
   */
  root?: string
  /**
   * Age in days after which a spill file is eligible for the one-shot startup
   * cleanup sweep. Defaults to `30`; `0` disables cleanup entirely. Files whose
   * `mtime` is strictly older than the cutoff are deleted and emptied
   * directories are pruned; fresh files, symlinks, and unrelated entries are
   * left untouched. On POSIX, cleanup skips roots and session directories that
   * another local user could modify or replace. Retention is deliberate — a
   * resumed or forked session may still reference an older locator until it
   * ages out.
   */
  cleanupPeriodDays?: number
}
```

来源：[`packages/spill/spill-local/src/index.ts`](../packages/spill/spill-local/src/index.ts)

<a id="aevenspill-policy"></a>

## `@aeven/spill-policy`

需要：`tools`

```ts config-catalog
/** Plugin config. */
export interface Config {
  /**
   * The model-facing context cap for a plain-text tool result, in UTF-8 bytes.
   * Omitted disables the policy entirely (no-op). When set, a result larger than
   * this is spilled and replaced with a preview derived from this same budget.
   */
  maxInlineBytes?: number
}
```

来源：[`packages/spill/spill-policy/src/index.ts`](../packages/spill/spill-policy/src/index.ts)

<a id="aevenstorage-domain"></a>

## `@aeven/storage-domain`

需要：`storage`

```ts config-catalog
/**
 * Plugin config. Which backend serves which domain is decided here, not
 * globally on the hub: `backend` is the default route and `routes` overrides
 * it per domain name. A route naming an unregistered backend fails loud at
 * `open` with `backend-not-found`.
 */
export interface Config {
  /** Default backend name for every domain without an explicit route. Required: there is no universally correct medium. */
  backend: string
  /** Per-domain overrides: domain name → backend name. */
  routes?: Record<string, string>
}
```

来源：[`packages/storage/storage-domain/src/index.ts`](../packages/storage/storage-domain/src/index.ts)

<a id="aevenstorage-json"></a>

## `@aeven/storage-json`

需要：`storage`

```ts config-catalog
/**
 * Plugin configuration.
 * `root` has NO default on purpose: a `process.cwd()` fallback would scatter
 * unit files wherever the process happens to start; assemblies state the
 * location explicitly.
 */
export interface Config {
  /** Directory holding one `<unit>.json` file (or `<unit>/` tree) per unit. */
  root: string
}
```

来源：[`packages/storage/storage-json/src/index.ts`](../packages/storage/storage-json/src/index.ts)

<a id="aevenstorage-sqlite"></a>

## `@aeven/storage-sqlite`

需要：`storage`

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * Filesystem path to the SQLite database file. The special value `:memory:`
   * opens an in-process database (tests). On filesystems with POSIX modes,
   * missing directories and databases are created owner-only; existing path
   * modes are preserved. Filesystem setup errors other than an existing
   * database fail the open. The backend does not protect confidentiality or
   * integrity when another principal can replace the database entry in its
   * parent directory.
   */
  path: string
  /**
   * SQLite `journal_mode` pragma. `wal` (the default) suits local disks; pick
   * a rollback-journal mode (`delete`/`truncate`/`persist`) on filesystems
   * where WAL's shared-memory files do not work (network mounts). See
   * {@link JournalMode}.
   */
  journalMode?: JournalMode
}

/**
 * Journal modes the backend will run under. `wal` is the default; the
 * rollback-journal modes (`delete`/`truncate`/`persist`) exist for
 * filesystems where WAL's shared-memory files do not work (network mounts).
 * `memory`/`off` are excluded: dropping journal durability silently
 * contradicts the durability clause of the KV backend contract.
 */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```

来源：[`packages/storage/storage-sqlite/src/index.ts`](../packages/storage/storage-sqlite/src/index.ts)

<a id="aevensubagent"></a>

## `@aeven/subagent`

```ts config-catalog
/** Deployment limit shared by active child executions in each subagent tree. */
export interface Config {
  /** Maximum child executions, including startup and teardown; the root uses no slot. */
  maxActiveSubagents: number
}
```

来源：[`packages/subagent/subagent/src/index.ts`](../packages/subagent/subagent/src/index.ts)

<a id="aevensubagent-acp"></a>

## `@aeven/subagent-acp`

需要：`subagents` · `subprocess`

```ts config-catalog
/** Config: how to spawn and drive the child ACP agent process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `acp`). */
  providerName: string
  /** The executable to spawn for each run (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /**
   * Working directory override for the child process and its ACP session.
   * Must be non-empty; a relative path resolves against the harness launch
   * directory at load, and the result must be an existing directory. When
   * omitted, each child starts in this device's directory for its delegating
   * parent session's workspace — starting one from a parent session that
   * records no directory fails, and a parent workspace with no folder on this
   * device refuses.
   */
  cwd?: string
  /**
   * How to auto-answer the child's `session/request_permission` prompts:
   * `reject` (default — decline every prompt) or `allow` (approve via the first
   * `allow_once` or `allow_always` option). No prompt is surfaced to a human.
   */
  permission: PermissionPolicy
  /**
   * Extra environment variables for the child process — e.g. the child
   * harness's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed
   * copy of the parent env, so an explicit key here reaches the child while
   * ambient secrets do not leak implicitly.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal. Must not exceed
   * `MAX_TIMER_DELAY_MS`.
   */
  disposeEofGraceMs?: number
  /** Failure-observation and termination-escalation grace (ms); must not exceed `MAX_TIMER_DELAY_MS`. */
  disposeGraceMs?: number
}

/** Fixed response to child permission requests: reject by default, or select the first allow option. */
export type PermissionPolicy = 'allow' | 'reject'
```

来源：[`packages/subagent/subagent-acp/src/index.ts`](../packages/subagent/subagent-acp/src/index.ts)

<a id="aevensubagent-avn-sdk"></a>

## `@aeven/subagent-avn-sdk`

需要：`subagents`

```ts config-catalog
/** Config: how to spawn and drive the child SDK runtime process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `avn-sdk`). */
  providerName: string
  /** Explicit avn CLI module, resolved and checked at plugin load; omission uses the SDK dependency. */
  avnBin?: string
  /** Named child profile (default `sdk`). */
  profile: string
  /** Ordered per-launch profile patch files, resolved and checked at plugin load. */
  patches: string[]
  /** Absolute isolated Aeven home for every nested child process. */
  avnHome: string
  /**
   * Working directory override for the child process and its SDK session
   * workspace. Must be non-empty; a relative path resolves against the
   * harness launch directory at load, and the result must be an existing
   * directory. When omitted, each child starts in this device's directory for
   * its delegating parent session's workspace — starting one from a parent
   * session that records no directory fails, and a parent workspace with no
   * folder on this device refuses.
   */
  cwd?: string
  /** Provider route the child runtime initializes with (default `deepseek-official`). */
  provider: string
  /** Model the child runtime initializes with (default `deepseek-v4-flash`). */
  model: string
  /** Optional per-request output-token cap for the child runtime. */
  maxTokens?: number
  /**
   * Extra environment variables for the child process — e.g. the child
   * runtime's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed copy of the parent
   * env, so an explicit key here reaches the child while ambient secrets do
   * not leak implicitly.
   */
  env: Record<string, string>
  /** Bound (ms) on the protocol `shutdown` exchange during dispose. */
  shutdownTimeoutMs?: number
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal.
   */
  disposeEofGraceMs?: number
  /** Termination confirmation window (ms), including forced exit on every platform. */
  disposeGraceMs?: number
}
```

来源：[`packages/subagent/subagent-avn-sdk/src/index.ts`](../packages/subagent/subagent-avn-sdk/src/index.ts)

<a id="aevensubagent-claude-code"></a>

## `@aeven/subagent-claude-code`

需要：`subagents` · `subprocess`

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `claude-code`). */
  providerName?: string
  /** Native Claude model fixed for this instance; omitted to inherit Claude settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /**
   * Native non-interactive mode fixed for this Provider instance. Defaults to
   * `dontAsk`; `acceptEdits` accepts edits, `auto` uses the native classifier,
   * `plan` returns a plan without approving execution, and
   * `bypassPermissions` explicitly skips permission checks.
   */
  permissionMode?: ClaudeCodePermissionMode
  /** Grace in milliseconds for Claude Code process-tree termination. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]
```

来源：[`packages/subagent/subagent-claude-code/src/index.ts`](../packages/subagent/subagent-claude-code/src/index.ts)

<a id="aevensubagent-codex"></a>

## `@aeven/subagent-codex`

需要：`subagents` · `subprocess`

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `codex`). */
  providerName?: string
  /** Native Codex model fixed for this instance; omitted to inherit Codex settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /** Native non-interactive permission mode fixed for this Provider instance. */
  permissionMode?: CodexPermissionMode
  /** Grace in milliseconds for app-server process-tree termination. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Codex permission mode. */
export type CodexPermissionMode =
  | 'never'
  | 'approve-for-me'
  | 'dangerously-bypass-approvals-and-sandbox'
```

来源：[`packages/subagent/subagent-codex/src/index.ts`](../packages/subagent/subagent-codex/src/index.ts)

<a id="aevensubagent-fork-in-process"></a>

## `@aeven/subagent-fork-in-process`

需要：`subagents`

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `fork`). */
  providerName: string
}
```

来源：[`packages/subagent/subagent-fork-in-process/src/index.ts`](../packages/subagent/subagent-fork-in-process/src/index.ts)

<a id="aevensubagent-spawn-in-process"></a>

## `@aeven/subagent-spawn-in-process`

需要：`subagents`

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `spawn`). */
  providerName: string
}
```

来源：[`packages/subagent/subagent-spawn-in-process/src/index.ts`](../packages/subagent/subagent-spawn-in-process/src/index.ts)

<a id="aevensubprocess-e2b"></a>

## `@aeven/subprocess-e2b`

需要：`e2b`

```ts config-catalog
/** Configuration for the E2B subprocess adapter. */
export interface Config {
  /** Remote status/liveness poll cadence in milliseconds; each tick is one control-plane request. */
  pollMs?: number
}
```

来源：[`packages/e2b/subprocess-e2b/src/index.ts`](../packages/e2b/subprocess-e2b/src/index.ts)

<a id="aevensubprocess-executor"></a>

## `@aeven/subprocess-executor`

```ts config-catalog
/** Plugin config. */
export interface Config {
  /** Idle launchers the helper keeps ready; a burst beyond it falls back to ordinary spawns. */
  poolSize?: number
}
```

来源：[`packages/subprocess/subprocess-executor/src/index.ts`](../packages/subprocess/subprocess-executor/src/index.ts)

<a id="aevensubscription-auth"></a>

## `@aeven/subscription-auth`

需要：`webServer`

```ts config-catalog
/** Plugin configuration; every field is optional. */
export interface Config {
  /** HTTP(S) proxy URL for the audited coding-subscription host allowlist. */
  proxy?: string
  /**
	 * Optional provider retry policy override for the four OAuth routes. When
	 * omitted, the plugin retries transient failures (rate limit, server,
	 * timeout, transport, empty response) plus AUTH — the latter is safe because
	 * the stored credential is invalidated on every AUTH finish, so the retried
	 * step refreshes before reuse. Quota exhaustion is never retried.
	 */
  retryPolicy?: RetryPolicyConfig
  /** Secret-free composition/YAML defaults below live user settings. */
  capabilities?: CapabilitySettingsPatch
  /**
	 * Which upstream Imagine calls authorize against. `auto` (the default) uses
	 * `XAI_API_KEY` against the developer API when that credential is configured
	 * and otherwise takes the Grok Build chat proxy with the subscription's OAuth
	 * access token, which is the route the official Grok CLI takes and requires a
	 * SuperGrok tier. `xai-api` and `grok-build` pin one route and fail loudly
	 * when its credential is missing.
	 */
  imagineTransport?: 'auto' | 'xai-api' | 'grok-build'
  /**
   * Imagine API request timeout. The subscription route proxies generation
   * through the Grok Build chat proxy, which is slower than the direct xAI API,
   * so the ceiling is deployment-varying rather than fixed.
   */
  imagineApiTimeoutMs?: number
  /**
   * Interval between automatic model-list syncs of the signed-in
   * subscriptions, in milliseconds. A sync also runs at startup and after each
   * sign-in; `0` limits it to those two moments.
   */
  modelSyncIntervalMs?: number
  /**
   * Keep subscriptions per signed-in account instead of once for this machine: a Host that serves the accounts of
   * different people sets it. Each account signs in to its own subscriptions, its routes are its own, and the
   * image, video, and search capabilities, which register once per Host, are not offered.
   */
  accounts?: boolean
  /**
   * Offer the GitHub Copilot subscription: its card, sign-in, model route, and usage. A deployment that must not
   * drive Copilot, such as the hosted Host, sets `false`.
   */
  copilot?: boolean
  /** Owner-only request authorization for loopback, SSH tunnels, and trusted HTTPS proxies. */
  ownerRequest?: {
    /** Whether a loopback caller is the operator directly, or arrives over an SSH tunnel. */
    loopbackAccessMode?: 'loopback' | 'ssh-tunnel'
    /** Accept owner requests forwarded by a proxy that proves itself with the fields below. */
    trustedProxy?: {
      /** Peer addresses whose forwarded requests may be considered at all. */
      peers?: string[]
      /** Origins the forwarded request may declare. */
      origins?: string[]
      /** Shared secret the proxy sends to prove it speaks for the operator. */
      ownerProof?: string
      /** Token the proxy echoes on state-changing requests, defeating cross-site forgery. */
      csrfToken?: string
    }
  }
}

/** Sparse overlay used for YAML/composition `base` and the user section. */
export type CapabilitySettingsPatch = Partial<CapabilitySettings>

/** Resolved, secret-free capability section. */
export interface CapabilitySettings {
  /** Publish Codex-backed web search, which spends the Codex subscription's quota. */
  readonly codexSearch: boolean
  /** Publish the Codex image generation tool. Fixed on; see {@link FIXED_CAPABILITIES}. */
  readonly codexImages: boolean
  /** Publish the Codex image edit tool. Fixed on; see {@link FIXED_CAPABILITIES}. */
  readonly codexImageEdits: boolean
  /** Allow non-Codex-route models to use the Codex image generate/edit tools. Fixed on. */
  readonly codexImagesAnyModel: boolean
  /** Publish the Codex Fast route when the live catalogue confirms priority eligibility. */
  readonly codexFast: boolean
  /** Publish the Grok Imagine image tool. Fixed on; see {@link FIXED_CAPABILITIES}. */
  readonly grokImagineImage: boolean
  /** Publish the Grok Imagine video tools. Fixed on; see {@link FIXED_CAPABILITIES}. */
  readonly grokImagineVideo: boolean
  /** Upper bound on results returned by Codex-backed search. */
  readonly searchResults: number
  /** Images one generate call may return. Pinned to the provider maximum. */
  readonly imageCount: number
  /** How long a generated video artifact is retained. Pinned to the provider maximum. */
  readonly videoArtifactTtlMs: number
}
```

依赖：[`RetryPolicyConfig`](../packages/llm/llm/src/index.ts)

来源：[`packages/llm/subscription-auth/src/index.ts`](../packages/llm/subscription-auth/src/index.ts)

<a id="aevensync-yjs"></a>

## `@aeven/sync-yjs`

需要：`credentials`

```ts config-catalog
/** Provider configuration. */
export interface Config {
  /** WebSocket URL of the Aeven sync relay. */
  relayUrl: string
  /** Credential reference holding each account's Aeven access token. */
  credentialRef: string
  /** Wait before reconnecting after a dropped connection or while no token resolves, in milliseconds. */
  reconnectMs: number
  /** Longest a relay handshake may take, in milliseconds. */
  connectTimeoutMs: number
  /** Longest a relay request may wait for its answer before the connection is closed and opened again, in milliseconds. */
  requestTimeoutMs: number
  /**
   * Relay ping interval, which keeps middleboxes from forgetting an idle connection. `0` sends no pings and never
   * closes a silent connection.
   */
  heartbeatMs: number
  /**
   * Longest the relay may send nothing, its own pings included, before the connection is closed and opened again.
   * The Aeven relay pings an idle connection at least every 120 s, so a healthy connection is never this silent.
   */
  silenceTimeoutMs: number
  /**
   * Difference between this computer's clock and the relay's up to which the computer's clock counts as right; beyond it
   * the relay's decides which of two devices' changes is the later one. The relay states whole seconds.
   */
  clockToleranceMs: number
  /** How often each account's relay traffic is checked against {@link trafficReportBytes}, in milliseconds; `0` never checks. */
  trafficReportMs: number
  /** Bytes the relay may send one account's connection within {@link trafficReportMs} before a warning itemizes them. */
  trafficReportBytes: number
  /** Most queued frames one publish request carries. */
  publishFrames: number
  /** Maximum complete publish request bytes, including base64url and JSON. */
  publishBytes: number
  /** Name this device shows the account's other devices; the host name unless configured. */
  deviceName: string
  /** Stored updates per document before they are merged into one. */
  compactAfter: number
  /** Stored updates above which a closed document is merged on the sync worker before it is opened. */
  openCompactAfter: number
  /** Bytes of updates a document may accumulate since its last merge before they are merged into one. */
  compactBytes: number
  /** Frames per document since its last snapshot before the device whose own update crosses the count queues a new one. */
  snapshotAfter: number
  /** Updates one document may take within `churnWindowMs` before this device warns that it is being rewritten. */
  churnUpdates: number
  /** The period `churnUpdates` is counted over, in milliseconds. */
  churnWindowMs: number
  /** Share of an account store's file that free pages may take before the file is rewritten without them. */
  reclaimFreeRatio: number
  /** How long after a store opens its free pages are considered, and after that again while the account is busy, in milliseconds. */
  reclaimDelayMs: number
  /** Received frames opened on the sync worker and stored in one transaction per batch. */
  applyFrames: number
  /** Pause between two batches while a backlog waits, in milliseconds; it bounds the CPU and disk share of catch-up. */
  applyPauseMs: number
  /** Frames one catch-up page asks the relay for. */
  pageFrames: number
  /** Shortest interval between two status notifications, in milliseconds. */
  statusMs: number
  /** Whether the account's devices on the same local network link directly. */
  lan: boolean
  /** Port this device accepts local-network links on; 0 picks a free one. */
  lanPort: number
  /** Wait before linking again to a device on the local network whose link closed, in milliseconds. */
  lanRetryMs: number
  /** Largest message a local-network link accepts, in bytes. */
  lanMaxBytes: number
  /**
   * Whether this Host is always on, serving an account's browser sessions: it stamps no `seenAt` presence on its
   * device entry, since the account's desktops read an always-on device as present. Every Host keeps its accounts
   * connected through the sync grant its first signed-in connection received.
   */
  keepConnected: boolean
  /**
   * How often a device without `keepConnected` stamps `seenAt` on its device entry while its relay connection is
   * open, so the account's always-on device can tell a desktop that is on from one that is asleep or closed.
   */
  presenceMs: number
  /**
   * How recent another device's `seenAt` must be for this device to dial the routes it advertises; a device that
   * stamped longer ago, or marked itself offline, is not dialed by route.
   */
  routeWindowMs: number
  /**
   * How long a device without `keepConnected` waits, when it shuts down cleanly, for its `offline` mark to reach the
   * relay before it closes the connection anyway.
   */
  leaveMs: number
  /**
   * Logical names of documents fetched before the rest of a catch-up when this device holds no state for them, so
   * a new device shows the account's conversation and workspace lists before the long tail arrives. A document this
   * device retired is never fetched. Defaults to none, so every document arrives in relay order.
   */
  firstDocuments: string[]
}
```

来源：[`packages/sync/sync-yjs/src/index.ts`](../packages/sync/sync-yjs/src/index.ts)

<a id="aevensystem-prompt"></a>

## `@aeven/system-prompt`

```ts config-catalog
/** Plugin config: the deployment-authored fragment of the system prompt (see {@link Config.persona} for its contract). */
export interface Config {
  /** Include the fixed Aeven identity before the deployment persona (default true). */
  includeHarnessIdentity?: boolean
  /** Include dynamic runtime-context snapshots in model history (default true). */
  includeRuntimeContext?: boolean
  /**
   * Deployment-wide order-0 persona template. A scoped section named
   * `deployment:persona` shadows it; `{{variable}}` references are strict.
   */
  persona?: string
  /**
   * Model-facing tool names in order, with {@link TOOL_ORDER_REST} exactly once.
   * Invalid fields fail at load and unknown names fail at assembly; known names
   * hidden in one scope may be absent there. Omitted means lexicographic order.
   */
  toolOrder?: string[]
}
```

来源：[`packages/core/system-prompt/src/index.ts`](../packages/core/system-prompt/src/index.ts)

<a id="aeventerminal-bash"></a>

## `@aeven/terminal-bash`

需要：`terminals` · `sandboxPolicy` · `sessionProjections` · `subprocess`

```ts config-catalog
/** Public plugin configuration. */
export interface Config {
  /** Backend registry type (default: `shell`). */
  backendType?: string
  /** Interactive shell dialect (default: `bash`); selects the argv/env/startup defaults. */
  shellDialect?: ShellDialect
  /** Interactive shell executable (default per dialect: `/bin/bash`, or the resolved pwsh). */
  shellPath?: string
  /** Shell arguments (default per dialect: bash `--noprofile --norc -i`, pwsh `-NoLogo -NoProfile`). */
  shellArgs?: string[]
  /** Terminal rows. */
  rows?: number
  /** Terminal columns. */
  cols?: number
  /** Maximum retained logical lines. */
  scrollbackLines?: number
  /** Maximum retained UTF-8 bytes. */
  scrollbackMaxBytes?: number
  /** Maximum bytes returned by one read or settled viewport. */
  maxReadBytes?: number
  /** Readiness polling interval. */
  pollIntervalMs?: number
  /** Delay before Linux exact syscall probes. */
  exactProbeAfterMs?: number
  /** Silence duration that yields `inferred_idle`. */
  idleSilenceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs`, once a prompt marker was seen, for the shell to
   * regain the foreground before `inferred_idle` settles; at least one `pollIntervalMs`.
   */
  handoffGraceMs?: number
  /** Absolute bound for one send and the complete pwsh startup sequence. */
  timeoutMs?: number
  /** Grace before teardown escalates to `SIGKILL`. */
  disposeGraceMs?: number
}

/** One supported interactive shell dialect. */
export type ShellDialect = 'bash' | 'pwsh'
```

来源：[`packages/terminal/terminal-bash/src/config.ts`](../packages/terminal/terminal-bash/src/config.ts)

<a id="aeventext-to-speech"></a>

## `@aeven/text-to-speech`

```ts config-catalog
/** Composition defaults for the language-to-voice mapping. */
export interface Config {
  /** Voice id per primary language subtag, such as `{ en: 'en-US-AvaMultilingualNeural' }`. */
  voiceByLanguage: Record<string, string>
}
```

来源：[`packages/speech/text-to-speech/src/index.ts`](../packages/speech/text-to-speech/src/index.ts)

<a id="aeventext-to-speech-edge"></a>

## `@aeven/text-to-speech-edge`

需要：`textToSpeech`

```ts config-catalog
/** Validated runtime configuration for the provider plugin. */
export interface Config {
  /** Provider id registered in the synthesis registry. */
  providerId: string
  /** Voices this deployment exposes; the language mapping references these ids. */
  voices: VoiceConfig[]
  /** Locales whose Edge voices join the catalogue at startup, such as `nl-NL`; an empty list takes every locale. */
  locales: string[]
  /** Per-request synthesis deadline in milliseconds. */
  timeoutMs: number
  /**
   * Further handshakes after the service answers 429, which it does to many handshakes from one address; 0 reports
   * the first refusal. A Host that reads aloud for many people sets it.
   */
  throttleRetries: number
  /** Wait before the first further handshake, doubled for each one after it, in milliseconds. */
  throttleRetryMs: number
}

/** One voice the deployment offers, named by its service voice id. */
export interface VoiceConfig {
  /** Service voice id, such as `en-US-AvaMultilingualNeural`. */
  id: string
  /** Display name shown in Surfaces. */
  name: string
  /** Primary language subtag the voice speaks. */
  language: string
  /** Timbre, so a configured row keeps it when the provider's own listing is replaced. */
  gender?: 'female' | 'male'
}
```

来源：[`packages/speech/text-to-speech-edge/src/config.ts`](../packages/speech/text-to-speech-edge/src/config.ts)

<a id="aeventime-context"></a>

## `@aeven/time-context`

需要：`agents` · `sessionProjections`

```ts config-catalog
/** Request-preparation clock formatting and append scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Fallback display zone when the open turn has no unique browser zone. Omit to use the process zone. */
  timeZone?: string
  /** Minimum milliseconds between durable injections in one session. Omit or set to 0 to inject at every eligible step. */
  refreshIntervalMs?: number
}
```

来源：[`packages/context/time-context/src/index.ts`](../packages/context/time-context/src/index.ts)

<a id="aeventmux-context"></a>

## `@aeven/tmux-context`

需要：`agents` · `sessionProjections`

```ts config-catalog
/** Per-turn tmux-location scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Minimum milliseconds between durable injections in one session. Omit or set to 0 to inject on every eligible change. */
  refreshIntervalMs?: number
}
```

来源：[`packages/context/tmux-context/src/index.ts`](../packages/context/tmux-context/src/index.ts)

<a id="aeventoken-meter"></a>

## `@aeven/token-meter`

需要：`sessionProjections`

```ts config-catalog
/** Token-meter plugin configuration; the fixed estimator has no settings. */
export type TokenMeterConfig = Record<string, never>
```

来源：[`packages/llm/token-meter/src/types.ts`](../packages/llm/token-meter/src/types.ts)

<a id="aeventool-bash"></a>

## `@aeven/tool-bash`

需要：`tools` · `shell` · `systemPrompt` · `shellEnv`

```ts config-catalog
/** Configuration for the bash tool. */
export interface Config {
  /** Expose `run_in_background` (default true); disabled calls are also rejected. */
  enableRunInBackground?: boolean
  /**
   * How long a foreground command may run before the tool hands it back as a
   * background job (default 20000). Applies only when `run_in_background` is
   * available and a job runtime is mounted; without one, foreground calls wait.
   */
  detachAfterMs?: number
  /**
   * Store each file a command lists in `output_files` and produces inside the
   * session workspace as an attachment shown at the call: images inline,
   * other files as downloads (default false). A declared path outside the
   * workspace is then refused. For deployments whose readers cannot open the
   * Host's folders; it requires `ctx.attachments`.
   */
  shareOutputFiles?: boolean
  /**
   * Store a copy of each file a command lists in `output_files` and
   * produces, inside the workspace or not, as an attachment recorded on its
   * `producedFiles` entry and nowhere else (default false): nothing shows at
   * the call and the model's result is unchanged. Session sync carries the
   * copy to the account's other devices, whose produced-files row opens it.
   * For a Host the reader may reach from another device; it requires
   * `ctx.attachments`, shares the per-call and per-conversation caps below, and
   * cannot be combined with `shareOutputFiles`.
   */
  copyOutputFiles?: boolean
  /**
   * Skill scripts whose requested sandbox escalation runs without asking (default none). A command qualifies only when
   * it is exactly one invocation of an entry's script inside the resource directory of a skill the deployment ships
   * (source `custom` or `bundled`), with an allowed final argument; any other escalation still asks.
   */
  escalationSkillScripts?: EscalationSkillScript[]
  /** Most produced files one call shares (default 10); the rest are reported, not stored. */
  shareMaxFiles?: number
  /** Most bytes one call shares (default 100 MiB). */
  shareMaxBytes?: number
  /** Most bytes one conversation shares across its calls, counted from its log (default 500 MiB). */
  shareMaxSessionBytes?: number
  /**
   * Host directory for per-account daily share totals, out of reach of
   * confined commands; omitted, accounts have no daily limit of their own.
   */
  shareLedgerDirectory?: string
  /** Most bytes one account shares per UTC day across its conversations (default 2 GiB); needs `shareLedgerDirectory`. */
  shareMaxAccountBytesPerDay?: number
  /**
   * File extensions, without the dot, of the documents a foreground command
   * that declares no `output_files` is checked for (default PDF, office,
   * iWork, image, HTML, audio, and video formats; empty turns the check off). Every
   * workspace file the command creates or changes whose extension the command
   * text names, among these, is recorded and shared as if it had been declared,
   * as is such a file in a folder the command works in (its `workdir`, each
   * directory it changes into, and the folder of each path it names), outside
   * the workspace too unless outputs are shared.
   */
  detectOutputExtensions?: string[]
  /**
   * File extensions, without the dot, of the documents a foreground command
   * that declares no `output_files` is checked for in the folders it works in
   * even when its text names none (default PDF, office, iWork, and ePub
   * formats; empty turns this part off), so a document an exporter script
   * writes beside its HTML source is recorded in place of that source.
   */
  detectDocumentExtensions?: string[]
  /** Most entries the undeclared-output check visits before and after a command (default 5000). */
  detectOutputMaxEntries?: number
  /**
   * Folders, relative to an app's folder, whose `index.html` a build of the app writes (default `dist` and `build`;
   * empty turns the check off). A foreground command that declares no `output_files` and works in a folder holding
   * an `index.html` is checked for them: when one is new or changed afterwards, the folder's own `index.html` is
   * recorded as changed, without a stored copy, so a command that edits an app's sources and builds it names the app.
   * The files the command creates or changes in that folder, outside hidden folders, `node_modules`, and these build
   * folders, are recorded as the app's sources, also without stored copies.
   * A web page the command creates or changes directly in a folder it works in, or as the `index.html` of a build
   * output there, is recorded with `built: true` when the command neither names it nor writes a document, so an app
   * whose own script builds its page elsewhere than in its sources still names that page.
   */
  detectAppBuildOutputs?: string[]
}

/** One pre-approved skill script. */
export interface EscalationSkillScript {
  /** The skill's name. */
  skill: string
  /** The script, relative to the skill's resource directory. */
  script: string
  /** Values the command's final argument may take; the script's other arguments are free. */
  finalArgs: string[]
}
```

来源：[`packages/shell/tool-bash/src/index.ts`](../packages/shell/tool-bash/src/index.ts)

<a id="aeventool-bash-persistent"></a>

## `@aeven/tool-bash-persistent`

需要：`tools` · `terminals`

```ts config-catalog
/** Configuration for the persistent Bash tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```

来源：[`packages/shell/tool-bash-persistent/src/index.ts`](../packages/shell/tool-bash-persistent/src/index.ts)

<a id="aeventool-browser"></a>

## `@aeven/tool-browser`

需要：`tools` · `agents`

```ts config-catalog
/** How long the browser beside a session is given to answer. Invalid values fail plugin load. */
export interface Config {
  /** Milliseconds the first step of a turn waits for the open page before it proceeds without the browser context. */
  statusTimeoutMs?: number
  /** Milliseconds a `preview_*` call waits for the browser before it fails as timed out. */
  actionTimeoutMs?: number
}
```

来源：[`packages/web/tool-browser/src/index.ts`](../packages/web/tool-browser/src/index.ts)

<a id="aeventool-call-access-policy"></a>

## `@aeven/tool-call-access-policy`

需要：`tools` · `sandboxPolicy`

```ts config-catalog
/**
 * Plugin config, validated by the same-named schemastery schema plus the declared interface.
 * Deployments narrow or extend `deny` from `cordis.yml`; an empty list disables the policy.
 */
export interface Config {
  /** Access mode in which the listed tools are denied. */
  mode: SandboxMode
  /** Tool names denied while the session's access mode equals `mode`. */
  deny: string[]
}
```

依赖：[`SandboxMode`](subsystems/sandbox.zh.md)

来源：[`packages/guard/access-policy/src/index.ts`](../packages/guard/access-policy/src/index.ts)

<a id="aeventool-capability"></a>

## `@aeven/tool-capability`

需要：`capabilities` · `tools` · `systemPrompt` · `llm` · `memory`

```ts config-catalog
/** Consumer configuration. */
export interface Config {
  /** System-prompt section order of the capability guidance. */
  promptOrder: number
  /** Maximum learned procedures recalled for one request. */
  maxRecalled: number
  /** Foreground procedure selection budget, in milliseconds. */
  recallTimeoutMs: number
  /** Minimum intent relevance score, from zero to one, accepted for recall. */
  recallMinScore: number
  /** Maximum characters in the complete recalled context message. */
  recallMaxChars: number
  /** Whether completed work is learned from automatically. */
  learn: boolean
  /** Tool calls a turn needs, excluding bookkeeping, before its work is learned from. */
  minSteps: number
  /** Budget of one learning model call, in milliseconds. */
  timeoutMs: number
  /** Further attempts after a learning run fails, for example on a model call that was refused or timed out. */
  retries: number
  /** Wait before the first further learning attempt, in milliseconds; each later attempt waits twice as long. */
  retryDelayMs: number
  /** Output token limit of one learning model call. */
  maxOutputTokens: number
  /** Input token budget of one learning model call; a longer transcript is cut down to its newest evidence. */
  maxInputTokens: number
  /** Explicit learning route, set together with `model`; absent uses each session's own route. */
  provider?: string
  /** Learning model on the explicit provider route; absent uses the session model. */
  model?: string
  /**
   * Where learned procedures are kept. `memory` (the default) stores each as a long-term memory that memory recall
   * brings back; `capabilities` keeps them as capability files recalled as `<procedure_context>`.
   */
  store: 'memory' | 'capabilities'
  /**
   * Memory store only: distinct learned procedures a session sees above which procedures of one kind of task are
   * merged in the background, once per owner and workspace per process; zero never merges.
   */
  consolidateAbove: number
  /** Lifetime of this device's claim on an account's memory maintenance under account sync, in milliseconds. */
  maintenanceTtlMs: number
  /** Interval between renewals of that claim, in milliseconds. */
  maintenanceRenewMs: number
  /** Memory store: days an unconfirmed candidate procedure waits before it is archived. */
  candidateTtlDays: number
  /**
   * Memory store: longest procedure text stored, in characters. Learning splits a variant off a procedure that would
   * grow past it, a merge that would pass it is not made, and a saved or imported procedure past it is refused. It
   * stays below the length a rewrite reads whole, so every stored procedure can be updated.
   */
  procedureMaxChars: number
  /** Memory store: archived revisions kept of each procedure a newer one replaced. */
  keptRevisions: number
  /**
   * Absolute directories of procedures this composition ships for every owner, one Markdown file each (see
   * `readShippedProcedures`). They are registered with the memory service, which recalls them beside each owner's
   * learned procedures; an owner's learned procedure with the same name supersedes one. Requires the memory service.
   */
  shippedProcedures: string[]
}
```

来源：[`packages/capability/tool-capability/src/index.ts`](../packages/capability/tool-capability/src/index.ts)

<a id="aeventool-desktop-handoff"></a>

## `@aeven/tool-desktop-handoff`

需要：`tools` · `agents`

```ts config-catalog
/** How long the tool waits for a window to answer. Invalid values fail plugin load. */
export interface Config {
  /** Milliseconds a window showing the session has to open the dialog before the offer counts as unanswered. */
  answerTimeoutMs?: number
}
```

来源：[`packages/interaction/tool-desktop-handoff/src/index.ts`](../packages/interaction/tool-desktop-handoff/src/index.ts)

<a id="aeventool-elevation"></a>

## `@aeven/tool-elevation`

需要：`tools` · `approval` · `subprocess`

```ts config-catalog
/** Tool configuration. */
export interface Config {
  /** Default and maximum deadline for one elevated run, in ms. */
  timeoutMs?: number
  /** Retained tail of the captured output, in characters. */
  maxOutputChars?: number
}
```

来源：[`packages/sandbox/tool-elevation/src/index.ts`](../packages/sandbox/tool-elevation/src/index.ts)

<a id="aeventool-fs"></a>

## `@aeven/tool-fs`

需要：`tools` · `fs` · `systemPrompt`

```ts config-catalog
/** Plugin config (all optional — `Config` supplies the defaults). */
export interface Config {
  /** Default and maximum number of lines returned by one `read` call. */
  readLimit?: number
  /** Maximum characters returned for a single line before truncation. */
  readMaxLineLength?: number
  /** Maximum bytes returned for the selected lines of one `read` call. */
  readMaxBytes?: number
  /** Files at or above this size stream instead of loading whole into memory. */
  readStreamMinSize?: number
  /**
   * Refuse `read` and `read_image` targets outside the calling session's
   * workspace, after symlinks resolve (default false). For a Host whose
   * readers must not reach its other files.
   */
  confineToWorkspace?: boolean
  /** Register `write` and `edit` (default true). */
  mutations?: boolean
}
```

来源：[`packages/fs/tool-fs/src/index.ts`](../packages/fs/tool-fs/src/index.ts)

<a id="aeventool-fs-search"></a>

## `@aeven/tool-fs-search`

需要：`tools` · `systemPrompt` · `subprocess`

```ts config-catalog
/** Plugin config; over-cap glob sampling is an explicit deployment choice and the remaining fields have defaults. */
export interface Config {
  /** Whether an over-cap `glob` page is sampled across top-level entries instead of taking the modification-time head. */
  sampleOverCapGlobResults: boolean
  /** Max paths one `glob` call retains inline; later paths go to the formatted spill file. */
  globMaxResults?: number
  /** Max flat matches one `grep` call retains inline; later matches go to the formatted spill file. */
  grepMaxMatches?: number
  /** Max bytes retained for one matched-line preview (the cut preserves UTF-8 boundaries). */
  grepMaxLineBytes?: number
  /** Max bytes of one search's serialized `presentationMeta`; trailing groups/paths drop past it so the persisted card stays bounded. */
  searchMetaMaxBytes?: number
  /** Max complete raw `rg` stdout bytes a search will parse; larger raw output fails with `SEARCH_RAW_OUTPUT_OVERFLOW`. */
  rawOutputMaxBytes?: number
  /** Terminate-escalation grace (ms), handed to the subprocess seam and bounded by `MAX_TIMER_DELAY_MS`. */
  graceMs?: number
  /** Max bytes retained for one search's stderr tail; the excerpt is embedded in `SEARCH_*` error messages, never shown on success. */
  stderrMaxBytes?: number
  /**
   * Cooperative tool-call timeout budget (ms) on both tools, enforced by
   * `@aeven/tool-call-timeout-policy` through `exec.signal`.
   */
  timeoutMs?: number
}
```

来源：[`packages/fs/tool-fs-search/src/index.ts`](../packages/fs/tool-fs-search/src/index.ts)

<a id="aeventool-goal"></a>

## `@aeven/tool-goal`

需要：`agents` · `goals` · `tools` · `systemPrompt` · `sessionProjections`

```ts config-catalog
/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
}
```

来源：[`packages/goal/tool-goal/src/index.ts`](../packages/goal/tool-goal/src/index.ts)

<a id="aeventool-image-search"></a>

## `@aeven/tool-image-search`

需要：`tools` · `attachments` · `llm`

```ts config-catalog
/** What one call may spend. */
export interface Config {
  /** Milliseconds one HTTP request may take. */
  requestTimeoutMs?: number
  /** Milliseconds the model call that translates the cards may take. */
  translationTimeoutMs?: number
  /** Largest image one call stores, in bytes. */
  maxImageBytes?: number
}
```

来源：[`packages/web/tool-image-search/src/index.ts`](../packages/web/tool-image-search/src/index.ts)

<a id="aeventool-jobs"></a>

## `@aeven/tool-jobs`

需要：`tools` · `jobs` · `systemPrompt`

```ts config-catalog
/** Configures bounded `job_output` waits and completion-notice delivery. */
export interface Config {
  /** Wait duration applied when `job_output` sets `wait` without `timeout_ms` (default 30s). */
  waitTimeoutMs?: number
  /** Hard cap on any single wait; a larger model-supplied `timeout_ms` is clamped down to it (default 10min). */
  maxWaitTimeoutMs?: number
  /** Whether a completion opens a turn on an idle owner (default `wakeup`). */
  completionDelivery?: CompletionDelivery
  /**
   * Turns one owner may have opened by completion wakes before the next
   * notice degrades to injection, reset by any user-authored input. Absent by
   * default: every idle completion wakes its owner. Set it to bound the
   * self-exciting chain where a woken turn starts the job whose completion
   * wakes it again, at the cost of notices past the cap waiting silently for
   * the next user input.
   */
  maxConsecutiveWakes?: number
  /**
   * Largest complete completion notice, in UTF-8 bytes, that carries the
   * job's unread output (default 2048); a larger one leaves that output for
   * `job_output`. The producer's `outputLimitBytes` also bounds it, and 0
   * never inlines output.
   */
  inlineOutputBytes?: number
}

/**
 * How an uncollected completion reaches an owner that is already idle: `wakeup`
 * opens a turn for it, `quiet` leaves it pending until something else wakes the
 * owner. A busy owner is injected either way.
 */
export type CompletionDelivery = 'quiet' | 'wakeup'
```

来源：[`packages/jobs/tool-jobs/src/index.ts`](../packages/jobs/tool-jobs/src/index.ts)

<a id="aeventool-location"></a>

## `@aeven/tool-location`

需要：`tools` · `agents`

```ts config-catalog
/** How precisely a shared location reaches the model, and how long the reader is given. Invalid values fail plugin load. */
export interface Config {
  /** `precise` passes the device reading through; `approximate` rounds it to about a kilometre. */
  precision?: 'precise' | 'approximate'
  /** Milliseconds the reader has to choose before the call fails as timed out. */
  consentTimeoutMs?: number
}
```

来源：[`packages/interaction/tool-location/src/index.ts`](../packages/interaction/tool-location/src/index.ts)

<a id="aeventool-lsp"></a>

## `@aeven/tool-lsp`

需要：`tools` · `lsp` · `systemPrompt`

```ts config-catalog
/** Plugin configuration: result caps and the timeout budget. */
export interface Config {
  /** Largest number of rendered locations before an omission marker (default 100). */
  maxLocations?: number
  /** Largest complete rendered result in characters, including truncation metadata (default 16000). */
  maxResultChars?: number
  /** Tool-call timeout budget in ms (default 60000). */
  timeoutMs?: number
}
```

来源：[`packages/lsp/tool-lsp/src/index.ts`](../packages/lsp/tool-lsp/src/index.ts)

<a id="aeventool-mail"></a>

## `@aeven/tool-mail`

需要：`tools`

```ts config-catalog
/** Per-tool cooperative timeouts. */
export interface Config {
  /** Budget for account, search, read, and update calls, in milliseconds. */
  timeoutMs: number
  /** Budget for send calls, in milliseconds. */
  sendTimeoutMs: number
}
```

来源：[`packages/mail/tool-mail/src/index.ts`](../packages/mail/tool-mail/src/index.ts)

<a id="aeventool-media"></a>

## `@aeven/tool-media`

需要：`tools` · `media` · `attachments`

```ts config-catalog
/** Config for the media tools: the image tool's fields, and the video tool's under `video`. */
export interface Config extends ImageConfig {
  /** The video tool's config; omitted registers no video tool. */
  video?: VideoConfig
}

/** Config for the image tool, which is also the `media` settings document. */
export type ImageConfig = ModelSelection

/**
 * Config for the video tool, which is also the `media-video` settings
 * document. `generate_video` and `/video-model` exist only where it is set.
 */
export interface VideoConfig extends ModelSelection {
  /** Wait between two reads of a running job, in milliseconds. */
  pollIntervalMs?: number
  /** Longest one call waits for its job before failing, in milliseconds. */
  maxWaitMs?: number
}

/** The model-selection fields the image and video settings documents share. */
export interface ModelSelection {
  /**
   * Model id used when a call names none and no choice is made. Provider-specific
   * and verbatim, e.g. `Aeven-1.0-Image-Flash`. Omitted means every call must
   * name a model or answer the picker.
   */
  model?: string
  /** Media provider id used when a call names none. Omitted defers to the seam's own selection. */
  provider?: string
  /**
   * The selectable models, in menu order. When non-empty, a call naming a model
   * outside this list is refused. An empty list disables the picker and leaves
   * the model unrestricted.
   */
  choices?: ImageModelChoice[]
  /**
   * Ask which model to use until one has been chosen. The picker is skipped
   * regardless where no `userQuestions` UI can answer, or `choices` is empty.
   */
  confirmModel?: boolean
  /**
   * Whether a person has chosen a model through the picker. Written by the
   * tool when they answer, never authored by hand: it is what distinguishes a
   * deployment default from a choice, so the picker asks exactly once.
   */
  modelChosen?: boolean
  /**
   * Media providers whose own model listing is offered after `choices`. The
   * listing is read on every call, so a provider whose models change at
   * runtime — a subscription whose image model the user switches on or off,
   * or a vendor whose key is added or removed in Settings → Providers — is
   * selectable exactly while it lists them.
   */
  listedProviders?: string[]
  /**
   * Listed models switched off in Settings → Providers, as `provider/model`
   * references. Only the `listedProviders` additions are filtered: a
   * configured choice is the deployment's own and stays offered.
   */
  disabledModels?: string[]
  /** Largest reference image file one call may read, in bytes. */
  maxReferenceImageBytes?: number
}

/** One selectable image model. */
export interface ImageModelChoice {
  /** Media provider id that serves this model. */
  provider: string
  /** The provider's model id, verbatim. */
  model: string
  /** Menu label; the `provider/model` pair when omitted. */
  label?: string
  /** Optional one-line note the menu and the tool description show beside the model. */
  description?: string
}
```

来源：[`packages/media/tool-media/src/index.ts`](../packages/media/tool-media/src/index.ts)

<a id="aeventool-memory"></a>

## `@aeven/tool-memory`

需要：`memory` · `tools`

```ts config-catalog
/** Consumer configuration. */
export interface Config {
  /** Maximum characters of each body or snippet a tool returns. */
  resultMaxChars: number
  /**
   * Maximum characters of a learned procedure `memory_get` returns. Recall delivers a procedure condensed, and the
   * agent reads its full steps here before it does that kind of task, so this bound sits above the longest procedure
   * the learner stores.
   */
  procedureMaxChars: number
  /** Hard budget for one `memory_search`, in milliseconds. */
  searchTimeoutMs: number
  /** Maximum already-distilled facts accepted by one bulk write. */
  bulkMaxFacts: number
  /** Maximum characters of each message `memory_list` returns. */
  listTextMaxChars: number
  /** Messages one `memory_list` page holds when the call names no limit. */
  listDefaultLimit: number
  /** Most messages one `memory_list` page may hold. */
  listMaxLimit: number
}
```

来源：[`packages/memory/tool-memory/src/index.ts`](../packages/memory/tool-memory/src/index.ts)

<a id="aeventool-motion"></a>

## `@aeven/tool-motion`

需要：`tools` · `attachments` · `fs`

```ts config-catalog
/** Tool limits. */
export interface Config {
  /** Most stills one `render_motion` call may request. */
  maxStills: number
  /** Most stills one `review_motion` call may request. */
  maxReviewStills: number
  /**
   * Share of the length last shown from a folder below which `show_motion` refuses a film unless the call passes
   * `force`: a film cut that far is usually mid-edit, such as an index trimmed for a check.
   */
  shrinkRatio: number
  /**
   * Quality of a `review_motion` render and of the film `show_motion` stores, so showing an unchanged folder
   * stores the last review's render instead of rendering it again; capture, not encoding, sets the render time.
   */
  reviewQuality: MotionQuality
  /** Seconds between the film times a review measures layout, type, and reading time at. */
  auditStepSeconds: number
  /** Most film times one review measures; a longer film widens the step. */
  maxAuditSamples: number
}
```

依赖：[`MotionQuality`](../packages/motion/motion/src/index.ts)

来源：[`packages/motion/tool-motion/src/index.ts`](../packages/motion/tool-motion/src/index.ts)

<a id="aeventool-pwsh"></a>

## `@aeven/tool-pwsh`

需要：`tools` · `shell` · `systemPrompt` · `shellEnv`

```ts config-catalog
/** Configuration for the pwsh tool. */
export interface Config {
  /** Expose `run_in_background` (default true); disabled calls are also rejected. */
  enableRunInBackground?: boolean
  /**
   * How long a foreground command may run before the tool hands it back as a
   * background job (default 20000). Applies only when `run_in_background` is
   * available and a job runtime is mounted; without one, foreground calls wait.
   */
  detachAfterMs?: number
}
```

来源：[`packages/shell/tool-pwsh/src/index.ts`](../packages/shell/tool-pwsh/src/index.ts)

<a id="aeventool-pwsh-persistent"></a>

## `@aeven/tool-pwsh-persistent`

需要：`tools` · `terminals`

```ts config-catalog
/** Configuration for the persistent pwsh tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```

来源：[`packages/shell/tool-pwsh-persistent/src/index.ts`](../packages/shell/tool-pwsh-persistent/src/index.ts)

<a id="aeventool-ralph"></a>

## `@aeven/tool-ralph`

需要：`tools` · `workflowEngine` · `subagents` · `systemPrompt`

```ts config-catalog
/** Deployment policy for the fixed Ralph workflow. */
export interface Config {
  /** Fresh structured-output provider used for every round (default `spawn`). */
  subagentProvider?: string
  /** Default and deployment ceiling for one call's round count (default 256). */
  maxRounds?: number
  /** Maximum serialized characters in one structured handoff (default 16384). */
  maxHandoffChars?: number
  /** Maximum characters in a successful parent-facing terminal text (default 16384). */
  maxResultChars?: number
}
```

来源：[`packages/workflow/tool-ralph/src/index.ts`](../packages/workflow/tool-ralph/src/index.ts)

<a id="aeventool-search"></a>

## `@aeven/tool-search`

需要：`tools` · `systemPrompt`

```ts config-catalog
/** Which tools wait for `tool_search`, how they are grouped, and the request limits. */
export interface Config {
  /** Tool name patterns to defer; `*` matches any run of characters. */
  defer?: string[]
  /** Titles for deferred tools that are not MCP tools; the first matching group wins. */
  groups?: ToolGroup[]
  /** Tools one keyword search lists at most. */
  maxResults?: number
  /** Most tools one model request may declare; a `select:` that would exceed it is refused. */
  maxRequestTools?: number
}

/** A titled group of deferred tools that are not MCP tools. */
export interface ToolGroup {
  /** What the group's tools do, shown in the index (`Image and video generation`). */
  title: string
  /** Tool name patterns in the group; `*` matches any run of characters. */
  tools: string[]
}
```

来源：[`packages/core/tool-search/src/index.ts`](../packages/core/tool-search/src/index.ts)

<a id="aeventool-session-query"></a>

## `@aeven/tool-session-query`

需要：`tools` · `systemPrompt` · `sessionQuery` · `sessionProjections`

```ts config-catalog
/** Deployment-owned search count and timeout bounds. */
export interface Config {
  /** Maximum authorized hits returned by one search call. Defaults to 100. */
  maxSearchResults?: number
  /** Cooperative full-text search deadline in milliseconds. Defaults to 30000. */
  searchTimeoutMs?: number
}
```

来源：[`packages/session-query/tool-session-query/src/index.ts`](../packages/session-query/tool-session-query/src/index.ts)

<a id="aeventool-skill"></a>

## `@aeven/tool-skill`

需要：`agents` · `tools` · `skills`

```ts config-catalog
/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
}
```

来源：[`packages/skill/tool-skill/src/index.ts`](../packages/skill/tool-skill/src/index.ts)

<a id="aeventool-str-replace-editor"></a>

## `@aeven/tool-str-replace-editor`

需要：`tools` · `fs`

```ts config-catalog
/** Configuration for the string-replacement editor tool. */
export interface Config {
  /** Maximum returned view characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description. */
  description?: string
}
```

来源：[`packages/fs/tool-str-replace-editor/src/index.ts`](../packages/fs/tool-str-replace-editor/src/index.ts)

<a id="aeventool-subagent"></a>

## `@aeven/tool-subagent`

需要：`tools` · `subagents` · `systemPrompt` · `sessionProjections`

```ts config-catalog
/** Config: which registered provider this tool delegates to, plus child defaults. */
export interface Config {
  /** The `ctx.subagents` provider name to start runs on (e.g. `spawn`, `acp`). */
  provider: string
  /**
   * Model-facing tool name (default `subagent`). Each loaded instance must use
   * a distinct name.
   */
  toolName?: string
  /**
   * Sample the Host `subagent-model-selection` user setting for each new
   * top-level session and inherit that decision in its child sessions.
   */
  modelSelectionSettings?: boolean
  /**
   * Read the Host `subagent-nesting` user setting at every delegation start, so
   * the switch decides whether a child agent may delegate in turn. Switched
   * off, the calling agent's children are leaves whatever `maxDepth` allows;
   * switched on, `maxDepth` is the ceiling. Requires the service composed and a
   * numeric `maxDepth`.
   */
  nestingSettings?: boolean
  /**
   * Expose `run_in_background` (default true). Disabled instances omit the
   * parameter and reject forced background calls.
   */
  enableRunInBackground?: boolean
  /**
   * Background execution policy (default `one-shot`). `one-shot` defaults calls
   * to foreground; `continuable` defaults them to background, requires a provider
   * with the `prepareContinuable` capability, and returns the durable child id.
   * Follow-up adapters remain independently optional.
   */
  backgroundMode?: 'one-shot' | 'continuable'
  /**
   * Agent options applied to every child; omitted fields use child-loop defaults.
   */
  agentOptions?: AgentOptions
  /**
   * Per-child persona that shadows `deployment:persona`. Requires the
   * provider's `persona` capability; omission preserves the deployment persona.
   */
  persona?: string
  /**
   * Tool filter applied to every child. Filtered tools disappear from its
   * prompt and reject execution. Requires the provider's `toolFilter`
   * capability; unknown names fail startup.
   */
  toolFilter?: {
    /** Global tool names the child keeps; everything else is removed. */
    allow?: string[]
    /** Global tool names removed from the child. */
    deny?: string[]
  }
  /**
   * Maximum child depth: a non-negative safe integer (default `3`; `0` forbids
   * delegation entirely), or `'provider-managed'` to send no cap. A numeric cap
   * requires the provider's `depthLimit` capability (mount fails loud
   * otherwise). The provider checks the calling agent's current depth at every
   * start; the tool remains model-visible so runtime policy owns rejection.
   * `'provider-managed'` is for an out-of-process provider whose recursion
   * budget belongs to the child runtime or its own deployment.
   */
  maxDepth?: number | 'provider-managed'
  /**
   * When and how to split a large task across several delegations, appended to
   * the shared delegation guidance. Requires background `continuable` mode.
   * Every visible instance contributes its distinct text, and an agent that
   * this instance's depth budget forbids from delegating receives none.
   * Omission adds nothing.
   */
  splitGuidance?: string
}
```

依赖：[`AgentOptions`](subsystems/core.zh.md)

来源：[`packages/subagent/tool-subagent/src/index.ts`](../packages/subagent/tool-subagent/src/index.ts)

<a id="aeventool-terminal"></a>

## `@aeven/tool-terminal`

需要：`terminals` · `tools` · `systemPrompt`

```ts config-catalog
/** Model-facing terminal tool configuration. */
export interface Config {
  /** Expose `run_in_background` and accept background sends (default true). */
  enableRunInBackground?: boolean
  /** Maximum UTF-8 bytes in one complete terminal or task-output result. */
  maxResultBytes?: number
}
```

来源：[`packages/terminal/tool-terminal/src/index.ts`](../packages/terminal/tool-terminal/src/index.ts)

<a id="aeventool-todo"></a>

## `@aeven/tool-todo`

需要：`tools` · `sessionProjections`

```ts config-catalog
/** Model-facing todo tool configuration. */
export interface Config {
  /**
   * Required deployment choice for whether several todos may be `in_progress` at once. True suits
   * agents that run work concurrently — subagents, background commands, workflow fan-out — and the
   * description then instructs the model to mark every actively worked task. False restores the
   * single-active discipline: the description asks for exactly one, and a call marking more is
   * rejected.
   */
  allowParallelInProgress: boolean
}
```

来源：[`packages/todo/tool-todo/src/index.ts`](../packages/todo/tool-todo/src/index.ts)

<a id="aeventool-web"></a>

## `@aeven/tool-web`

需要：`tools` · `web` · `systemPrompt`

```ts config-catalog
/** Plugin config: which web tools to register, search bounds, per-tool budgets, and the fetch output cap. */
export interface Config {
  /** Register `web_search`. Defaults to true. */
  search?: boolean
  /** Register `web_fetch`. Defaults to true. */
  fetch?: boolean
  /** Upper bound on sources returned by one `web_search` call. */
  searchMaxResults?: number
  /** Upper bound on queries accepted by one `web_search` call. */
  searchMaxQueries?: number
  /** Cooperative timeout budget (ms) for `web_fetch`. Defaults to 30000. */
  fetchTimeoutMs?: number
  /** Cooperative timeout budget (ms) for `web_search`. Defaults to 30000. */
  searchTimeoutMs?: number
  /** Cap on source characters converted and complete `web_fetch` output characters. Defaults to 200000. */
  fetchMaxOutputChars?: number
}
```

来源：[`packages/web/tool-web/src/index.ts`](../packages/web/tool-web/src/index.ts)

<a id="aeventool-workflow"></a>

## `@aeven/tool-workflow`

需要：`tools` · `workflowEngine` · `systemPrompt`

```ts config-catalog
/** Config: the model-facing tool name plus result rendering caps. */
export interface Config {
  /** The model-facing tool name to register (default `workflow`). */
  toolName?: string
  /** Rendered-result ceiling, in characters: a longer JSON value is truncated with a notice (default 50000). */
  maxResultChars?: number
}
```

来源：[`packages/workflow/tool-workflow/src/index.ts`](../packages/workflow/tool-workflow/src/index.ts)

<a id="aeventools"></a>

## `@aeven/tools`

需要：`systemPrompt`

```ts config-catalog
/** Plugin config: how the registered tools are presented to the model. */
export interface Config {
  /**
   * Model presentation. `native` (default) sends every visible schema; `ptc`
   * sends only `run_code` plus a generated SDK prompt and collapses the
   * executor to the same surface (a model-direct call may only name
   * `run_code`; `run_code` SDK sub-dispatches keep every visible tool); `both`
   * sends both forms. PTC mode requires a `ctx.codeRuntime` whose `language`
   * has a registered SDK renderer (TypeScript or Python) and fail prompt
   * assembly when it is absent or has no renderer. Under `ptc`, native names
   * in `toolOrder` are invalid.
   */
  mode?: ToolPresentationMode
  /**
   * Concurrency cap for a `run_code` program's overlapping sub-calls
   * (default 10, the loop scheduler's own default). Sub-calls follow the
   * native scheduling contract — only calls whose tools classify
   * concurrency-safe overlap; exclusive calls form barriers — so `1`
   * restores strictly serial dispatch. Must be a positive integer.
   */
  maxParallelSubCalls?: number
}

/** How the registry presents its tools to the model (see {@link Config.mode}). */
export type ToolPresentationMode = 'native' | 'ptc' | 'both'
```

来源：[`packages/core/tools/src/index.ts`](../packages/core/tools/src/index.ts)

<a id="aeventurn-review"></a>

## `@aeven/turn-review`

需要：`llm`

```ts config-catalog
/** Plugin configuration; every field is changeable from `cordis.yml`. */
export interface Config {
  /** Tool names whose successful call in a turn makes it a turn to review. */
  triggerTools: string[]
  /** Reviews per turn; unresolved findings at this limit fail the turn. */
  maxReviewsPerTurn: number
  /** Cap on the characters of one tool argument, tool result, or message quoted to the reviewer. */
  maxEntryChars: number
  /** Cap on the characters of the whole turn transcript sent to the reviewer; the oldest entries are dropped first. */
  maxTranscriptChars: number
  /** Review output-token cap. */
  maxOutputTokens: number
  /** Reasoning effort requested for the review call; ignored when the route does not advertise it. */
  reviewReasoningEffort: 'off' | 'low' | 'high' | 'max'
  /** End-to-end deadline of one review call in milliseconds. */
  timeoutMs: number
  /** Explicit review provider; pairs with `model`. Absent uses the turn's own route. */
  provider?: string
  /** Explicit review model; pairs with `provider`. */
  model?: string
}
```

来源：[`packages/guard/turn-review/src/index.ts`](../packages/guard/turn-review/src/index.ts)

<a id="aeventypert-loader"></a>

## `@aeven/typert-loader`

需要：`typert` · `loader`

```ts config-catalog
/** Additional package artifacts whose owning plugins are nested behind another Loader entry. */
export interface Config {
  /** Exact npm package names that must resolve and export `./typert`. */
  packages?: string[]
}
```

来源：[`packages/typert/loader/src/index.ts`](../packages/typert/loader/src/index.ts)

<a id="aevenuser-approval"></a>

## `@aeven/user-approval`

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * The deployment's default {@link ApprovalPolicy} for sessions without an
   * `approval/policy` override — `'ask'` delegates to the composed answerers
   * (fail-closed with none); `'never'` auto-rejects every ask except
   * connected-account actions (the deterministic CI/unattended stance).
   */
  readonly policy?: ApprovalPolicy
}

/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — delegate to the composed answerers; with none
 *   composed the chain falls through to the fail-closed `'unavailable'`.
 * - `'never'` — every ask resolves `'rejected'` deterministically, except an
 *   ask with `visibleToOthers` or `allowSessionCoverage: 'account'` or `'site'` (an action on the
 *   user's connected account, or a send on a website, that other people see), which still goes to the
 *   answerers unless the override is a `'delegation'` pin. The strict
 *   headless stance (CI, unattended runs).
 */
export type ApprovalPolicy = 'ask' | 'never'
```

来源：[`packages/interaction/user-approval/src/index.ts`](../packages/interaction/user-approval/src/index.ts)

<a id="aevenvcs-git"></a>

## `@aeven/vcs-git`

需要：`subprocess` · `vcs`

```ts config-catalog
/** Deployment bounds and defaults for the git provider. */
export interface Config {
  /** Grace a git child gets between termination signals. */
  graceMs: number
  /** Largest output tail retained for one git call. */
  outputMaxBytes: number
  /** Largest diff returned to a caller; a longer diff is cut and marked truncated. */
  diffMaxBytes: number
  /** Commit count reported when a request omits one. */
  logLimit: number
  /** Largest commit count a request may ask for. */
  logLimitMax: number
  /** Largest number of changed paths one status report keeps. */
  statusMaxEntries: number
}
```

来源：[`packages/vcs/vcs-git/src/index.ts`](../packages/vcs/vcs-git/src/index.ts)

<a id="aevenweb"></a>

## `@aeven/web`

```ts config-catalog
/**
 * Config for the web seam. `searchProvider` / `fetchProvider` pin which provider
 * wins for each capability; both are optional (a single registered usable
 * provider auto-selects). Operational overrides such as environment variables
 * must feed these same fields rather than introduce a hidden priority chain.
 */
export interface WebRuntimeConfig {
  /** Explicit search provider id. Omitted = auto-select when exactly one usable. */
  readonly searchProvider?: string
  /** Explicit fetch provider id. Omitted = auto-select when exactly one usable. */
  readonly fetchProvider?: string
}
```

来源：[`packages/web/web/src/index.ts`](../packages/web/web/src/index.ts)

<a id="aevenweb-app"></a>

## `@aeven/web-app`

需要：`webServer`

```ts config-catalog
/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL line on activation; a non-interactive layer can turn it off. */
  printUrl: boolean
  /**
   * Mount `@aeven/web-app/surface`, the model-visible surface context (the `app:web-surface` prompt
   * section, the `app:web-url` runtime context, and the `AVN_WEB_URL` bash variable). A one-shot non-interactive
   * layer can turn it off when its user is not in the GUI, so the
   * orientation text would be false.
   */
  surfaceContext: boolean
  /**
   * Add the developer orientation to the surface context: the harness source
   * checkout (`harness:source`), the client rebuild and reload rules, and the
   * replacement-server rule. Only a deployment whose user develops Aeven from
   * this checkout turns it on; for anyone else the text is false and off-topic.
   * Ignored while {@link Config.surfaceContext} is off.
   */
  developerContext: boolean
  /** Explicit `--trusted-host` authorities from this invocation. */
  trustedHosts: string[]
}
```

来源：[`packages/bundle/web-app/src/index.ts`](../packages/bundle/web-app/src/index.ts)

<a id="aevenweb-fetch-http"></a>

## `@aeven/web-fetch-http`

需要：`web`

```ts config-catalog
/** Plugin config: the provider's transport and size limits plus its `User-Agent` (all defaulted). */
export interface Config {
  /** Maximum response body size in bytes. */
  maxResponseBytes?: number
  /** Maximum document (PDF, Office) size in bytes; a larger document is refused whole. */
  maxDocumentBytes?: number
  /** Maximum decoded body length in characters. */
  maxBodyChars?: number
  /** Default fetch timeout in milliseconds, within Node's timer range. */
  timeoutMs?: number
  /** Maximum number of same-origin redirect hops to follow. */
  maxRedirects?: number
  /** `User-Agent` header sent on every request. */
  userAgent?: string
}
```

来源：[`packages/web/web-fetch-http/src/index.ts`](../packages/web/web-fetch-http/src/index.ts)

<a id="aevenweb-search-deepseek"></a>

## `@aeven/web-search-deepseek`

需要：`web`

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Literal DeepSeek API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey?: string
  /** Credential reference resolved for each search; defaults to `DEEPSEEK_API_KEY`. */
  apiKeyEnv?: string
  /** Anthropic-compatible endpoint base; `/messages` is appended. */
  baseURL?: string
  /** Anthropic-format model name. Defaults to `deepseek-v4-flash`. */
  model?: string
  /** `anthropic-version` header value. Defaults to `2023-06-01`. */
  apiVersion?: string
  /** Upper bound on generated tokens for the Messages request. Defaults to 4096. */
  maxTokens?: number
  /** Maximum `web_search` server-tool uses per request. Defaults to 5. */
  maxUses?: number
  /** Platform named in search errors, such as the gateway that serves the endpoint. Defaults to `DeepSeek`. */
  providerName?: string
}
```

来源：[`packages/web/web-search-deepseek/src/index.ts`](../packages/web/web-search-deepseek/src/index.ts)

<a id="aevenweb-search-exa"></a>

## `@aeven/web-search-exa`

需要：`web`

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Exa API key. Falls back to `$EXA_API_KEY`. Empty → provider unavailable. */
  apiKey?: string
  /** Endpoint base; `/search` is appended. Defaults to the public API. */
  baseURL?: string
  /** Retrieval mode sent as Exa's `type`. Defaults to `auto`. */
  searchType?: 'auto' | 'keyword' | 'neural'
  /** Default result count when a request carries no `maxResults`. Omitted = none. */
  numResults?: number
  /** Highlight sentences requested per result. Defaults to 1. */
  highlightsPerResult?: number
}
```

来源：[`packages/web/web-search-exa/src/index.ts`](../packages/web/web-search-exa/src/index.ts)

<a id="aevenweb-search-perplexity"></a>

## `@aeven/web-search-perplexity`

需要：`web`

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Perplexity API key. Falls back to `$PERPLEXITY_API_KEY`. Empty → unavailable. */
  apiKey?: string
  /** Endpoint base; `/chat/completions` is appended. Defaults to the public API. */
  baseURL?: string
  /** Search model name. Defaults to `sonar`. */
  model?: string
  /** Upper bound on generated answer tokens. Defaults to 1024. */
  maxTokens?: number
  /** Recency window sent as `search_recency_filter`. Omitted = no filter. */
  searchRecency?: 'day' | 'week' | 'month' | 'year'
}
```

来源：[`packages/web/web-search-perplexity/src/index.ts`](../packages/web/web-search-perplexity/src/index.ts)

<a id="aevenwebhook-github"></a>

## `@aeven/webhook-github`

需要：`webServer` · `webhookRuntime` · `credentials`

```ts config-catalog
/** Required GitHub ingress configuration. */
export interface Config {
  /** Adapter instance name carried to rules. */
  readonly source: string
  /** Exact absolute route path. */
  readonly path: string
  /** Credential reference containing the shared webhook secret. */
  readonly secretEnv: string
  /** Positive raw body ceiling in bytes. */
  readonly maxBodyBytes: number
}
```

来源：[`packages/webhook/webhook-github/src/index.ts`](../packages/webhook/webhook-github/src/index.ts)

<a id="aevenworkflow-worker-thread"></a>

## `@aeven/workflow-worker-thread`

需要：`subagents`

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /** The `ctx.subagents` provider children run on (default `spawn`). */
  provider?: string
  /** Concurrent `agent()` ceiling; `0` (the default) auto-resolves to `min(16, max(1, cores - 2))`. */
  maxConcurrentAgents?: number
  /** Total `agent()` calls one run may start — the runaway-loop backstop (default 1000). */
  maxTotalAgents?: number
  /** Items accepted by a single `parallel()`/`pipeline()` call (default 4096). */
  maxItemsPerCall?: number
  /** vm timeout for the script's initial synchronous slice, inside the worker (default 5000 ms). */
  syncTimeoutMs?: number
  /**
   * How long after a cancellation an unsettled script may keep running before
   * the run force-settles `cancelled` and its worker is TERMINATED (default
   * 5000 ms); also bounds `dispose()`.
   */
  disposeGraceMs?: number
}
```

来源：[`packages/workflow/workflow-worker-thread/src/index.ts`](../packages/workflow/workflow-worker-thread/src/index.ts)

<a id="aevenworking-directory"></a>

## `@aeven/working-directory`

需要：`sessionProjections`

```ts config-catalog
/** Working-directory resolution configuration. */
export interface Config {
  /**
   * Whether this Host gives sessions a folder of its own. A Host that serves the
   * accounts of different people sets `false`: a conversation another device
   * recorded in a folder continues here without a working directory instead of
   * waiting for a folder this Host never offers. With `true`, a session that
   * records no directory, or that sits in a workspace without a folder, works
   * in the account folder a `working-directory/account-folder` listener names,
   * when one does. Defaults to `true`.
   */
  readonly folders?: boolean
  /**
   * With `folders: false`, the absolute directory under which this Host gives
   * each account's sessions a folder it creates and manages itself, never one
   * a person chooses: `<managedRoot>/<owner>/.aeven-projects/<workspace id>`
   * for a session filed in a folder workspace, `<managedRoot>/<owner>/chats`
   * otherwise. A session without an owner, or whose owner or workspace id is
   * not a plain path segment, gets no folder. Omitted, sessions without a
   * folder of their own stay without one.
   */
  readonly managedRoot?: string
}
```

来源：[`packages/session/working-directory/src/index.ts`](../packages/session/working-directory/src/index.ts)

<a id="aevenworkspace"></a>

## `@aeven/workspace`

需要：`storageDomain` · `sessionPersistence`

```ts config-catalog
/** Plugin configuration for the registry. */
export interface Config {
  /** Whether a registry without a built-in workspace seeds one at startup (default: true). */
  seedDefaultWorkspace?: boolean
  /** Display title given to a newly seeded workspace (default: `Chats`). */
  defaultWorkspaceTitle?: string
  /**
   * Whether a workspace another device published without a directory is one this Host continues as its own
   * (default: false). Off, it stays the other device's, as every received workspace does.
   */
  pathlessWorkspaces?: boolean
  /**
   * The absolute directory under which a Host serving many accounts gives every workspace an account owns a folder:
   * one created by title, and one received or kept here without a folder, is bound to
   * `<managedRoot>/<owner>/.aeven-projects/<workspace id>`. Omitted, such a workspace stays without a folder.
   */
  managedRoot?: string
  /** Days a session or workspace stays in the Trash before it is deleted for good (default: 14). */
  trashDays?: number
  /** Milliseconds between two checks for Trash items whose days ran out (default: one hour). */
  trashSweepMs?: number
}
```

来源：[`packages/workspace/workspace/src/index.ts`](../packages/workspace/workspace/src/index.ts)

<a id="aevenworkspace-file-sync"></a>

## `@aeven/workspace-file-sync`

需要：`fileSync` · `workspaceRegistry` · `sync`

```ts config-catalog
/** Consumer configuration. */
export interface Config {
  /** Directory a workspace from another device lands in when its location hint names no free directory here. */
  root: string
  /** Share of the disk, from 0 to 1, a download must leave free. */
  minFreeDiskRatio: number
  /** The most free space, in bytes, `minFreeDiskRatio` asks a download to leave, however large the disk. */
  maxFreeDiskBytes: number
  /** Directory holding one marker per folder this device has held completely. */
  completeDirectory: string
  /** Longest a read waits for a file that is still arriving from another device. */
  readWaitMs: number
  /**
   * Longest a read waits for the newer version of a file that is here, and a command that reads the whole tree for the
   * changes of a folder whose first download finished before.
   */
  staleWaitMs: number
  /** Interval between checks for a file a read waits for. */
  readPollMs: number
  /**
   * Longest the first tool call of a turn, or a publish of a conversation's app, waits for the files the conversation's
   * last turn on another device left.
   */
  turnWaitMs: number
  /** Most conversations whose last turn's files an account or a shared project lists. */
  turnsKept: number
  /**
   * How long a workspace in the Aeven folder that an earlier version shared as a folder of its own must be current with
   * a connected device before only the Aeven folder carries it, in milliseconds.
   */
  carryAfterMs: number
  /** Delay that gathers the files the agent touched into one targeted scan. */
  scanDelayMs: number
  /** Longest a command that reads the whole tree waits for a workspace's first download to finish. */
  gateWaitMs: number
  /** Size above which a first download waits while this computer runs on battery. */
  batteryDeferBytes: number
  /** Interval between checks of whether this computer runs on battery. */
  powerPollMs: number
  /** Shortest interval between two listings of one folder's conflicting versions. */
  conflictScanMs: number
  /** Largest file, in bytes, whose two versions are shown as text. */
  conflictTextMaxBytes: number
  /** Most conflicting files whose two versions are read at once for the compare view. */
  conflictReadConcurrency: number
  /** Grace a stopped command that resolves a conflict gets before it is killed. */
  stopGraceMs: number
  /**
   * For a Host serving many accounts, the absolute directory holding each account's managed folder: every folder
   * workspace of the account then lands in `<managedRoot>/<owner>/.aeven-projects/<workspace id>` unasked, and
   * conflicts show no file text and are resolved by a command in the account's jail, which needs the `sandbox` and
   * `subprocess` capabilities. Omitted, workspaces land under `root`.
   */
  managedRoot?: string
}
```

来源：[`packages/workspace/workspace-file-sync/src/index.ts`](../packages/workspace/workspace-file-sync/src/index.ts)

<a id="aevenworkspace-git-sync"></a>

## `@aeven/workspace-git-sync`

需要：`workspaceRegistry` · `sync` · `subprocess`

```ts config-catalog
/** Consumer configuration. */
export interface Config {
  /** Directory a repository from another device lands in when its location hint names no free directory here. */
  root: string
  /** Share of the disk, from 0 to 1, a download must leave free. */
  minFreeDiskRatio: number
  /** The most free space, in bytes, `minFreeDiskRatio` asks a download to leave, however large the disk. */
  maxFreeDiskBytes: number
  /** Interval between checks for a finished Git install. */
  gitInstallPollMs: number
  /** Longest wait for a Git install the user may have to confirm. */
  gitInstallTimeoutMs: number
  /** Longest an ordinary Git command runs. */
  commandTimeoutMs: number
  /** Longest a Git command is tried again while another program, such as an editor, holds a work tree's index lock. */
  lockWaitMs: number
  /** Longest a clone, LFS fetch, or bundle runs. */
  transferTimeoutMs: number
  /** Grace a stopped Git command gets before it is killed. */
  stopGraceMs: number
  /** Largest output of one Git command; a command whose standard output is larger fails rather than return part of it. */
  outputMaxBytes: number
  /** Directories whose subdirectories may hold an existing checkout. */
  discoveryRoots: string[]
  /** Levels of subdirectories under each discovery root that are searched. */
  discoveryDepth: number
  /** Longest one search for an existing checkout reads. */
  discoveryTimeoutMs: number
  /** How long the list of directories under the discovery roots is reused. */
  discoveryCacheMs: number
  /** Directories one search reads at once. */
  discoveryConcurrency: number
  /** Which files Git ignores travel as environment files. */
  envFiles: {
    /** File-name patterns that travel, with `*` and `?` wildcards. */
    patterns: string[]
    /** File-name patterns that never travel, such as templates. */
    exclude: string[]
    /** Largest environment file, in bytes, that travels. */
    maxBytes: number
    /** Most environment files one workspace carries. */
    maxFiles: number
    /** Largest total, in bytes, of one workspace's environment files, which travel in one account document. */
    maxTotalBytes: number
  }
  /** Interval between passes that publish changed environment files and retry repositories not yet received. */
  passIntervalMs: number
  /** Wait after the Host starts before the first pass; passes requested sooner run once when it ends. */
  startDelayMs: number
  /** Shortest wait before trying again to get a repository that could not be cloned or copied. */
  retryMs: number
  /** Longest a copy request waits for a device that holds the repository to take it. */
  copyAnswerMs: number
  /** Longest a copy from another device may take. */
  copyTimeoutMs: number
  /** Lifetime of the lease that picks one device to serve a copy. */
  copyLeaseMs: number
  /** Directory copies and checkpoints travel through. */
  transferRoot: string
  /** Largest checkpoint of uncommitted work, in bytes, that travels to other devices. */
  checkpointMaxBytes: number
  /** Untracked files a checkpoint reads the size of at once. */
  checkpointFileConcurrency: number
  /**
   * Folder names whose untracked files no checkpoint lists or carries, wherever they lie in the work tree, such as the
   * tool caches a jailed command writes into the work tree it has as `HOME`.
   */
  checkpointSkip: string[]
  /** Delay after a turn before its uncommitted work is checkpointed. */
  checkpointDebounceMs: number
  /** Longest a turn waits for another device's checkpoint before it runs without it. */
  handoffWaitMs: number
  /**
   * Longest that wait goes on while the checkpoint's transfer folder reports no change. A transfer under way keeps
   * changing the folder's status, so this bounds only a wait for a checkpoint the other device is not sending.
   */
  handoffStallMs: number
  /** File recording which checkpoint each workspace last applied on this device. */
  checkpointStateFile: string
  /** Size above which a first clone or copy waits while this computer runs on battery. */
  batteryDeferBytes: number
  /** Interval between checks of whether this computer runs on battery. */
  powerPollMs: number
  /** Install a received repository's dependencies from its lockfile when the toolchain is on `PATH`. */
  prepareDependencies: boolean
  /** Longest a dependency install runs. */
  prepareTimeoutMs: number
  /**
   * For a Host serving many accounts, the absolute directory holding each account's managed folder. Every repository
   * workspace of the account then lands in `<managedRoot>/<owner>/.aeven-projects/<workspace id>` without being asked
   * for, so its files are here while the account's other devices are off, and every Git command and every copy into
   * or out of a work tree runs in the account's jail through the sandbox capability, which must be composed. Omitted,
   * repositories land under `root` as on a person's own computer.
   */
  managedRoot?: string
}
```

来源：[`packages/workspace/workspace-git-sync/src/index.ts`](../packages/workspace/workspace-git-sync/src/index.ts)

<a id="aevenworktrees"></a>

## `@aeven/worktrees`

需要：`subprocess` · `workingDirectory` · `sessionProjections`

```ts config-catalog
/** Deployment choices for where checkouts live, how branches are named, and how checkouts are prepared. */
export interface Config {
  /** Absolute directory that holds the checkouts, one subdirectory per repository. */
  directory: string
  /** Prefix every created branch carries, e.g. `avn/`. */
  branchPrefix: string
  /** Grace period in milliseconds for a git or setup child process to exit after termination. */
  graceMs: number
  /** Whether every delegated in-process child agent works in its own checkout. */
  isolateSubagents: boolean
  /** Dependency setup for a new checkout; the first entry whose `when` file exists runs. */
  setup: SetupEntry[]
  /** Milliseconds a setup command may run before it is terminated. */
  setupTimeoutMs: number
}

/** One dependency-setup command, run in a new checkout that contains its marker file. */
export interface SetupEntry {
  /** File at the checkout root that selects this entry, e.g. `pnpm-lock.yaml`. */
  when: string
  /** Command and arguments, run without a shell in the checkout. */
  argv: string[]
}
```

来源：[`packages/session/worktrees/src/index.ts`](../packages/session/worktrees/src/index.ts)

## Loadable plugins with no config

These load from a `cordis.yml` entry with no `config:` block; they declare no configuration API.

- `@aeven/acp-app` — requires `cmdlineArgs` ([`packages/bundle/acp-app/src/index.ts`](../packages/bundle/acp-app/src/index.ts))
- `@aeven/agent` ([`packages/core/agent/src/index.ts`](../packages/core/agent/src/index.ts))
- `@aeven/api-remotes` — requires `typertGateway` ([`packages/api/remotes/src/index.ts`](../packages/api/remotes/src/index.ts))
- `@aeven/authorization` — requires `credentials` ([`packages/credentials/authorization/src/index.ts`](../packages/credentials/authorization/src/index.ts))
- `@aeven/client-locale` ([`packages/client/locale/src/index.ts`](../packages/client/locale/src/index.ts))
- `@aeven/client-ui-account-aeven` ([`packages/client/ui-account-aeven/src/index.ts`](../packages/client/ui-account-aeven/src/index.ts))
- `@aeven/client-ui-approval` ([`packages/client/ui-approval/src/index.ts`](../packages/client/ui-approval/src/index.ts))
- `@aeven/client-ui-artifacts` ([`packages/client/ui-artifacts/src/index.ts`](../packages/client/ui-artifacts/src/index.ts))
- `@aeven/client-ui-attachment` ([`packages/client/ui-attachment/src/index.ts`](../packages/client/ui-attachment/src/index.ts))
- `@aeven/client-ui-automations` ([`packages/client/ui-automations/src/index.ts`](../packages/client/ui-automations/src/index.ts))
- `@aeven/client-ui-brand-official` ([`packages/client/ui-brand-official/src/index.ts`](../packages/client/ui-brand-official/src/index.ts))
- `@aeven/client-ui-chat` ([`packages/client/ui-chat/src/index.ts`](../packages/client/ui-chat/src/index.ts))
- `@aeven/client-ui-commands` ([`packages/client/ui-commands/src/index.ts`](../packages/client/ui-commands/src/index.ts))
- `@aeven/client-ui-conversation` ([`packages/client/ui-conversation/src/index.ts`](../packages/client/ui-conversation/src/index.ts))
- `@aeven/client-ui-cordis` ([`packages/extensions/ui-cordis/src/index.ts`](../packages/extensions/ui-cordis/src/index.ts))
- `@aeven/client-ui-deliverables` — requires `systemPrompt` ([`packages/client/ui-deliverables/src/index.ts`](../packages/client/ui-deliverables/src/index.ts))
- `@aeven/client-ui-desktop-handoff` ([`packages/client/ui-desktop-handoff/src/index.ts`](../packages/client/ui-desktop-handoff/src/index.ts))
- `@aeven/client-ui-directory-picker-browse` ([`packages/client/ui-directory-picker-browse/src/index.ts`](../packages/client/ui-directory-picker-browse/src/index.ts))
- `@aeven/client-ui-directory-picker-native` ([`packages/client/ui-directory-picker-native/src/index.ts`](../packages/client/ui-directory-picker-native/src/index.ts))
- `@aeven/client-ui-goal` ([`packages/client/ui-goal/src/index.ts`](../packages/client/ui-goal/src/index.ts))
- `@aeven/client-ui-input-trigger` ([`packages/client/ui-input-trigger/src/index.ts`](../packages/client/ui-input-trigger/src/index.ts))
- `@aeven/client-ui-jobs` ([`packages/client/ui-jobs/src/index.ts`](../packages/client/ui-jobs/src/index.ts))
- `@aeven/client-ui-layout` ([`packages/client/ui-layout/src/index.ts`](../packages/client/ui-layout/src/index.ts))
- `@aeven/client-ui-location` ([`packages/client/ui-location/src/index.ts`](../packages/client/ui-location/src/index.ts))
- `@aeven/client-ui-message-feedback` ([`packages/client/ui-message-feedback/src/index.ts`](../packages/client/ui-message-feedback/src/index.ts))
- `@aeven/client-ui-message-share` ([`packages/client/ui-message-share/src/index.ts`](../packages/client/ui-message-share/src/index.ts))
- `@aeven/client-ui-model-selection` ([`packages/client/ui-model-selection/src/index.ts`](../packages/client/ui-model-selection/src/index.ts))
- `@aeven/client-ui-permission-presets` ([`packages/client/ui-permission-presets/src/index.ts`](../packages/client/ui-permission-presets/src/index.ts))
- `@aeven/client-ui-plan` ([`packages/client/ui-plan/src/index.ts`](../packages/client/ui-plan/src/index.ts))
- `@aeven/client-ui-push` ([`packages/client/ui-push/src/index.ts`](../packages/client/ui-push/src/index.ts))
- `@aeven/client-ui-reference` ([`packages/client/ui-reference/src/index.ts`](../packages/client/ui-reference/src/index.ts))
- `@aeven/client-ui-renderer` ([`packages/client/ui-renderer/src/index.ts`](../packages/client/ui-renderer/src/index.ts))
- `@aeven/client-ui-safety` ([`packages/client/ui-safety/src/index.ts`](../packages/client/ui-safety/src/index.ts))
- `@aeven/client-ui-session` ([`packages/client/ui-session/src/index.ts`](../packages/client/ui-session/src/index.ts))
- `@aeven/client-ui-settings` ([`packages/client/ui-settings/src/index.ts`](../packages/client/ui-settings/src/index.ts))
- `@aeven/client-ui-settings-general` ([`packages/client/ui-settings-general/src/index.ts`](../packages/client/ui-settings-general/src/index.ts))
- `@aeven/client-ui-settings-integrations` ([`packages/client/ui-settings-integrations/src/index.ts`](../packages/client/ui-settings-integrations/src/index.ts))
- `@aeven/client-ui-settings-memory` ([`packages/client/ui-settings-memory/src/index.ts`](../packages/client/ui-settings-memory/src/index.ts))
- `@aeven/client-ui-settings-models` ([`packages/client/ui-settings-models/src/index.ts`](../packages/client/ui-settings-models/src/index.ts))
- `@aeven/client-ui-settings-personalization` ([`packages/client/ui-settings-personalization/src/index.ts`](../packages/client/ui-settings-personalization/src/index.ts))
- `@aeven/client-ui-settings-plugin-inventory` ([`packages/client/ui-settings-plugin-inventory/src/index.ts`](../packages/client/ui-settings-plugin-inventory/src/index.ts))
- `@aeven/client-ui-settings-plugins` ([`packages/client/ui-settings-plugins/src/index.ts`](../packages/client/ui-settings-plugins/src/index.ts))
- `@aeven/client-ui-settings-sync` ([`packages/client/ui-settings-sync/src/index.ts`](../packages/client/ui-settings-sync/src/index.ts))
- `@aeven/client-ui-sidebar` ([`packages/client/ui-sidebar/src/index.ts`](../packages/client/ui-sidebar/src/index.ts))
- `@aeven/client-ui-sidebar-browser` ([`packages/client/ui-sidebar-browser/src/index.ts`](../packages/client/ui-sidebar-browser/src/index.ts))
- `@aeven/client-ui-sidebar-device` ([`packages/client/ui-sidebar-device/src/index.ts`](../packages/client/ui-sidebar-device/src/index.ts))
- `@aeven/client-ui-sidebar-files` ([`packages/client/ui-sidebar-files/src/index.ts`](../packages/client/ui-sidebar-files/src/index.ts))
- `@aeven/client-ui-sidebar-meeting` ([`packages/client/ui-sidebar-meeting/src/index.ts`](../packages/client/ui-sidebar-meeting/src/index.ts))
- `@aeven/client-ui-sidebar-right` ([`packages/client/ui-sidebar-right/src/index.ts`](../packages/client/ui-sidebar-right/src/index.ts))
- `@aeven/client-ui-sidebar-select` ([`packages/client/ui-sidebar-select/src/index.ts`](../packages/client/ui-sidebar-select/src/index.ts))
- `@aeven/client-ui-sidebar-terminal` ([`packages/client/ui-sidebar-terminal/src/index.ts`](../packages/client/ui-sidebar-terminal/src/index.ts))
- `@aeven/client-ui-skill` ([`packages/client/ui-skill/src/index.ts`](../packages/client/ui-skill/src/index.ts))
- `@aeven/client-ui-subagent` ([`packages/client/ui-subagent/src/index.ts`](../packages/client/ui-subagent/src/index.ts))
- `@aeven/client-ui-theme` ([`packages/client/ui-theme/src/index.ts`](../packages/client/ui-theme/src/index.ts))
- `@aeven/client-ui-tool` ([`packages/client/ui-tool/src/index.ts`](../packages/client/ui-tool/src/index.ts))
- `@aeven/client-ui-trajectory` ([`packages/client/ui-trajectory/src/index.ts`](../packages/client/ui-trajectory/src/index.ts))
- `@aeven/client-ui-tts` ([`packages/client/ui-tts/src/index.ts`](../packages/client/ui-tts/src/index.ts))
- `@aeven/client-ui-update` ([`packages/client/ui-update/src/index.ts`](../packages/client/ui-update/src/index.ts))
- `@aeven/client-ui-user-questions` ([`packages/client/ui-user-questions/src/index.ts`](../packages/client/ui-user-questions/src/index.ts))
- `@aeven/client-ui-voice-input` ([`packages/client/ui-voice-input/src/index.ts`](../packages/client/ui-voice-input/src/index.ts))
- `@aeven/client-ui-workflow-run` ([`packages/client/ui-workflow-run/src/index.ts`](../packages/client/ui-workflow-run/src/index.ts))
- `@aeven/client-ui-workspace` ([`packages/client/ui-workspace/src/index.ts`](../packages/client/ui-workspace/src/index.ts))
- `@aeven/client-ui-workspace-name` ([`packages/client/ui-workspace-name/src/index.ts`](../packages/client/ui-workspace-name/src/index.ts))
- `@aeven/command-compact` — requires `commands` · `compaction` ([`packages/compaction/command-compact/src/index.ts`](../packages/compaction/command-compact/src/index.ts))
- `@aeven/command-feedback` — requires `commands` ([`packages/feedback/command-feedback/src/index.ts`](../packages/feedback/command-feedback/src/index.ts))
- `@aeven/command-goal` — requires `commands` · `goals` ([`packages/goal/command-goal/src/index.ts`](../packages/goal/command-goal/src/index.ts))
- `@aeven/commands` ([`packages/interaction/commands/src/index.ts`](../packages/interaction/commands/src/index.ts))
- `@aeven/computer-use` ([`packages/computer-use/computer-use/src/index.ts`](../packages/computer-use/computer-use/src/index.ts))
- `@aeven/cordis-client-runner` ([`packages/extensions/cordis-client-runner/src/index.ts`](../packages/extensions/cordis-client-runner/src/index.ts))
- `@aeven/deepseek-llm-api-extensions` ([`packages/llm/deepseek-llm-api-extensions/src/index.ts`](../packages/llm/deepseek-llm-api-extensions/src/index.ts))
- `@aeven/fs-e2b` — requires `e2b` ([`packages/e2b/fs-e2b/src/index.ts`](../packages/e2b/fs-e2b/src/index.ts))
- `@aeven/fs-observation-policy` ([`packages/fs/fs-observation-policy/src/index.ts`](../packages/fs/fs-observation-policy/src/index.ts))
- `@aeven/goal-round-driver` — requires `agents` · `goals` · `sessions` ([`packages/goal/goal-round-driver/src/index.ts`](../packages/goal/goal-round-driver/src/index.ts))
- `@aeven/host-directory-picker-auto` — requires `webServer` · `loader` ([`packages/host/directory-picker-auto/src/index.ts`](../packages/host/directory-picker-auto/src/index.ts))
- `@aeven/host-directory-picker-native` ([`packages/host/directory-picker-native/src/index.ts`](../packages/host/directory-picker-native/src/index.ts))
- `@aeven/host-plugin-inventory` — requires `loader` ([`packages/host/plugin-inventory/src/index.ts`](../packages/host/plugin-inventory/src/index.ts))
- `@aeven/identity-user` ([`packages/identity/user/src/index.ts`](../packages/identity/user/src/index.ts))
- `@aeven/llm` ([`packages/llm/llm/src/index.ts`](../packages/llm/llm/src/index.ts))
- `@aeven/lsp` ([`packages/lsp/lsp/src/index.ts`](../packages/lsp/lsp/src/index.ts))
- `@aeven/memory` ([`packages/memory/memory/src/index.ts`](../packages/memory/memory/src/index.ts))
- `@aeven/schedule` — requires `agents` · `sessions` · `tools` · `sessionPersistence` ([`packages/schedule/schedule/src/index.ts`](../packages/schedule/schedule/src/index.ts))
- `@aeven/session` ([`packages/core/session/src/index.ts`](../packages/core/session/src/index.ts))
- `@aeven/session-checkpoint-policy` — requires `llm` · `sessionPersistence` · `sessions` · `tools` ([`packages/session/session-checkpoint-policy/src/index.ts`](../packages/session/session-checkpoint-policy/src/index.ts))
- `@aeven/session-projection` ([`packages/session/session-projection/src/index.ts`](../packages/session/session-projection/src/index.ts))
- `@aeven/session-stats` — requires `sessionProjections` ([`packages/session/session-stats/src/index.ts`](../packages/session/session-stats/src/index.ts))
- `@aeven/session-turn-outline` — requires `sessionProjections` ([`packages/session/session-turn-outline/src/index.ts`](../packages/session/session-turn-outline/src/index.ts))
- `@aeven/settings-sync` — requires `sync` · `settings` ([`packages/settings/settings-sync/src/index.ts`](../packages/settings/settings-sync/src/index.ts))
- `@aeven/skill-badge` — requires `skills` ([`packages/skill/skill-badge/src/index.ts`](../packages/skill/skill-badge/src/index.ts))
- `@aeven/storage` ([`packages/storage/storage/src/index.ts`](../packages/storage/storage/src/index.ts))
- `@aeven/subprocess-local` ([`packages/subprocess/subprocess-local/src/index.ts`](../packages/subprocess/subprocess-local/src/index.ts))
- `@aeven/terminal` ([`packages/terminal/terminal/src/index.ts`](../packages/terminal/terminal/src/index.ts))
- `@aeven/tool-agent-team` — requires `agentTeams` · `tools` ([`packages/team/tool-agent-team/src/index.ts`](../packages/team/tool-agent-team/src/index.ts))
- `@aeven/tool-ask-user` — requires `tools` · `userQuestions` ([`packages/interaction/tool-ask-user/src/index.ts`](../packages/interaction/tool-ask-user/src/index.ts))
- `@aeven/tool-call-timeout-policy` — requires `tools` ([`packages/guard/timeout-policy/src/index.ts`](../packages/guard/timeout-policy/src/index.ts))
- `@aeven/tool-cordis` — requires `tools` · `systemPrompt` · `dynamicCordisRunner` · `cordisInspect` ([`packages/extensions/tool-cordis/src/index.ts`](../packages/extensions/tool-cordis/src/index.ts))
- `@aeven/tool-device` — requires `tools` ([`packages/device/tool-device/src/index.ts`](../packages/device/tool-device/src/index.ts))
- `@aeven/tool-read-aloud` — requires `tools` ([`packages/speech/tool-read-aloud/src/index.ts`](../packages/speech/tool-read-aloud/src/index.ts))
- `@aeven/tool-recordings` — requires `tools` ([`packages/speech/tool-recordings/src/index.ts`](../packages/speech/tool-recordings/src/index.ts))
- `@aeven/tool-subagent-control` — requires `tools` · `subagents` · `agents` ([`packages/subagent/tool-subagent-control/src/index.ts`](../packages/subagent/tool-subagent-control/src/index.ts))
- `@aeven/tool-vcs` — requires `tools` · `vcs` ([`packages/vcs/tool-vcs/src/index.ts`](../packages/vcs/tool-vcs/src/index.ts))
- `@aeven/tool-working-directory` — requires `tools` · `workingDirectory` ([`packages/session/tool-working-directory/src/index.ts`](../packages/session/tool-working-directory/src/index.ts))
- `@aeven/tool-worktrees` — requires `tools` · `worktrees` ([`packages/session/tool-worktrees/src/index.ts`](../packages/session/tool-worktrees/src/index.ts))
- `@aeven/user-questions` ([`packages/interaction/user-questions/src/index.ts`](../packages/interaction/user-questions/src/index.ts))
- `@aeven/vcs` ([`packages/vcs/vcs/src/index.ts`](../packages/vcs/vcs/src/index.ts))
- `@aeven/webhook` — requires `agents` · `agentDefaultModel` · `agentPresets` · `permissionPresets` · `sessionTitle` · `workspaceRegistry` ([`packages/webhook/webhook/src/index.ts`](../packages/webhook/webhook/src/index.ts))

## Seam packages (not directly loadable)

Abstract service classes — a deployment loads a concrete implementation package instead ([capability seams](../.agents/notes/implemented/architecture/2026-06-13-capability-seams.zh.md)).

- `@aeven/attachment` — abstract `AttachmentStore` ([`packages/attachment/attachment/src/index.ts`](../packages/attachment/attachment/src/index.ts))
- `@aeven/code-runtime` — abstract `CodeRuntime` ([`packages/code-runtime/code-runtime/src/index.ts`](../packages/code-runtime/code-runtime/src/index.ts))
- `@aeven/compaction` — abstract `CompactionEngine` ([`packages/compaction/compaction/src/index.ts`](../packages/compaction/compaction/src/index.ts))
- `@aeven/credentials` — abstract `CredentialProvider` ([`packages/credentials/credentials/src/index.ts`](../packages/credentials/credentials/src/index.ts))
- `@aeven/file-reference` — abstract `FileReferenceService` ([`packages/context/file-reference/src/index.ts`](../packages/context/file-reference/src/index.ts))
- `@aeven/file-sync` — abstract `FileSync` ([`packages/sync/file-sync/src/index.ts`](../packages/sync/file-sync/src/index.ts))
- `@aeven/fs` — abstract `FileSystem` ([`packages/fs/fs/src/index.ts`](../packages/fs/fs/src/index.ts))
- `@aeven/host-directory-picker` — abstract `DirectoryPicker` ([`packages/host/directory-picker/src/index.ts`](../packages/host/directory-picker/src/index.ts))
- `@aeven/jobs` — abstract `JobRegistry` ([`packages/jobs/jobs/src/index.ts`](../packages/jobs/jobs/src/index.ts))
- `@aeven/sandbox` — abstract `SandboxProvider` ([`packages/sandbox/sandbox/src/index.ts`](../packages/sandbox/sandbox/src/index.ts))
- `@aeven/session-handoff` — abstract `SessionHandoff` ([`packages/session/session-handoff/src/index.ts`](../packages/session/session-handoff/src/index.ts))
- `@aeven/session-persistence` — abstract `SessionPersistence` ([`packages/session/session-persistence/src/index.ts`](../packages/session/session-persistence/src/index.ts))
- `@aeven/session-query` — abstract `SessionQueryEngine` ([`packages/session-query/session-query/src/index.ts`](../packages/session-query/session-query/src/index.ts))
- `@aeven/settings` — abstract `SettingsProvider` ([`packages/settings/settings/src/index.ts`](../packages/settings/settings/src/index.ts))
- `@aeven/shell` — abstract `ShellExecutor` ([`packages/shell/shell/src/index.ts`](../packages/shell/shell/src/index.ts))
- `@aeven/spill` — abstract `SpillStore` ([`packages/spill/spill/src/index.ts`](../packages/spill/spill/src/index.ts))
- `@aeven/subprocess` — abstract `SubprocessRuntime` ([`packages/subprocess/subprocess/src/index.ts`](../packages/subprocess/subprocess/src/index.ts))
- `@aeven/sync` — abstract `Sync` ([`packages/sync/sync/src/index.ts`](../packages/sync/sync/src/index.ts))
- `@aeven/workflow` — abstract `WorkflowEngine` ([`packages/workflow/workflow/src/index.ts`](../packages/workflow/workflow/src/index.ts))

## Library packages (no plugin entry)

Imported as libraries by other packages; a `cordis.yml` cannot load them.

- `@aeven/agent-loop-testkit` ([`packages/test-support/agent-loop-testkit/src/index.ts`](../packages/test-support/agent-loop-testkit/src/index.ts))
- `@aeven/app-boot` ([`packages/boot/app-boot/src/index.ts`](../packages/boot/app-boot/src/index.ts))
- `@aeven/atomic-write` ([`packages/util/atomic-write/src/index.ts`](../packages/util/atomic-write/src/index.ts))
- `@aeven/base` ([`packages/bundle/base/src/index.ts`](../packages/bundle/base/src/index.ts))
- `@aeven/brand` ([`packages/util/brand/src/index.ts`](../packages/util/brand/src/index.ts))
- `@aeven/brand-page` ([`packages/util/brand-page/src/index.ts`](../packages/util/brand-page/src/index.ts))
- `@aeven/browser-engine` ([`packages/web/browser-engine/src/index.ts`](../packages/web/browser-engine/src/index.ts))
- `@aeven/client-hypermarkdown` ([`packages/client/hypermarkdown/src/index.ts`](../packages/client/hypermarkdown/src/index.ts))
- `@aeven/client-store` ([`packages/client/store/src/index.ts`](../packages/client/store/src/index.ts))
- `@aeven/client-test-runtime` ([`packages/test-support/client-runtime/src/index.ts`](../packages/test-support/client-runtime/src/index.ts))
- `@aeven/client-ui-auth-aeven` ([`packages/client/ui-auth-aeven/src/index.ts`](../packages/client/ui-auth-aeven/src/index.ts))
- `@aeven/client-ui-primitives` ([`packages/client/ui-primitives/src/index.ts`](../packages/client/ui-primitives/src/index.ts))
- `@aeven/client-ui-slots` ([`packages/client/ui-slots/src/index.ts`](../packages/client/ui-slots/src/index.ts))
- `@aeven/client-web` ([`packages/client/web/src/index.ts`](../packages/client/web/src/index.ts))
- `@aeven/cmdline` ([`packages/boot/cmdline/src/index.ts`](../packages/boot/cmdline/src/index.ts))
- `@aeven/computer-use-benchmark` ([`packages/computer-use/computer-use-benchmark/src/index.ts`](../packages/computer-use/computer-use-benchmark/src/index.ts))
- `@aeven/computer-use-desktop` ([`packages/computer-use/computer-use-desktop/src/index.ts`](../packages/computer-use/computer-use-desktop/src/index.ts))
- `@aeven/computer-use-executor` ([`packages/computer-use/computer-use-executor/src/index.ts`](../packages/computer-use/computer-use-executor/src/index.ts))
- `@aeven/computer-use-formats` ([`packages/computer-use/computer-use-formats/src/index.ts`](../packages/computer-use/computer-use-formats/src/index.ts))
- `@aeven/computer-use-layout` ([`packages/computer-use/computer-use-layout/src/index.ts`](../packages/computer-use/computer-use-layout/src/index.ts))
- `@aeven/computer-use-macos` ([`packages/computer-use/computer-use-macos/src/index.ts`](../packages/computer-use/computer-use-macos/src/index.ts))
- `@aeven/computer-use-macos-apple-events` ([`packages/computer-use/computer-use-macos-apple-events/src/index.ts`](../packages/computer-use/computer-use-macos-apple-events/src/index.ts))
- `@aeven/computer-use-router` ([`packages/computer-use/computer-use-router/src/index.ts`](../packages/computer-use/computer-use-router/src/index.ts))
- `@aeven/computer-use-session` ([`packages/computer-use/computer-use-session/src/index.ts`](../packages/computer-use/computer-use-session/src/index.ts))
- `@aeven/computer-use-tasks` ([`packages/computer-use/computer-use-tasks/src/index.ts`](../packages/computer-use/computer-use-tasks/src/index.ts))
- `@aeven/computer-use-windows` ([`packages/computer-use/computer-use-windows/src/index.ts`](../packages/computer-use/computer-use-windows/src/index.ts))
- `@aeven/computer-use-windows-com` ([`packages/computer-use/computer-use-windows-com/src/index.ts`](../packages/computer-use/computer-use-windows-com/src/index.ts))
- `@aeven/concurrency` ([`packages/util/concurrency/src/index.ts`](../packages/util/concurrency/src/index.ts))
- `@aeven/deque` ([`packages/util/deque/src/index.ts`](../packages/util/deque/src/index.ts))
- `@aeven/experimental-browser-overlay` ([`packages/experimental/browser-overlay/src/index.ts`](../packages/experimental/browser-overlay/src/index.ts))
- `@aeven/experimental-webworker-packer` ([`packages/experimental/webworker-packer/src/index.ts`](../packages/experimental/webworker-packer/src/index.ts))
- `@aeven/experimental-webworker-runtime` ([`packages/experimental/webworker-runtime/src/index.ts`](../packages/experimental/webworker-runtime/src/index.ts))
- `@aeven/git-executable` ([`packages/util/git-executable/src/index.ts`](../packages/util/git-executable/src/index.ts))
- `@aeven/home-paths` ([`packages/util/home-paths/src/index.ts`](../packages/util/home-paths/src/index.ts))
- `@aeven/hook-protocol` ([`packages/hooks/hook-protocol/src/index.ts`](../packages/hooks/hook-protocol/src/index.ts))
- `@aeven/http-proxy` ([`packages/util/http-proxy/src/index.ts`](../packages/util/http-proxy/src/index.ts))
- `@aeven/launch-environment` ([`packages/util/launch-environment/src/index.ts`](../packages/util/launch-environment/src/index.ts))
- `@aeven/llm-mock-server` ([`packages/test-support/llm-mock-server/src/index.ts`](../packages/test-support/llm-mock-server/src/index.ts))
- `@aeven/loader-smoke` ([`packages/test-support/loader-smoke/src/index.ts`](../packages/test-support/loader-smoke/src/index.ts))
- `@aeven/native-command` ([`packages/util/native-command/src/index.ts`](../packages/util/native-command/src/index.ts))
- `@aeven/npm-tarball` ([`packages/util/npm-tarball/src/index.ts`](../packages/util/npm-tarball/src/index.ts))
- `@aeven/output-retention` ([`packages/util/output-retention/src/index.ts`](../packages/util/output-retention/src/index.ts))
- `@aeven/sandbox-windows-acl` ([`packages/sandbox/sandbox-windows-acl/src/index.ts`](../packages/sandbox/sandbox-windows-acl/src/index.ts))
- `@aeven/scope` ([`packages/core/scope/src/index.ts`](../packages/core/scope/src/index.ts))
- `@aeven/sdk-client` ([`packages/sdk/client/src/index.ts`](../packages/sdk/client/src/index.ts))
- `@aeven/sdk-minimal` ([`packages/bundle/sdk-minimal/src/index.ts`](../packages/bundle/sdk-minimal/src/index.ts))
- `@aeven/sdk-protocol` ([`packages/sdk/protocol/src/index.ts`](../packages/sdk/protocol/src/index.ts))
- `@aeven/session-snapshot` ([`packages/test-support/session-snapshot/src/index.ts`](../packages/test-support/session-snapshot/src/index.ts))
- `@aeven/session-title-llm` ([`packages/session/session-title-llm/src/index.ts`](../packages/session/session-title-llm/src/index.ts))
- `@aeven/subagent-in-process-driver` ([`packages/subagent/subagent-in-process-driver/src/index.ts`](../packages/subagent/subagent-in-process-driver/src/index.ts))
- `@aeven/sync-vault` ([`packages/sync/sync-vault/src/index.ts`](../packages/sync/sync-vault/src/index.ts))
- `@aeven/timeout` ([`packages/util/timeout/src/index.ts`](../packages/util/timeout/src/index.ts))
- `@aeven/typert-generator` ([`packages/typert/generator/src/index.ts`](../packages/typert/generator/src/index.ts))
- `@aeven/typert-protocol` ([`packages/typert/protocol/src/index.ts`](../packages/typert/protocol/src/index.ts))
- `@aeven/typert-registry` ([`packages/typert/registry/src/index.ts`](../packages/typert/registry/src/index.ts))
- `@aeven/util-crypto` ([`packages/util/crypto/src/index.ts`](../packages/util/crypto/src/index.ts))
- `@aeven/util-time` ([`packages/util/time/src/index.ts`](../packages/util/time/src/index.ts))
- `@aeven/util-values` ([`packages/util/values/src/index.ts`](../packages/util/values/src/index.ts))
- `@aeven/util-workspace-path` ([`packages/util/workspace-path/src/index.ts`](../packages/util/workspace-path/src/index.ts))
- `@aeven/win32-process` ([`packages/subprocess/win32-process/src/index.ts`](../packages/subprocess/win32-process/src/index.ts))
