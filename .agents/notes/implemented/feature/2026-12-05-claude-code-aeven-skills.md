# Agent Note: Æven skills in Claude Code chats

Status: implemented

English | [中文](2026-12-05-claude-code-aeven-skills.zh.md)

## Problem

A chat on a Claude Code model was asked for a three-second film. The model spent 28 of the turn's 70 seconds and ten round trips searching the disk for the motion skill, and found its text only because the chat's folder was this repository. Models that run in Æven's own loop load the skill in one call. Two choices of the [Claude Code chat route](2026-12-02-claude-code-chat-route.md) caused the difference for every Æven skill:

- **No `skill` tool.** `bridgeExcludedTools` withheld `skill` because Claude Code loads the skills of its own folders, but those are not the skills `ctx.skills` holds: the bundled ones such as `motion`, `cv` and `slides`, the account's, and the connectors'.
- **No catalog.** The route forwarded only messages the person wrote, so the catalog `avn-tool-skill` logs, and the `<skill_content>` message a `/name` gesture adds, never reached Claude Code.

## Decision

- **`skill` reaches Claude Code** as `mcp__aeven__skill`: the default `bridgeExcludedTools` no longer names it.
- **The route forwards skill messages with the person's message.** `newPersonInput` sends the pending messages whose source is `skill-invocation` and the newest pending `skill-catalog`, in log order. Each opens with one route-owned note: tools of the app that the message or a skill names are called as `mcp__aeven__<name>`, and Claude Code's own Skill tool does not load these skills. The catalog's text stays the text every model reads.
- **A catalog Claude Code missed goes with the next message.** The newest catalog before the pending input counts as received only when it was logged beside a message the person wrote and this route answered next. One another route answered, or one logged between two steps of a turn, is sent first with the person's next message. The rule reads the log only, so a restarted Host and a resumed Claude Code session reach the same answer.
- **Nothing is sent between the steps of a turn.** A turn of Claude Code is one stream; a catalog that changes inside it waits for the person's next message.
- **A chat that may write its folder does not ask before file edits.** In the same test the chat waited on a "Claude Code wants to use Write" approval, while Æven's own `write` tool wrote the folder without asking under the same `workspace-write` sandbox mode. The route now runs such a chat under `workspaceWritePermissionMode`, by default Claude Code's `acceptEdits`; a `read-only` chat keeps `permissionMode`.

## Alternatives considered

- **Render the catalog again inside the route with `mcp__aeven__skill` in its text.** Rejected: the route would own a second copy of the catalog's wording and would have to parse `avn-tool-skill`'s source fields.
- **Put the catalog in the Claude Code session's system prompt.** Rejected: the prompt is fixed when the session starts, and the catalog changes with the account's skills.
- **Send a changed catalog between the steps of a turn.** Rejected: input sent while Claude Code is answering starts another turn inside its stream.

## Consequences

Other context Æven plugins add, such as the persona and recalled memory, still does not reach Claude Code. A skill that Claude Code's folders and `ctx.skills` both hold appears in both lists.
