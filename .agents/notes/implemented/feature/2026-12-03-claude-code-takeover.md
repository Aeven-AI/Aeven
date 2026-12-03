# Agent Note: Claude Code taking over a chat from another model

Status: implemented

English | [中文](2026-12-03-claude-code-takeover.zh.md)

## Problem

A chat ran on Codex until the ChatGPT plan's usage limit stopped it; the person then selected Claude Code (Opus) and wrote "continue". Four faults of the [Claude Code chat route](2026-12-02-claude-code-chat-route.md) left the chat unable to work:

- **No history.** A new Claude Code session received only the newest person message, so Claude answered "I can't see our earlier conversation" and searched the disk for the task the chat had held.
- **Full access rejected everything.** The person ran `/permission danger-full-access`, which sets the `never` approval policy. Aeven's own tools under that preset run without asking, but Claude Code kept asking under its `default` mode, and `never` rejected every question within 0 ms. The denial read "The person declined this action", which the person had not done.
- **No Aeven tools.** The task drove the in-app browser with `preview_*` tools and kept a goal and a to-do list. Claude Code had none of them, so it could not continue the search or clear the to-dos the person asked it to remove.
- **Unexplained failures.** Later questions failed before anyone was asked, and the denial said only "The approval request failed", with the cause in a log line the person never sees.

## Decision

- **Hand-off message.** When another route answered in the chat since Claude Code last did, the request sends one message before the person's input: the conversation since Claude Code's last answer, holding person messages, assistant text, tool calls, and tool results, the newest part kept within `handoffMaxChars`, each tool text within `handoffToolTextMaxChars`. It is rendered from logged messages only, so the model-visible input stays reconstructable from the session log.
- **Permission mode follows the sandbox mode.** A chat whose sandbox mode is `danger-full-access` runs `bypassPermissions`; a narrower one runs the configured `permissionMode`. Every request reads the mode and switches the live CLI through `setPermissionMode`, so a preset change takes effect on the next message. Every CLI starts with `allowDangerouslySkipPermissions` so the switch is accepted.
- **Aeven's tools reach Claude Code.** Each chat's Claude Code session connects to an in-process MCP server, `aeven`, that offers the tools of the chat's request except `bridgeExcludedTools` (tools Claude Code has its own of, and tools that serve another model's loop) and the chat's mirror tools. A call of `mcp__aeven__<name>` streams to the Aeven loop as a call of `<name>`, so the Aeven tool runs through its normal pipeline with its approvals and cards, and the result the loop logs answers the MCP call, matched by the tool-use id Claude Code sends in the call's `_meta` (`claudecode/toolUseId`). Claude Code's own plan tools are left out while `todo_write` is offered, so the to-do panel stays the chat's one plan.
- **Denials name their cause.** A rejection under the `never` policy says the policy turned it down and nobody was asked; a failed request carries the error's message.

## Alternatives considered

- **Ask under `never` instead of rejecting.** Rejected: `never` is the strict stance for unattended runs, and the full-access preset already says what the person wants.
- **Restart the CLI on a permission change.** Rejected: it drops the running Claude turn, while `setPermissionMode` switches the live process.
- **Run the Aeven tool inside the MCP handler.** Rejected: it would bypass the loop's tool pipeline, so approvals, sandbox resolution, and tool cards would differ from every other route.
- **Pass the other model's raw messages.** Rejected: Claude Code builds its own request, and tool-call ids of another provider mean nothing to it; a text transcript carries the content.

## Consequences

Claude Code finds Aeven's tools through its own tool search, as it does other MCP tools, and the hand-off message tells it that the earlier model's Aeven tool calls are calls it can make as `mcp__aeven__<name>`. Context Aeven plugins add, such as the runtime snapshot and memory recall, still does not reach it. The cause of the turn-16 "approval request failed" in the reported chat stays unconfirmed, because no Host log of it survived; the next occurrence shows its error in the tool result.

## Verification

In a chat on a Codex or DeepSeek model with a few turns, select a Claude Code model and write "continue": Claude's reply refers to the earlier task. Run `/permission danger-full-access` and ask for a shell command: it runs without an approval prompt. Switch back to the workspace-write preset: the next command asks again. Ask Claude to clear the to-dos: it calls `mcp__aeven__todo_write`, the call shows as an Aeven to-do card, and the panel empties. Ask it to open a site in the in-app browser: it calls `mcp__aeven__preview_navigate` and the pane moves.
