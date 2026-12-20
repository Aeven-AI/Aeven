---
description: "The model-facing bash tool for users and maintainers choosing, configuring, or debugging one-shot command execution, background jobs, and sandbox escalation."
kind: "package-reference"
---

# @aeven/tool-bash

English | [中文](README.zh.md)

## Summary

`avn-tool-bash` gives the agent a `bash` tool that runs commands through the mounted shell executor and returns stdout, stderr, and exit markers. Each call runs in a fresh shell — no cwd, variables, or functions survive — and `run_in_background` turns long-running commands into background jobs the agent collects with `job_output` and stops with `job_kill`. A foreground call that outlives `detachAfterMs` becomes such a job on its own, so no command holds the conversation. Every call runs with the managed `AVN_*` environment from `avn-shell-env`, and under a sandboxing executor a denied command may be retried once with a wider `sandbox_permissions` mode plus a `justification` through user approval. Non-zero exits are reported, not failed, so the agent decides how to react. Mount it together with an executor provider such as `avn-bash-local` or `avn-bash-sandbox` and the `avn-shell-env` plugin.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load this plugin in any composition where the agent should run bash commands: it registers the `bash` tool once an executor provider and the `avn-shell-env` registry are mounted, and stays pending until the `tools`, `shell`, `systemPrompt`, and `shellEnv` services exist.

### Minimal configuration

The common path is an executor provider, the environment registry, and this tool; add the job runtime when the agent may run commands in the background.

```yaml
- name: '@aeven/bash-local'
- name: '@aeven/shell-env'
- name: '@aeven/tool-bash'

# Optional: background jobs
- name: '@aeven/jobs-local'
- name: '@aeven/tool-jobs'
```

Two config fields cover background support.

| Field | Default | Meaning |
|---|---|---|
| `enableRunInBackground` | `true` | Expose `run_in_background`; when `false`, forced background calls are rejected and foreground calls always wait |
| `detachAfterMs` | `20000` | How long a foreground command may run before it is handed back as a background job |
| `shareOutputFiles` | `false` | Store produced `output_files` inside the workspace as attachments shown at the call, record their paths relative to the workspace, and refuse declared paths outside it; requires `ctx.attachments` |
| `detectOutputExtensions` | PDF, office, iWork, image, HTML, audio, video | Extensions, without the dot, of documents a foreground command without `output_files` is checked for; empty turns the check off |
| `detectDocumentExtensions` | PDF, office, iWork, ePub | Extensions, without the dot, that check watches in the folders the command works in even when the command text names none; empty turns this part off |
| `detectOutputMaxEntries` | `5000` | Most entries that check visits before and after the command |
| `detectAppBuildOutputs` | `dist`, `build` | Folders, relative to an app's folder, whose `index.html` a build writes; a command that works in a folder holding an `index.html`, or a project `ctx.appProjects` runs without one, such as a TanStack Start or Expo app, and leaves one of them new or changed records the folder's own `index.html` as changed, without a stored copy; the files such a command creates or changes in that folder, or in an app's folder below the session workspace that its text names, outside hidden folders, `node_modules`, and these build folders, are recorded as the app's sources with `source: true`, also without stored copies, so an app card lists them among its changed files; empty turns the check off |
| `copyOutputFiles` | `false` | Store a copy of each produced `output_files` file, wherever it is and images included, as an attachment recorded only on its `producedFiles` entry, so the account's other devices open it; nothing shows at the call and the model's result is unchanged. Requires `ctx.attachments`, uses the per-call and per-conversation caps, and cannot be combined with `shareOutputFiles` |
| `escalationSkillScripts` | `[]` | Skill scripts whose requested sandbox escalation runs without asking: `{ skill, script, finalArgs }`. A command qualifies only as exactly `[cd <dir> && ] node <script> <arg> <arg> <final>` with plain or double-quoted tokens (no `$`, backquotes or backslashes), the script resolving to that file in the resource directory of a skill whose source is `custom` or `bundled`, and an allowed final argument; any other escalation still asks. The desktop composition lists the CV and slides exporters' Pages and Keynote conversion |
| `shareMaxFiles` | `10` | Most produced files one call shares |
| `shareMaxBytes` | `104857600` | Most bytes one call shares |
| `shareMaxSessionBytes` | `524288000` | Most bytes one conversation shares across its calls, counted from its log |
| `shareLedgerDirectory` | none | Host directory for per-account daily share totals, out of reach of confined commands |
| `shareMaxAccountBytesPerDay` | `2147483648` | Most bytes one account shares per UTC day across its conversations; needs `shareLedgerDirectory` |

The generated [configuration catalog](../../../docs/config-catalog.md#aeventool-bash) is the exhaustive source for every accepted field and its JSDoc; the generated [tool catalog](../../../docs/tool-catalog.md#aeventool-bash) carries the full argument schema.

### Running a command

The tool executes `bash -c <command>` and returns the combined output. Commands run in a fresh shell every call, so state never persists — pass `workdir` instead of `cd`. A non-zero exit is reported as `[exit code: N]` for the agent to interpret, not surfaced as a tool error. A `description` in active voice (5–10 words) labels the call in the UI; `timeoutMs` overrides the executor's default and cap. Output beyond the executor's stream caps is truncated to its tail, with the full output saved to a spill file whose path is reported.

Commands that generate deliverables declare `output_files`, resolved against `workdir`. The filesystem provider checks each path before and after the foreground command; new or changed regular files enter durable `producedFiles` result metadata with their creation status; a file that was empty before the command, such as one a failed earlier write left, counts as created. What the command changed of an app's own code, found as `detectAppBuildOutputs` describes, is recorded beside the declared files with `source: true`. The created/edited-files block consumes that metadata without filtering extensions, including PDF, Microsoft Office, OpenDocument, and iWork files. Missing and unchanged paths are excluded. Declared outputs disable automatic detachment and cannot be combined with `run_in_background`; the command retains its normal timeout. A composition using this argument must mount a filesystem provider. With `shareOutputFiles`, a declared path outside the session workspace is refused before any lookup, and each produced file inside it is stored as an attachment, whose id its `producedFiles` entry records: an image displays inline and any other file downloads at the call, while the result text tells the model the user already sees them and lists any file left out with the reason. With `copyOutputFiles`, each produced file, an image included, is stored as a file attachment whether or not it is inside the workspace, and its `producedFiles` entry records the attachment id and the full reference as `copy`; session sync carries that attachment to the account's other devices, and their attachment route serves it because the log cites it. Files over the caps keep no copy. The desktop composition turns it on through `avn-web-app`, and Aeven Web's produced-files row downloads a document from that copy.

For HTML outputs, set `app_entry` to the final preview path and list reference or source pages in `reference_files`. Each path must match an `output_files` entry exactly. The sets must be disjoint. Only verified new or changed files carry `appEntry` in the result.

A foreground command that declares no `output_files` is treated as if it had declared every file it creates or changes of a watched type. Two places are watched. The session workspace, listed breadth first up to `detectOutputMaxEntries` entries and skipping hidden directories and `node_modules`, is watched for the `detectOutputExtensions` the command text names. The folders the command works in — its `workdir`, each directory a `cd` in the command changes into, and the folder of each path the command names with a watched extension, `~`, `$HOME`, and `$PWD` expanded — are listed one level deep for those named extensions plus every `detectDocumentExtensions` extension. Those folders count outside the workspace too, except with `shareOutputFiles`, whose readers must not learn about the Host's other folders; system temporary folders and folders below a hidden folder inside the workspace are never watched, while a workspace that itself lies below a hidden folder, as a shared project's folder does, is watched. Files of unnamed types other than documents, such as page previews rendered to check a PDF, stay out. This covers a model that prints `letter.html` to `letter.pdf` in a project folder beside the conversation, or an exporter script that writes `deck.pptx` beside `deck.html`, without listing the outputs: they enter `producedFiles` and are stored as declared ones would be, so the created-files block shows them in place of the HTML the file tools wrote. A web page the command creates or changes directly in its `workdir` or a directory it changes into, or as the `index.html` of a `detectAppBuildOutputs` folder there when that directory is no app, is recorded with `built: true` and no stored copy when the command neither names it nor writes a document, so a project whose own script builds `game.html` from `src/` still names its page; a reader uses it only to choose an app card's preview. Detection keeps automatic detachment: a command handed to a background job, by `run_in_background` or by outliving `detachAfterMs`, is watched the same way, and its job's outcome lists the files it wrote once it exits, as paths without stored copies. A command that produces no watched file keeps its result unchanged.

### Running long commands in the background

Passing `run_in_background: true` returns a job id immediately and no timeout applies; the command keeps running while the agent works on something else. The agent reads its output with `job_output` (non-blocking unless `wait: true`), lists jobs with `job_list`, and stops it with `job_kill`; a finished job notifies the owning agent in-session. The files the command wrote, as the watch above finds them, such as the page of an app a background build wrote, ride the job's first read after it settles, so the produced-files row and the app card show them with that read. Background support needs the generic job runtime (`avn-jobs-local`) and its control tools (`avn-tool-jobs`) mounted.

### Foreground calls that outlive the threshold

When the job runtime is mounted, a foreground call also carries `detachAfterMs`. A command still running at that point is handed back the same way as an explicit background start: the tool returns `kind: 'background'` with `detached: true` and the elapsed threshold, registers the live process with `ctx.jobs`, and the model continues the turn instead of waiting. Nothing written before the handoff is lost — the executor never consumed the output it collected, so `job_output` reads it from the first byte.

The executor's timeout keeps its meaning. Whichever comes first wins: an elapsed threshold hands the process over with no timeout applying afterward, while a `timeoutMs` (or a caller abort) that fires first still kills the command and reports `timedOut` as before. Without a job runtime the threshold is never requested and foreground behaviour is unchanged.

### Sandboxed execution and escalation

When the mounted executor confines commands (for example `avn-bash-sandbox`), a blocked file operation is reported as `[sandbox: file access denied under <mode> mode]` — a policy denial, not a command failure. The model may then retry the exact same command once in the same turn with `sandbox_permissions` (the narrowest wider mode that suffices) and a one-sentence `justification`; the approval prompt raised by that retry is how the user consents. Escalation is never speculative: a request with no real prior denial, or one that is not strictly wider than the current mode, fails closed without running anything, and a rejected escalation is final for that command.

### What can go wrong

A composition with no executor provider never activates the tool. Background calls without the job runtime fail with `background jobs unavailable: load @aeven/jobs and @aeven/tool-jobs`, and `sandbox_permissions` without a sandboxing executor fails with `sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`. `enableRunInBackground: false` removes the parameter and rejects a forced background call at execution time.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the tool and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **Model-facing consumer of the shell seam.** The tool is the Consumer role of the bash capability: it registers the `bash` schema, renders results, and resolves per-call policy, while the executor seam owns process mechanics.
- **Request from named args only.** The tool never exposes `stdin`, `env`, or `stdoutMaxBytes`; it builds each request from command/workdir/timeout/signal fields plus the registry-collected `avnEnv`, so model-supplied keys cannot replace managed values ([bash stdin/env Agent Note](../../../.agents/notes/implemented/architecture/2026-06-30-bash-stdin-env-trusted-plugin-api.md)).
- **Non-zero exits are reported, not errored.** Only infrastructure failures (spawn errors, aborts) surface as tool errors; the model interprets exit codes and markers.
- **Background work belongs to the job runtime.** A background call registers a process handle with `ctx.jobs`; ids, ownership, completion notices, and disposal are the runtime's, and this tool only maps bash exit and sandbox facts into job output.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: tool registration, prompt section, arg validation, escalation, request assembly |
| [`src/background.ts`](src/background.ts) | Map a settled background process onto generic job outcome vocabulary |
| [`src/render.ts`](src/render.ts) | Model-facing result text: streams, markers, truncation notices |
| — | No runtime invariant companion is published; the environment registry validates ownership and collected values at each mutation/read; it publishes no independent snapshot that a companion could cross-check. |

### Request resolution

The tool resolves the workdir before `ctx.shell.resolve()` runs: an explicit relative `workdir` is resolved against the session cwd, and a sandbox policy's canonical workspace root wins so confinement and launch use the same identity. Sandbox policy resolves per call through `ctx.sandboxPolicy`; an escalation request goes through `ctx.approval` before anything executes, and the tool fails at load if the executor confines but no policy service is mounted.

### Rendering story

The result text is stdout, then a marked `[stderr]` section, then conditional markers: truncation notice, sandbox denial (plus the same-turn escalation hint when the composition advertises escalation), timeout, signal, and exit code — each on its own line. The exit marker doubles as the UI card's exit-status pill: the shared `parseExitStatus` from `avn-shell` consumes it from the output body, so replay shows the pill without duplicating the marker.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shell family to the executor seam, the job runtime, and the decision notes behind the behavior.

- [shell package map](../README.md) — the bash capability family and its roles.
- [Bash executor subsystem](../../../docs/subsystems/shell.md) — request/spec vocabulary, results, and background processes.
- [shell-env](../shell-env/README.md) — the managed `AVN_*` environment every call receives.
- [tool-jobs](../../jobs/tool-jobs/README.md) — `job_output`, `job_list`, and `job_kill` controls for background runs.
- [bash stdin/env Agent Note](../../../.agents/notes/implemented/architecture/2026-06-30-bash-stdin-env-trusted-plugin-api.md) — why the tool exposes no stdin or env.
- [sandbox Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.md) — escalation and mode-switching rationale.
- [Generated tool catalog](../../../docs/tool-catalog.md#aeventool-bash) — the exact `bash` argument schema.
- [Generated configuration catalog](../../../docs/config-catalog.md#aeventool-bash) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

Every request in this plugin's registration scope contains the bash guidance below at first-party order 1000. The policy owner contributes current sandbox state through its cache-safe runtime context rather than changing this section. Scoped tool restrictions can hide the schema without removing this independently registered section.

##### Bash guidance

```markdown
Check the [exit code: N] marker on every bash result; investigate failures before moving on.
```

#### Token effect

Small fixed input cost per request while the plugin is active, unchanged by sandbox mode or mode switches.

#### KV Cache effect

Prefix-stable while the registration scope and prompt text are unchanged. Plugin activation or disposal may invalidate reuse from this prompt section; sandbox mode switches do not.

### Tool schemas

#### What the model sees

The model sees the generated [`bash` schema](../../../docs/tool-catalog.md#aeventool-bash). `run_in_background` appears only when this producer enables it; `sandbox_permissions` and `justification` appear only when the mounted executor advertises sandboxing. Agent-scoped tool restrictions can remove the definition for that agent.

#### Token effect

Fixed schema cost on every request where the tools are visible; sandbox support adds the escalation fields and its conditional description paragraph.

#### KV Cache effect

Prefix-stable while visibility, background support, and executor sandbox capabilities are unchanged. A restriction, config change, or executor change may invalidate reuse from the first changed tool definition.

### Foreground result

#### What the model sees

The renderer emits the data-dependent stdout tail, then optional `[stderr]` and the stderr tail. With no output it emits exactly `(no output)`. Conditional lines are exactly `[output truncated; full output: <path-or-(unavailable)>]`, `[sandbox: file access denied under <mode> mode]`, `[timed out after <timeoutMs>ms]`, `[killed by signal: <signal>]`, and `[exit code: <exitCode>]`; the sandbox escalation and runner-failure lines are quoted in [`avn-bash-sandbox`](../bash-sandbox/README.md). With `shareOutputFiles`, a call whose declared or detected outputs were shared appends `Shared <n> produced file(s) with the user at this call (images inline, other files as downloads); do not repeat or embed them in your reply.` and one `Not shared: <path> — <reason>` line per file left out.

#### Token effect

Zero result tokens before a call. Output is bounded per stream, while each emitted line remains in history until compaction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Background job context and results

#### What the model sees

Start returns exactly `started background job <jobId>`. This producer supplies incremental process output, optional `[some output was dropped from memory; full output: <paths-or-(unavailable)>]`, for a command the sandbox refused the same denial and escalation lines as a foreground result, once after its output, and terminal detail such as `exit code: <exitCode>` or `signal: <signal>` to the generic job runtime. [`avn-tool-jobs`](../../jobs/tool-jobs/README.md) owns the visible status line, completion notice, listing, and cancellation response.

#### Token effect

The start acknowledgement is small and retained; collected output is data-dependent and bounded by the executor's stream buffers. Consuming reads do not repeat prior output.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Tool errors

#### What the model sees

Validation and policy failures are normalized as `Error: <message>`. This package's stable messages are `invalid command: expected a non-empty string`, `invalid description: expected a non-empty string`, `invalid timeoutMs: expected a positive number, got <value>`, the escalation pairing failures, `run_in_background is disabled for this deployment (enableRunInBackground: false)`, `background jobs unavailable: load @aeven/jobs and @aeven/tool-jobs`, `sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`, the approval availability/rejection/cancellation variants, and `tool call aborted`.

#### Token effect

Only the failing call adds these retained tokens; a rejected escalation does not add command output because the command does not run.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the tool is a poor fit or needs special care. They are current package constraints, not a task backlog.

- **Replay exit pills parse from result text** — output whose final line happens to be exactly `[exit code: N]` / `[killed by signal: …]` shows a wrong pill on session replay and loses that line from the card body, because the parse treats it as the marker it consumes; a display-only known residual.
- **The `bash` tool opts out of `timeout-policy` budgets** — it keeps the executor-owned `BASH_TIMEOUT` path, per [the tool-call timeout-policy Agent Note](../../../.agents/notes/implemented/architecture/2026-07-07-tool-call-timeout-policy.md).
- **Background processes have no executor timeout** — callers must use `job_kill`, or rely on owner/service disposal, when work no longer matters. A detached foreground process joins that class: releasing the tool-call deadline is what lets it keep running.
- **The threshold is only honoured through `runDetachable`** — `ctx.shell.run` keeps its settled-result contract for every existing caller, so a caller that wants the handoff must ask for it by name; the two behaviours cannot be one method without widening `run` for everyone.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
