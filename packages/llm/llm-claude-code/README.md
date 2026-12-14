---
description: "Claude Code as an LLM route: each chat on one of its models drives the person's own Claude Code CLI, with its tool calls shown and approved in Aeven."
kind: "package-reference"
---

# @aeven/llm-claude-code

English | [中文](README.zh.md)

## Summary

`avn-llm-claude-code` registers a `claude-code` LLM route whose models run through Claude Code itself. A chat that selects one of them drives its own long-lived Claude Code CLI through the official Agent SDK, signed in with the person's own Claude account, in the chat's project folder. Claude Code's own system prompt, tools, CLAUDE.md files, skills, and settings apply, as they do in a terminal, and Aeven's own tools for the chat, such as the in-app browser and the to-do panel, reach it as `mcp__aeven__<name>`. Every Claude API response streams back as one step of the Aeven turn: text and thinking appear as they arrive, each tool call Claude Code makes appears as a tool card with the result it returned, and each permission question Claude Code asks reaches the person through the approval prompt. Choose it to let people use a Claude subscription they already pay for from Aeven, the way they would use Claude Code in a terminal.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The web application bundle mounts the route as `llm-claude-code` on a local Host, such as the desktop app; a desktop publishes its models through `avn-session-sync` (`publishedRoutes`), so a chat at chat.aeven.io that selects one moves to that desktop and runs there while it is on. The hosted bundle mounts the route only when `AVN_HOSTED_SANDBOX=1`, with `accounts: true` and `sandboxed: true`: each signed-in account gets its own sign-in, model selection, and sessions, and each CLI call, sign-in and status checks included, runs inside that account's sandbox jail from the read-only Host binary that `packages/sandbox/sandbox-jail/host/install-cli-providers.sh` provisions. Its models appear in the model picker under **Claude Code**. A chat switches to Claude Code by selecting one of them. The picker's Effort row offers the effort levels Claude Code lists for the selected model, plus a default row that leaves Claude Code's own default; a picked level applies to the chat's Claude Code session from the next request.

### Sign in

The route runs the first Claude Code CLI it finds: `binaryPath` when configured, the Agent SDK's platform package when installed, Aeven's managed copy in `$AVN_HOME/claude-code/bin`, then `claude` in `~/.local/bin` or `PATH`. Desktop seeds prune the SDK's platform package, so the Claude card offers to download the pinned version from npm, verify its SHA-512 integrity, and install it into the managed directory, and to remove that copy again. On a local Host the CLI keeps its sign-in for the person's user account, shared with `claude` in a terminal. The Claude card of the Subscriptions group, which `avn-subscription-auth` draws, signs in and out through the `claudeCodeAccount` service this package provides: it runs the CLI's `auth login --claudeai`, which opens the sign-in page in the default browser, and `auth logout`. The same card shows the plan limits and the usage-credit spend Claude Code reports, read through the SDK's structured usage method with the `/usage` text as the fallback, and the CLI's model list with a checkbox each; none of these reads calls the model. A chat whose CLI is not signed in ends its turn with an error that says so.

On a hosted Host each account's CLI state lives in its own profile directory, `<accountsRoot>/<owner>/.aeven-cli/claude`. Browser sign-in cannot reach the Host, so the card takes a pasted `claude setup-token` value instead; the route stores it in the profile directory with mode `0600` and passes it to the account's CLIs as `CLAUDE_CODE_OAUTH_TOKEN`, and a token the CLI does not accept is discarded. The account's route exists only while such a token signs it in; until then the account's Claude chats go to a desktop of the account that publishes the route. Install and uninstall are refused there, because the Host owns the binary.

### Configuration

| Key | Default | Meaning |
|---|---|---|
| `route` | `claude-code` | Provider route name. |
| `displayName` | `Claude Code` | Route name in model pickers and settings. |
| `models` | `opus`, `sonnet`, `haiku` | Models offered until the CLI's own list is read at startup and after sign-in. |
| `permissionMode` | `default` | Permission mode of a chat whose sandbox mode is `read-only`: `default`, `acceptEdits`, `auto`, `plan`, `dontAsk`, or `bypassPermissions`. |
| `workspaceWritePermissionMode` | `acceptEdits` | Permission mode of a chat whose sandbox mode is `workspace-write`; the same values. |
| `env` | `{}` | Entries layered over the credential-scrubbed inherited environment of each CLI. |
| `disposeGraceMs` | `3000` | Grace before a CLI's process tree is killed. |
| `requestImagePixelBudget` | `4194304` | Total-pixel budget of each image sent to Claude Code. |
| `requestImageMaxBytes` | `1048576` | Encoded-byte target of each image, before base64 expansion. |
| `handoffMaxChars` | `200000` | Characters of the earlier conversation handed to Claude Code when it takes a chat over from another model; the oldest part goes first. |
| `handoffToolTextMaxChars` | `2000` | Characters of each tool call's arguments and each tool result in that conversation. |
| `bridgeExcludedTools` | shell, file, search, web, subagent, plan-mode, job, worktree, and git tools | Aeven tools never offered to Claude Code, because it has its own tool for the work or they serve another model's loop. |
| `extraModels` | Claude Fable 5.2 (1M context) | Models appended to the CLI's list when it does not name them, such as one its staged rollout has not listed yet. |
| `modelSelectionFile` | `claude-code-model-selection.json` in the Aeven home | File holding the model ids switched off in Settings. |
| `binaryPath` | unset | Claude Code executable used instead of detection. |
| `profileHome` | unset | Isolated `CLAUDE_CONFIG_DIR` and `HOME` for the CLI on a single-account Host. |
| `accounts` | `false` | Keep sign-in, model selection, and sessions per signed-in Aeven account. |
| `accountsRoot` | unset | Sandbox accounts root holding each account's profile directory; without it profiles live in each account's Aeven home. |
| `sandboxed` | `false` | Confine each CLI in the chat account's `ctx.sandbox` jail. |

### Approvals

A chat whose sandbox mode is `danger-full-access` (the full-access permission preset) runs `bypassPermissions`, so Claude Code runs every action without asking, as Aeven's own tools do under that preset. A chat whose sandbox mode is `workspace-write` runs `workspaceWritePermissionMode`, by default `acceptEdits`, so Claude Code changes files of the chat's folder without asking, as Aeven's own tools do, and still asks before other actions. The sandbox policy's additional writable roots, such as the account's Aeven folder, are given to Claude Code as additional directories when its session starts, so it reads and changes files there on the same terms; a file anywhere else still asks. A `read-only` chat runs under `permissionMode`. The mode is read on every request, so switching the chat's permission preset takes effect on its next message without restarting Claude Code.

Under every mode except `bypassPermissions`, Claude Code asks before an action its own settings do not already allow. Each question becomes one `ctx.approval.request` for the chat, attached to the tool call it concerns, so the person answers it in the usual approval prompt. Each question offers a session approval for its tool, scoped `claude-code:<tool>`: once the person allows it for the session, later questions about the same tool in that chat are answered from the grant without asking. Allowing once lets that one call run; a rejection, withdrawal, or missing answerer denies it, and Claude Code reads the denial as the tool's result, which names the cause: the person, the chat's `never` approval policy, or the error that stopped the request. `AskUserQuestion` is unavailable, because it waits on a terminal dialog; the bridged `ask_user_question` asks through Aeven instead. A bridged Aeven tool is allowed without a Claude Code question, because Aeven's own tool pipeline asks the person whenever that tool needs approval.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

### Source map

| File | Owns |
|---|---|
| `src/index.ts` | Configuration, the route's adapter, and plugin lifecycle. |
| `src/runtime.ts` | One Claude Code session per chat: input selection, resume, approval bridge, mirror-tool registration, and one-shot auxiliary answers. |
| `src/session.ts` | One CLI in streaming-input mode: message routing, step translation, tool results, interrupt, and disposal. |
| `src/tools.ts` | Mirror tools and their cards. |
| `src/bridge.ts` | The in-process MCP server that offers Aeven's tools to Claude Code and answers each call with the result the Aeven loop logged. |
| `src/queue.ts` | The queue between the CLI reader and the request that consumes it. |

### Request flow

A conversation request carries the chat's session id. The runtime looks up the chat's live session, or starts one in the chat's folder; a chat whose log holds an earlier assistant message from this route resumes that Claude session, whose id each message stores in its replay state. The runtime forwards only the messages the person wrote since the last assistant message or tool result, because Claude Code keeps its own conversation and builds its own context. When another route answered in the chat since this route last did, such as a chat that switched to Claude Code after its model reached a usage limit, the person's messages are preceded by one hand-off message: the conversation since this route's last answer, with the person's messages, assistant text, tool calls, and tool results, the newest part kept within `handoffMaxChars`.

The CLI's messages are sorted as they arrive. Streaming events and turn results queue for the request; tool results from Claude Code's own tool runs resolve the matching mirror tool's wait. A request reads one Claude API response: content blocks stream out as text, reasoning, and tool-call chunks, and the step finishes at the response's end when it called tools, otherwise at the turn's result. The Aeven loop then dispatches each tool call to the chat's mirror tool of that name, which returns the result Claude Code produced, and the next request reads the next response.

A mirror tool is registered in the chat's agent scope the first time Claude Code uses that tool name, so no other chat sees it.

Each chat's Claude Code session connects to one in-process MCP server named `aeven`. It offers the tools of the chat's request, except `bridgeExcludedTools` and the chat's mirror tools, refreshed on every request and announced to Claude Code when they change; Claude Code's own plan tools are left out while `todo_write` is offered, so the chat keeps one plan. The server's instructions name the in-app browser (`preview_*`), the Files view that shows a file or runs an app from its `index.html` (`sidebar_files`), and the to-do panel. A call of `mcp__aeven__<name>` streams to the Aeven loop as a call of `<name>`, so the loop runs the Aeven tool through its normal pipeline, approvals and cards included, and logs its result; that logged result, keyed by the tool-use id Claude Code sends in the call's MCP metadata, answers Claude Code's call. Aborting a request or a mirror tool interrupts the Claude turn, and so does a request of the chat to another route, logged as a request header naming that route; the interrupted turn's late messages are skipped. A mirror tool waits only for a call Claude Code itself made and the chat has not yet answered; any other call of it fails at once.

Auxiliary requests — session titles and compaction — run one tool-less Claude call with the request's own prompt and history.

**Runtime invariant:** No companion is published. The package owns no relationship that a second observation could contradict: each chat's session and mirror tools live in its agent scope and end with it, and the route, tool, and service registrations are owned by their registries.

-----

<a id="further-exploration"></a>
## Further Exploration

- [`avn-subagent-claude-code`](../../subagent/subagent-claude-code/README.md) — the one-shot Claude Code subagent; this package reuses its managed-process wrapper and child environment.
- [`avn-llm`](../llm/README.md) — the adapter contract and stream vocabulary this route implements.
- [`avn-user-approval`](../../interaction/user-approval/README.md) — the approval service permission questions go through.
- [Claude Code as a chat engine](../../../.agents/notes/implemented/feature/2026-12-02-claude-code-chat-route.md) — why this is an LLM route rather than a second agent loop.

-----

<a id="model-experience"></a>
## Model Experience

### Claude Code chat

#### What the model sees

The Claude model sees what Claude Code sends it: Claude Code's system prompt, its tools, the folder's CLAUDE.md files and skills, and the conversation Claude Code keeps. From the Aeven chat it receives the messages the person writes, with their images, and, when it takes the chat over from another route, one hand-off message holding the conversation that route held. It also receives the chat's skill catalog and each skill the person invoked, sent with the person's message and opened by a note that Aeven's tools, the `skill` tool included, are called as `mcp__aeven__<name>`; a catalog logged between two steps of a turn or answered by another route goes with the person's next message. Aeven's tools reach it through the `aeven` MCP server, deferred behind Claude Code's tool search like other MCP tools; the Aeven system prompt and other context Aeven plugins add do not reach it. Each image goes as the attachment service's request version within `requestImagePixelBudget` and `requestImageMaxBytes`.

#### Token effect

Claude Code owns the context, compaction, and token use, and its subscription limits apply. The route reports no token usage to Aeven. Taking a chat over from another route adds one hand-off message of at most `handoffMaxChars` characters of conversation. The skill catalog adds one message per catalog the chat publishes, and each skill message carries a one-sentence note.

#### KV Cache effect

Claude Code manages its own prompt cache. Aeven-side prompt changes do not affect it, because they do not reach the request; a change to the chat's offered Aeven tools reaches Claude Code as an MCP tool-list change, which Claude Code keeps behind its tool search.

### Mirror tools

#### What the model sees

A model of another route in the same chat would see each mirror tool Claude Code used, with a description saying only Claude Code can call it; calling one returns an error at once, also while the chat's Claude Code session is still running.

#### Token effect

One small schema per Claude Code tool name the chat has used, for requests of other routes only.

#### KV Cache effect

Registering a mirror tool changes the chat's tool catalog once per new tool name, which other routes' requests see as a catalog change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The session log mirrors Claude Code's conversation; it does not reconstruct the model request.** Claude Code's system prompt, its tool definitions, and the context it builds stay inside Claude Code. The log holds every message, tool call, and tool result the chat shows, and the Claude session id that continues it.
- **Claude Code's subagents run out of sight.** A `Task` call shows as one tool card with the subagent's final report; the subagent's own messages are not shown.
- **Usage reads rely on an experimental SDK method.** Anthropic marks the structured usage method experimental; when it fails, the card falls back to the `/usage` text, read with reset times as local dates. Model names derive from the resolved model id.
- **Switching a chat to another route leaves its mirror tools registered** until the chat ends; they refuse every call they did not receive from Claude Code.
- **A chat needs a project folder on this device.** A chat without one ends its first turn with an error.
- **Hosted accounts need the sandbox jail and a provisioned binary.** Without `AVN_HOSTED_SANDBOX=1` the hosted bundle leaves the route off, and the Host's `claude` comes from `install-cli-providers.sh`, not from the card.
- **PTC tool mode is unsupported.** Under `mode: ptc` the registry refuses model-direct calls to mirror tools.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
