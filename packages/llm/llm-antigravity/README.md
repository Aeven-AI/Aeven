---
description: "Google Antigravity as an optional LLM route: detects or installs the official agy CLI on demand and drives ACP sessions on the user's Google subscription."
kind: "package-reference"
---

# @aeven/llm-antigravity

English | [中文](README.zh.md)

## Summary

`avn-llm-antigravity` registers an `antigravity` LLM route whose models run through Google's official Antigravity CLI. A chat that selects one of them drives its own session of `agy acp`, the CLI's Agent Client Protocol server over JSON-RPC stdio, signed in with the person's own Google account, in the chat's project folder. Antigravity's own system prompt and tools apply, and Aeven's own tools for the chat, such as connected accounts, skills, the in-app browser, and the to-do panel, reach it through the `aeven` MCP server. Text and thinking stream back as they arrive, each tool call Antigravity makes appears as a tool card with the result it returned, and each permission question it asks reaches the person through the approval prompt. The CLI is not part of Aeven's installer: the route detects an installed `agy` or downloads and verifies the official binary when the person connects Antigravity in Settings. Choose it to let people use a Google Antigravity subscription from Aeven.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The web application bundle mounts the route as `llm-antigravity`. Its models appear in the model picker under **Antigravity** once the CLI is installed and signed in, and a chat switches to Antigravity by selecting one of them. The picker's Effort row offers the effort levels `agy models` lists for the selected model; a picked level applies to the chat's session from the next request. The hosted bundle mounts the route only when `AVN_HOSTED_SANDBOX=1`, with `accounts: true` and `sandboxed: true`: each signed-in account gets its own sign-in, model selection, and sessions, and each `agy` call, sign-in and model listing included, runs inside that account's sandbox jail.

### Install and sign in

The route runs the first `agy` it finds: `binaryPath` when configured, Aeven's managed copy in `managedDir`, then `~/.local/bin` (`%LOCALAPPDATA%\agy\bin` on Windows) and `PATH`. When none is installed, the Antigravity card of the Subscriptions group, which `avn-subscription-auth` draws, offers to install it: the route fetches Google's release manifest for the platform from `manifestBaseUrl`, downloads the archive, verifies its SHA-512 digest, and installs the binary into `managedDir`. The card can remove the managed copy again; a binary installed outside Aeven is left alone.

The card signs in and out through the `antigravityAccount` service this package provides. Sign-in runs `agy login`, which opens Google's sign-in page in the default browser; with `--no-browser`, which a hosted Host always uses, the route captures the OAuth URL the CLI prints, the card shows it as a link, and the person pastes the authorization code back. Sign-out runs `agy logout`. The card also lists the models `agy models` reports with a checkbox each and the quota windows `agy usage --json` reports; neither read calls a model. A chat whose CLI is not signed in ends its turn with an error that names the Antigravity card.

On a hosted Host each account's CLI state lives in its own profile directory, `<accountsRoot>/<owner>/.aeven-cli/antigravity`, passed to the CLI as `HOME`. The binary comes from `packages/sandbox/sandbox-jail/host/install-cli-providers.sh`, so install and uninstall are refused there.

### Configuration

| Key | Default | Meaning |
|---|---|---|
| `route` | `antigravity` | Provider route name. |
| `displayName` | `Antigravity` | Route name in model pickers and settings. |
| `binaryPath` | unset | `agy` executable used before managed and `PATH` detection. |
| `managedDir` | `antigravity/bin` in the Aeven home | Directory of Aeven's managed `agy`. |
| `manifestBaseUrl` | Google's CLI updater | Base URL serving `/manifests/<platform>.json`. |
| `profileHome` | unset | Isolated `HOME` for the CLI's Google sign-in and state on a single-account Host. |
| `accounts` | `false` | Keep sign-in, model selection, and sessions per signed-in Aeven account. |
| `accountsRoot` | unset | Sandbox accounts root holding each account's profile directory; without it profiles live in each account's Aeven home. |
| `sandboxed` | `false` | Confine each `agy` call in the account's `ctx.sandbox` jail and serve the bridge over a Unix socket. |
| `bridgeRelayScript` | `/opt/aeven-sandbox/shim/aeven-mcp-relay.mjs` | Relay script visible inside the jail when `sandboxed` is true. |
| `bridgeNodePath` | `/usr/bin/node` | Node.js executable visible inside the jail when `sandboxed` is true. |
| `modelSelectionFile` | `antigravity-model-selection.json` in the Aeven home | File holding the model ids switched off in Settings. |
| `permissionMode` | `default` | ACP mode of a chat whose sandbox mode is `read-only`: `default`, `accept-edits`, `auto`, or `plan`. |
| `workspaceWritePermissionMode` | `accept-edits` | ACP mode of a chat whose sandbox mode is `workspace-write`; the same values. |
| `env` | `{}` | Entries layered over the scrubbed inherited environment of each CLI. |
| `disposeGraceMs` | `3000` | Grace before a CLI's process tree is killed. |
| `idleTimeoutMs` | `120000` | Time without a live chat session before the shared `agy acp` process exits. |
| `disableTelemetry` | `true` | Start `agy acp` with `--disable-telemetry`. |
| `requestImagePixelBudget` | `4194304` | Total-pixel budget of each image sent to Antigravity. |
| `requestImageMaxBytes` | `1048576` | Encoded-byte target of each image, before base64 expansion. |
| `handoffMaxChars` | `200000` | Characters of the earlier conversation handed to Antigravity when it takes a chat over from another model; the oldest part goes first. |
| `handoffToolTextMaxChars` | `2000` | Characters of each tool call's arguments and each tool result in that conversation. |
| `bridgeExcludedTools` | shell, file, search, web, subagent, plan-mode, job, worktree, and git tools | Aeven tools never offered to Antigravity, because it has its own tool for the work or they serve another model's loop. |

### Approvals

A chat whose sandbox mode is `danger-full-access` runs ACP mode `auto`. A chat whose sandbox mode is `workspace-write` runs `workspaceWritePermissionMode`, and any other chat runs `permissionMode`. The mode is read on every request, so switching the chat's permission preset takes effect on its next message. Each `session/request_permission` from `agy acp` becomes one `ctx.approval.request` for the chat, attached to the tool call it concerns and offering a session approval scoped `antigravity:<tool>`. An allowed-once answer selects the CLI's `allow_once` option; a rejection, or a chat without an approval service, selects `reject_once`. A call of a bridged Aeven tool is allowed without a question, because Aeven's own tool pipeline asks the person whenever that tool needs approval.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

### Source map

| File | Owns |
|---|---|
| `src/index.ts` | Configuration, the route's adapter, the per-account registry, and plugin lifecycle. |
| `src/account.ts` | Install state, sign-in, model discovery and selection, and quota reads. |
| `src/runtime-installer.ts` | Binary detection and the verified download of the official release. |
| `src/acp-client.ts` | The JSON-RPC client of one `agy acp` process shared by every chat session. |
| `src/runtime.ts` | One ACP session per chat: input selection, resume, permission routing, bridge mounting, mirror tools, idle shutdown, and one-shot auxiliary answers. |
| `src/session.ts` | Translation of ACP `session/update` notifications into Aeven steps. |
| `src/bridge.ts` | The MCP server that offers Aeven's tools to Antigravity and answers each call with the result the Aeven loop logged. |
| `src/tools.ts` | Mirror tools and their cards. |
| `src/queue.ts` | The queue between the ACP reader and the request that consumes it. |

### Request flow

The first conversation request starts one `agy acp` process for the route, or for the account on a hosted Host, and every chat opens its own ACP session on it; once no session is live for `idleTimeoutMs`, the process exits. A chat whose log holds an earlier assistant message from this route resumes that ACP session through `session/resume`, whose id each message stores in its replay state; a session the CLI no longer knows opens a new one. The runtime sends only the messages the person wrote since the last assistant message or tool result, because Antigravity keeps its own conversation. When another route answered in the chat since this route last did, the person's messages are preceded by one hand-off message: the conversation since this route's last answer, the newest part kept within `handoffMaxChars`.

`session/update` notifications stream out as text, reasoning, and tool-call chunks. A step ends at each tool call or at the prompt turn's end. The Aeven loop dispatches a call of Antigravity's own tool to the chat's mirror tool of that name, which returns the result Antigravity reported, and the next request reads on. A mirror tool is registered in the chat's agent scope the first time Antigravity uses that tool name, so no other chat sees it.

Each chat's ACP session connects to one MCP server named `aeven`: a Streamable HTTP server on loopback with a per-chat bearer token, or, under `sandboxed`, a stdio relay inside the jail that forwards to a per-chat Unix socket. It offers the tools of the chat, including deferred `mcp__*` connectors and `skill`, except `bridgeExcludedTools` and the chat's mirror tools, refreshed on every request. Antigravity calls them through `call_mcp_tool`; the call streams to the Aeven loop under the Aeven tool's own name, the loop runs it through its normal pipeline, approvals and cards included, and the logged result answers the MCP call, matched by tool name and arguments, else by tool name. A request of the chat to another route, logged as a request header naming that route, cancels the turn.

Auxiliary requests — session titles and compaction — run `agy -p` once with the request's system prompt and transcript.

No runtime invariant companion is published; the package owns no relationship that a second observation could contradict: each chat's ACP session, bridge, and mirror tools live in its agent scope and end with it, and the route, tool, and service registrations are owned by their registries.

-----

<a id="further-exploration"></a>
## Further Exploration

- [`avn-llm-claude-code`](../llm-claude-code/README.md) — the sibling route for Claude Code; this package follows its hand-off, bridge, and mirror-tool design.
- [`avn-llm`](../llm/README.md) — the adapter contract and stream vocabulary this route implements.
- [`avn-user-approval`](../../interaction/user-approval/README.md) — the approval service permission questions go through.

-----

<a id="model-experience"></a>
## Model Experience

### Antigravity chat

#### What the model sees

The model sees what Antigravity sends it: Antigravity's system prompt, its tools, and the conversation `agy acp` keeps. From the Aeven chat it receives the messages the person writes, with their images, and, when it takes the chat over from another route, one hand-off message holding the conversation that route held, which names the `aeven` MCP server for the app's tools. It also receives the chat's skill catalog and each skill the person invoked, sent with the person's message and opened by a note that tools of the app, `skill` included, are called on the `aeven` MCP server; a catalog logged between two steps of a turn or answered by another route goes with the person's next message. Aeven's tools reach it through the `aeven` MCP server, whose instructions name the connected accounts, skills, in-app browser, Files view, and to-do panel; the Aeven system prompt and other context Aeven plugins add do not reach it. Each image goes as the attachment service's request version within `requestImagePixelBudget` and `requestImageMaxBytes`.

#### Token effect

Antigravity owns the context and token use, and its subscription quotas apply. The route reports no token usage to Aeven. Taking a chat over from another route adds one hand-off message of at most `handoffMaxChars` characters of conversation. The skill catalog adds one message per catalog the chat publishes, and each skill message carries a one-sentence note.

#### KV Cache effect

Antigravity manages its own prompt caching. Aeven-side prompt changes do not affect it, because they do not reach the request; a change to the chat's offered Aeven tools changes the `aeven` server's tool list.

### Mirror tools

#### What the model sees

A model of another route in the same chat would see each mirror tool Antigravity used, with a description saying only Antigravity can call it; calling one returns an error at once.

#### Token effect

One small schema per Antigravity tool name the chat has used, for requests of other routes only.

#### KV Cache effect

Registering a mirror tool changes the chat's tool catalog once per new tool name, which other routes' requests see as a catalog change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The session log mirrors Antigravity's conversation; it does not reconstruct the model request.** Antigravity's system prompt, tool definitions, and context stay inside the CLI. The log holds every message, tool call, and tool result the chat shows, and the ACP session id that continues it.
- **Models come from `agy models`.** Until the CLI is installed and signed in, the route offers no models; model and effort names are parsed from the command's text output.
- **Bridged results are matched by tool name and arguments.** ACP tool calls carry no id the MCP call repeats, so a call with no exact match takes the oldest pending call of the same tool name, and two identical calls in flight are answered in order.
- **Hosted accounts need the sandbox jail and a provisioned binary.** Without `AVN_HOSTED_SANDBOX=1` the hosted bundle leaves the route off, and the Host's `agy`, Node.js, and relay script come from `install-cli-providers.sh`.
- **A chat needs a project folder on this device.** A chat without one ends its first turn with an error.
- **Switching a chat to another route leaves its mirror tools registered** until the chat ends; they refuse every call they did not receive from Antigravity.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
