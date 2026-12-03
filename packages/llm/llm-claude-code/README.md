---
description: "Claude Code as an LLM route: each chat on one of its models drives the person's own Claude Code CLI, with its tool calls shown and approved in Aeven."
kind: "package-reference"
---

# @aeven/llm-claude-code

English | [中文](README.zh.md)

## Summary

`avn-llm-claude-code` registers a `claude-code` LLM route whose models run through Claude Code itself. A chat that selects one of them drives its own long-lived Claude Code CLI through the official Agent SDK, signed in with the person's own Claude account, in the chat's project folder. Claude Code's own system prompt, tools, CLAUDE.md files, skills, and settings apply, as they do in a terminal. Every Claude API response streams back as one step of the Aeven turn: text and thinking appear as they arrive, each tool call Claude Code makes appears as a tool card with the result it returned, and each permission question Claude Code asks reaches the person through the approval prompt. Choose it to let people use a Claude subscription they already pay for from Aeven, the way they would use Claude Code in a terminal.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

The route runs only on a local Host, such as the desktop app, never on the hosted version at chat.aeven.io; a desktop publishes its models through `avn-session-sync` (`publishedRoutes`), so a chat at chat.aeven.io that selects one moves to that desktop and runs there while it is on. The web application bundle mounts the route as `llm-claude-code`; the hosted bundle turns it off, because a process with one person's Claude sign-in cannot serve every account of a shared Host. Its models appear in the model picker under **Claude Code**. A chat switches to Claude Code by selecting one of them. The picker's Effort row offers the effort levels Claude Code lists for the selected model, plus a default row that leaves Claude Code's own default; a picked level applies to the chat's Claude Code session from the next request.

### Sign in

The route uses the Claude Code CLI that ships with the Agent SDK and the sign-in that CLI keeps for the person's user account, shared with `claude` in a terminal. The Claude card of the Subscriptions group, which `avn-subscription-auth` draws, signs in and out through the `claudeCodeAccount` service this package provides: it runs the CLI's `auth login --claudeai`, which opens the sign-in page in the default browser, and `auth logout`. The same card shows the plan limits and the usage-credit spend Claude Code reports, read through the SDK's structured usage method with the `/usage` text as the fallback, and the CLI's model list with a checkbox each; none of these reads calls the model. A chat whose CLI is not signed in ends its turn with an error that says so.

### Configuration

| Key | Default | Meaning |
|---|---|---|
| `route` | `claude-code` | Provider route name. |
| `displayName` | `Claude Code` | Route name in model pickers and settings. |
| `models` | `opus`, `sonnet`, `haiku` | Models offered until the CLI's own list is read at startup and after sign-in. |
| `permissionMode` | `default` | Permission mode each chat's Claude Code session starts in: `default`, `acceptEdits`, `auto`, `plan`, `dontAsk`, or `bypassPermissions`. |
| `env` | `{}` | Entries layered over the credential-scrubbed inherited environment of each CLI. |
| `disposeGraceMs` | `3000` | Grace before a CLI's process tree is killed. |
| `requestImagePixelBudget` | `4194304` | Total-pixel budget of each image sent to Claude Code. |
| `requestImageMaxBytes` | `1048576` | Encoded-byte target of each image, before base64 expansion. |
| `extraModels` | Claude Fable 5.2 (1M context) | Models appended to the CLI's list when it does not name them, such as one its staged rollout has not listed yet. |
| `modelSelectionFile` | `claude-code-model-selection.json` in the Aeven home | File holding the model ids switched off in Settings. |

### Approvals

Under every mode except `bypassPermissions`, Claude Code asks before an action its own settings do not already allow. Each question becomes one `ctx.approval.request` for the chat, attached to the tool call it concerns, so the person answers it in the usual approval prompt. An allowed answer lets that one call run; a rejection, withdrawal, or missing answerer denies it, and Claude Code reads the denial as the tool's result. `AskUserQuestion` is unavailable, because it waits on a terminal dialog.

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
| `src/queue.ts` | The queue between the CLI reader and the request that consumes it. |

### Request flow

A conversation request carries the chat's session id. The runtime looks up the chat's live session, or starts one in the chat's folder; a chat whose log holds an earlier assistant message from this route resumes that Claude session, whose id each message stores in its replay state. The runtime forwards only the messages the person wrote since the last assistant message or tool result, because Claude Code keeps its own conversation and builds its own context.

The CLI's messages are sorted as they arrive. Streaming events and turn results queue for the request; tool results from Claude Code's own tool runs resolve the matching mirror tool's wait. A request reads one Claude API response: content blocks stream out as text, reasoning, and tool-call chunks, and the step finishes at the response's end when it called tools, otherwise at the turn's result. The Aeven loop then dispatches each tool call to the chat's mirror tool of that name, which returns the result Claude Code produced, and the next request reads the next response.

A mirror tool is registered in the chat's agent scope the first time Claude Code uses that tool name, so no other chat sees it. Aborting a request or a mirror tool interrupts the Claude turn; the interrupted turn's late messages are skipped.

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

The Claude model sees what Claude Code sends it: Claude Code's system prompt, its tools, the folder's CLAUDE.md files and skills, and the conversation Claude Code keeps. From the Aeven chat it receives only the messages the person writes, with their images; the Aeven system prompt, Aeven tools, and context Aeven plugins add do not reach it. Each image goes as the attachment service's request version within `requestImagePixelBudget` and `requestImageMaxBytes`.

#### Token effect

Claude Code owns the context, compaction, and token use, and its subscription limits apply. The route reports no token usage to Aeven.

#### KV Cache effect

Claude Code manages its own prompt cache. Aeven-side prompt or tool-catalog changes do not affect it, because none of them reach the request.

### Mirror tools

#### What the model sees

A model of another route in the same chat would see each mirror tool Claude Code used, with a description saying only Claude Code can call it; calling one returns an error.

#### Token effect

One small schema per Claude Code tool name the chat has used, for requests of other routes only.

#### KV Cache effect

Registering a mirror tool changes the chat's tool catalog once per new tool name, which other routes' requests see as a catalog change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The session log mirrors Claude Code's conversation; it does not reconstruct the model request.** Claude Code's system prompt, its tool definitions, and the context it builds stay inside Claude Code. The log holds every message, tool call, and tool result the chat shows, and the Claude session id that continues it.
- **Claude Code's subagents run out of sight.** A `Task` call shows as one tool card with the subagent's final report; the subagent's own messages are not shown.
- **Usage reads rely on an experimental SDK method.** Anthropic marks the structured usage method experimental; when it fails, the card falls back to the `/usage` text, read with reset times as local dates. Model names derive from the resolved model id.
- **Switching a chat to another route leaves its mirror tools registered** until the chat ends; they refuse every call.
- **A chat needs a project folder on this device.** A chat without one ends its first turn with an error.
- **PTC tool mode is unsupported.** Under `mode: ptc` the registry refuses model-direct calls to mirror tools.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
