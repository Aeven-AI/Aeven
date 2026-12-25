# Process Sandbox

English | [中文](sandbox.zh.md)

The process-sandbox seam of [avn-sandbox](../../packages/sandbox/sandbox) wraps a same-world subprocess argv in a file-effect policy without coupling consumers to a platform runner. [avn-sandbox-local](../../packages/sandbox/sandbox-local) supplies Linux bwrap/Landlock, macOS Seatbelt, and the Windows ACL restricted-token backend; [avn-bash-sandbox](../../packages/shell/bash-sandbox) and [avn-pwsh-sandbox](../../packages/shell/pwsh-sandbox) consume it. Containers, microVMs, and remote execution are sibling implementations of whole capability seams, not providers of `ctx.sandbox`.

Source: [`packages/sandbox/sandbox/src/index.ts`](../../packages/sandbox/sandbox/src/index.ts)

## Modes and enforcement

`SandboxMode` governs filesystem effects only. `read-only` asks the backend to deny writes — the POSIX runners additionally grant the `/dev/null` sink their shells require, while the Windows ACL runner grants no explicit writable root and reports partial enforcement for its ambient ACL gaps; `workspace-write` permits writes under the workspace root and the backend's promised temp area; `danger-full-access` bypasses confinement. Network and process visibility are outside this vocabulary.

```ts type-equiv
/**
 * File-effect policy for confined processes. `read-only` permits only required
 * sinks such as `/dev/null`; `workspace-write` also permits the workspace and a
 * backend-defined temp area; `danger-full-access` bypasses confinement. Network
 * and process visibility are outside this vocabulary.
 */
type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
```

Only the first two modes can be sent to a provider. A `danger-full-access` consumer spawns its original argv and does not call `ctx.sandbox`.

```ts type-equiv
/** A confining (non-`danger-full-access`) mode — the modes a {@link SandboxPolicy} can carry. */
type ConfinedSandboxMode = Exclude<SandboxMode, 'danger-full-access'>
```

Enforcement is a reported fact. `full` means the backend governs every file effect promised by the mode; `partial` means an active backend or older kernel ABI governs only a subset, so consumers that require the absolute promise must reject or surface that distinction. Older Landlock ABIs and the Windows ACL runner's Everyone/hard-link boundaries are current partial cases.

```ts type-equiv
/**
 * Enforcement completeness for this host. `partial` means an active backend or
 * older kernel ABI cannot govern every promised file effect; callers requiring
 * an absolute boundary must not treat it as `full`.
 */
type SandboxEnforcement = 'full' | 'partial'
```

## Per-call policy

The complete execution policy is resolved and carried per capability call. It includes `danger-full-access` so a consumer can resolve policy once before deciding whether to bypass confinement. Normal tool calls derive `workspaceRoot` from the calling session's active workspace root; deployment configuration is the agentless fallback. The root is canonicalized with filesystem semantics before lexical normalization, so a cwd containing `symlink/..` identifies the directory where a spawned process actually runs.

```ts type-equiv
/**
 * The complete file-effect policy resolved for one capability call. The root
 * is carried even under modes that do not consume it so callers can resolve
 * policy once before choosing the enforcement path.
 */
interface SandboxExecutionPolicy {
  /** The file-effect mode this execution runs under. */
  mode: SandboxMode
  /** Absolute root directory `workspace-write` may write under. */
  workspaceRoot: string
  /**
   * Further absolute directories `workspace-write` may write under, beside the
   * workspace root: the shared repository metadata of a linked git worktree,
   * which lives outside the checkout. Ignored under `read-only`.
   */
  additionalWritableRoots?: readonly string[]
  /**
   * Further absolute directories the execution may read and never modify: the other workspace folders of the
   * session's owner. A backend that confines reads to the workspace root mounts them read-only; one that leaves
   * reads unconfined ignores them. Absent in a shared project's chat.
   */
  additionalReadableRoots?: readonly string[]
  /**
   * Absolute directories no mode may modify, not even `danger-full-access`: the Host's own data stores (session logs,
   * account and workspace records), which only the Host writes. Backends that express denials add them to every
   * profile; {@link SandboxProvider.protect} carries them to unconfined executions.
   */
  protectedRoots?: readonly string[]
  /**
   * A read limit: when present, the execution reads nothing under the host's user-data roots ({@link userDataRoots}:
   * home folders and mounted drives) except under these absolute directories, its writable roots, and the tool
   * installations {@link readableRoots} adds. Absent, the whole filesystem stays readable. A shared project's chat
   * sets it to the project's folder, so a request one member planted cannot read the rest of another member's
   * computer. A backend that cannot express it refuses the execution.
   */
  readableRoots?: readonly string[]
  /**
   * Opaque identity of the calling session (the branded `avn-session`
   * SessionId). Backends key per-session state off it (e.g. windows-acl gives
   * each live session/workspace pair a random private temp directory and SID,
   * while the workspace SID and standing grant remain per-workspace); absent
   * for agentless calls, which fall back to per-call backend state.
   */
  sessionId?: SessionId
}
```

`ctx.sandboxPolicy.resolve()` accepts the active session and, for an approved retry, an explicit mode. The service owns precedence and root fallback so bash and fs do not repeat it.

```ts type-equiv
/** Inputs that select the sandbox policy for one capability call. */
interface SandboxPolicyRequest {
  /** Calling session; its workspace root becomes the workspace boundary. */
  session?: Session
  /** Explicit approved mode override, which outranks session policy. */
  mode?: SandboxMode
}
```

Only a confined execution reaches `ctx.sandbox`; its provider policy narrows the mode while retaining the same root. This permits concurrent sessions, consumers, and one-shot escalated retries to ask the same provider for different boundaries without mutating provider state.

```ts type-equiv
/**
 * What one confined execution is allowed to touch — carried PER CALL, not
 * fixed on the provider: two consumers may confine under different policies
 * at the same instant (bash under `read-only` while a confined child agent
 * needs its state directory writable), and an approved escalated retry is a
 * new call with a wider policy. Defaulting/resolution is an explicit step at
 * the consumer boundary; the provider treats the policy as fully specified.
 */
interface SandboxPolicy extends SandboxExecutionPolicy {
  /** The file-effect mode this execution runs under. */
  mode: ConfinedSandboxMode
  /**
   * The argv runs on a terminal allocated for this execution alone, which stays its controlling terminal so the
   * terminal's keys (Ctrl-C, Ctrl-Z) signal its foreground job. A backend that starts confined commands in a new
   * session, so they cannot inject input into a terminal they share, keeps the session here: this terminal reaches
   * only the confined command itself.
   */
  ownTerminal?: boolean
  /**
   * The account the command runs for, when the caller knows it apart from the session: a terminal a person opens in a
   * shared project's chat runs as that person. Absent, a backend that confines each account apart takes the account of
   * the session's current turn.
   */
  account?: string
  /**
   * The Host's own work on the workspace, which no person asked for and no session runs, such as bringing a shared
   * project's repository up to date. A backend that confines each account apart runs it in a shared project's folder as
   * the project itself: within the project's folder, under the project's own limits, without any member's credentials,
   * and at no member's cost. In an account's folder it runs as any command without a session does.
   */
  upkeep?: boolean
}
```

<a id="wrapped-argv-and-classification-dialects"></a>

## Wrapped argv and classification dialects

`RunnerFailureRule` combines evidence that a runner failed before executing the command. A consumer requires a nonzero exit, the optional allowed-exit-code gate, and a case-insensitive fatal signature within one remaining stderr line. Case-insensitive exact full-line informational exclusions are removed first, so a benign runner notice cannot prove failure by itself. The matched line remains available as error detail; classification does not rewrite stderr.

```ts type-equiv
/**
 * Evidence that identifies a sandbox runner failing before it executes the
 * wrapped command. A consumer first applies {@link allowedExitCodes} when
 * present, removes {@link informationalLines} by case-insensitive exact line
 * equality, then matches {@link fatalSignatures} case-insensitively within
 * each remaining stderr line. Exit status alone never proves runner failure.
 */
interface RunnerFailureRule {
  /** Nonzero process exit codes on which this rule may match; omitted permits any nonzero exit. */
  allowedExitCodes?: readonly number[]
  /** Non-empty substrings identifying a fatal runner diagnostic on one stderr line. */
  fatalSignatures: readonly string[]
  /** Benign stderr lines excluded by exact full-line equality before fatal matching. */
  informationalLines?: readonly string[]
}
```

`ConfinedArgv` is what the consumer spawns. Besides the replacement argv, it carries the backend's enforcement fact and two orthogonal stderr classifiers. `denialSignatures` identify the confined command being blocked while the sandbox works correctly. `runnerFailureRules` identify the sandbox runner refusing or failing before it executes the command; consumers check these first and surface a sandbox infrastructure failure, never an ordinary task failure.

```ts type-equiv
/**
 * A {@link SandboxProvider.confine} result: the argv to spawn in place of
 * the caller's own, plus the enforcement completeness the selected backend
 * achieves for it.
 */
interface ConfinedArgv {
  /** The wrapped argv (runner, profile, separator, then the caller's argv). */
  argv: string[]
  /** How completely the selected backend enforces the policy's file effects. */
  enforcement: SandboxEnforcement
  /**
   * The selected backend's denial DIALECT: the case-insensitive stderr
   * substrings a file effect denied by THIS backend produces (EROFS text
   * under bwrap's read-only binds, EACCES under Landlock, EPERM under
   * Seatbelt). A consumer that infers denials from a failed run's stderr
   * matches against exactly these rather than a cross-backend union — the
   * union claims denials a given backend never produces.
   */
  denialSignatures: readonly string[]
  /**
   * Structured runner-failure evidence rules. Consumers require a matching
   * fatal stderr line (after informational exclusions) and any rule-specific
   * exit-code gate before checking denial signatures: runner failure means the
   * command never ran, while denial means confinement worked and blocked it.
   */
  runnerFailureRules: readonly RunnerFailureRule[]
}
```

The [local provider](../../packages/sandbox/sandbox-local/README.md) owns operator configuration and maps its runner dialect into these rules. The [sandboxed bash consumer](../../packages/shell/bash-sandbox/README.md) owns spawn and result attribution.

## Provider and fail-closed errors

`ctx.sandbox.confine(argv, policy)` returns a `ConfinedArgv` or throws `SandboxUnavailableError` with code `SANDBOX_UNAVAILABLE` when no usable backend exists. Consumers may also classify a failure while spawning or observing the returned argv; that attribution belongs to the consumer contract. Silent unconfined passthrough is never legal for a confined policy.

Provider selection, probing, caching, and backend-specific enforcement reports belong to the [local provider](../../packages/sandbox/sandbox-local/README.md).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsandbox--sandboxprovider-abstract-seam"></a>

### `ctx.sandbox` — `SandboxProvider` (abstract seam)

Abstract process-sandbox service. confine must return enforcing argv or fail closed at wrap or runner-execution time; silent unconfined passthrough is forbidden. Functional probes arbitrate multi-runner chains and may be skipped for a sole candidate, whose own refusal remains the fail-closed end.

```ts cordis-catalog
/**
 * Wrap `argv` so it executes confined under `policy` on this host; the
 * caller spawns the returned argv in place of its own.
 * @param argv - the exact argv the caller is about to spawn (program plus
 *   arguments), NOT a shell string — a shell-shaped consumer passes
 *   `['bash', '-c', command]`.
 * @param policy - the file-effect policy this execution runs under,
 *   carried per call (see {@link SandboxPolicy}).
 * @returns the argv to spawn instead, plus the enforcement completeness
 *   the selected backend achieves for it.
 */
abstract confine(argv: readonly string[], policy: SandboxPolicy): ConfinedArgv

/**
 * Wrap an unconfined (`danger-full-access`) argv so it may write anywhere except the policy's protected roots.
 * @param argv - the exact argv the caller is about to spawn.
 * @param policy - the per-call policy; only its protected roots matter here.
 * @returns the argv to spawn instead, or undefined when the policy protects nothing or this host's backend cannot
 *   express an allow-all profile with denials, in which case the caller runs the argv unchanged.
 */
protect(argv: readonly string[], policy: SandboxExecutionPolicy): ConfinedArgv | undefined
```

Source: [`packages/sandbox/sandbox/src/index.ts`](../../packages/sandbox/sandbox/src/index.ts)

<a id="ctxsandboxgitcredentials--gitcredentials"></a>

### `ctx.sandboxGitCredentials` — `GitCredentials`

The sources registered on one Host, published as `ctx.sandboxGitCredentials`.

```ts cordis-catalog
/**
 * Add a source.
 * @param source - consulted for every Git request the proxy forwards, with the account path segment of the jail
 * that made the request and the Git host, e.g. `github.com`. It returns a token the host accepts as the password
 * of `x-access-token`, or undefined when it has none for that account and host.
 * @returns the disposer that removes it.
 */
register(source: (account: string, host: string) => Promise<string | undefined>): () => void

/**
 * The first credential any source holds; a source that throws is skipped, so one failing integration leaves a
 * public repository reachable.
 * @param account - the account path segment.
 * @param host - the Git host.
 * @param onError - reports a source that threw.
 * @returns the token, or undefined when no source has one.
 */
async resolve(account: string, host: string, onError: (error: unknown) => void): Promise<string | undefined>
```

Source: [`packages/sandbox/sandbox-jail/src/git-credentials.ts`](../../packages/sandbox/sandbox-jail/src/git-credentials.ts)

<a id="ctxsandboxpolicy--sandboxpolicyservice"></a>

### `ctx.sandboxPolicy` — `SandboxPolicyService`

The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment default mode, fallback workspace root, and current request-time policy section. Tool layers call resolve for each execution so a session's mode log and workspace root travel together to every enforcing capability.

```ts cordis-catalog
/**
 * Resolve the complete policy for one capability call. An approved explicit
 * mode outranks the session's last `sandbox/mode` event, which outranks the
 * deployment default. A session's workspace root is this device's binding for
 * the workspace that session belongs to, and is its workspace-write boundary;
 * a session whose workspace has no folder here is refused rather than
 * confined to a path its log recorded on another machine. The configured root
 * is the fallback for agentless calls and sessions that record no directory
 * at all. A root that is a linked git worktree also grants the repository's
 * shared git directory. A session override wider than {@link ceiling}
 * resolves to the ceiling. A shared project's chat (`header.project`), and a
 * private chat filed in a workspace linked to a shared project, has the
 * ceiling `workspace-write` at most and a read limit (`readableRoots`) of its
 * workspace root and, where the deployment grants them, the other workspace
 * folders of the member who started the current turn.
 * @param request - optional session and approved mode override.
 * @returns the fully resolved per-call mode, absolute workspace root, and additional writable roots.
 * @throws {WorkingDirectoryUnavailableError} when the session records a directory but no folder on this device stands for its workspace.
 * @throws when the approved mode override is wider than {@link ceiling}.
 */
resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy

/**
 * Whether a mode is within this deployment's ceiling.
 * @param mode - the mode a call would run under.
 * @returns true when the mode is no wider than {@link ceiling}.
 */
allows(mode: SandboxMode): boolean

/**
 * Read the session override without applying the deployment default.
 * @param session - session whose log supplies the override.
 * @returns the last logged mode, or `undefined` without one.
 */
overrideOf(session: Session): SandboxMode | undefined
```

Types: [Session](session.md)

Source: [`packages/sandbox/sandbox-policy/src/index.ts`](../../packages/sandbox/sandbox-policy/src/index.ts)

<a id="sandbox-jail-events"></a>

### `sandbox-jail/*` events

<a id="sandbox-jailadmit--bail"></a>

#### `sandbox-jail/admit` — bail

Ask whether an account may start a confined command. A listener returns the reason it may not, which the caller reads as the `SANDBOX_UNAVAILABLE` message; no answer admits the command. Synchronous, because confinement is: an answer that needs I/O comes from the listener's own cache.

```ts cordis-catalog
/**
 * Ask whether an account may start a confined command. A listener returns the reason it may not, which the
 * caller reads as the `SANDBOX_UNAVAILABLE` message; no answer admits the command. Synchronous, because
 * confinement is: an answer that needs I/O comes from the listener's own cache.
 * @param account - the account path segment, which is the owner of the account's sessions.
 * @mode bail
 */
'sandbox-jail/admit'(account: string): string | undefined
```

Source: [`packages/sandbox/sandbox-jail/src/index.ts`](../../packages/sandbox/sandbox-jail/src/index.ts)

<a id="sandbox-jaildisk-limit--bail"></a>

#### `sandbox-jail/disk-limit` — bail

Ask for the disk limit of an account folder, which a command's quota step applies when the quota record states another. No answer keeps the limit a listed account has and gives an unlisted one `diskLimit`. Synchronous, because confinement is: an answer that needs I/O comes from the listener's own cache.

```ts cordis-catalog
/**
 * Ask for the disk limit of an account folder, which a command's quota step applies when the quota record states
 * another. No answer keeps the limit a listed account has and gives an unlisted one `diskLimit`. Synchronous,
 * because confinement is: an answer that needs I/O comes from the listener's own cache.
 * @param account - the account path segment, which is the owner of the account's sessions.
 * @mode bail
 */
'sandbox-jail/disk-limit'(account: string): DiskLimit | undefined
```

Source: [`packages/sandbox/sandbox-jail/src/index.ts`](../../packages/sandbox/sandbox-jail/src/index.ts)

<a id="sandbox-jailreport-usage--emit"></a>

#### `sandbox-jail/report-usage` — emit

Ask the provider to emit `sandbox-jail/usage` now for the CPU time it has not reported. Synchronous, so a listener that stops before the provider receives the usage while it still listens.

```ts cordis-catalog
/**
 * Ask the provider to emit `sandbox-jail/usage` now for the CPU time it has not reported. Synchronous, so a
 * listener that stops before the provider receives the usage while it still listens.
 * @mode emit
 */
'sandbox-jail/report-usage'(): void
```

Source: [`packages/sandbox/sandbox-jail/src/index.ts`](../../packages/sandbox/sandbox-jail/src/index.ts)

<a id="sandbox-jailusage--emit"></a>

#### `sandbox-jail/usage` — emit

CPU time an account's confined commands used, reported every `usageIntervalMs` for each account that used any, and once more when the provider stops. Emitted only while `cgroup` is configured, since the account cgroup is what counts it.

```ts cordis-catalog
/**
 * CPU time an account's confined commands used, reported every `usageIntervalMs` for each account that used any,
 * and once more when the provider stops. Emitted only while `cgroup` is configured, since the account cgroup is
 * what counts it.
 * @param usage - `account`, the account path segment, which is the owner of the account's sessions, and
 *   `cpuSeconds`, the CPU time summed over every process of its cgroup since the previous report.
 * @mode emit
 */
'sandbox-jail/usage'(usage: { account: string; cpuSeconds: number }): void
```

Source: [`packages/sandbox/sandbox-jail/src/index.ts`](../../packages/sandbox/sandbox-jail/src/index.ts)
<!-- END GENERATED cordis-surface -->
