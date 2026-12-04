# Agent Note: Switching a chat away from Claude Code mid-turn

Status: implemented

English | [中文](2026-12-04-claude-code-route-switch-mid-turn.zh.md)

## Problem

A person asked a chat on the [Claude Code chat route](../feature/2026-12-02-claude-code-chat-route.md) to compress a film with ffmpeg and, six seconds into the turn, selected Aeven-1.0-Flash. The Aeven loop ended the Claude Code step after its first tool call and sent the next request to Flash. Two faults followed:

- **Claude Code kept working unseen.** The CLI's turn was never interrupted, so it ran the two-pass encode and wrote its reply; neither reached the chat, and its late messages stayed queued for the chat's next Claude Code request.
- **The turn hung.** Flash, reading the Claude Code calls in its history, called the `Bash` mirror tool. The chat's Claude Code session was still alive, so the mirror waited for a result Claude Code would never produce for a call it never made, until the person stopped the turn.

## Decision

- **A mirror waits only for Claude Code's own calls.** `ClaudeCodeSession` records each call of Claude Code's own tools it streams and forgets it once a mirror takes its result. `ClaudeCodeRuntime.toolOutcome` refuses any other call at once with "Only Claude Code can run `<name>`. Switch this chat back to a Claude Code model.", whether or not the chat's Claude Code session is alive.
- **A request to another route interrupts the Claude turn.** The per-chat `session/event` listener that delivers bridged tool results also watches `request/header`: a header naming another provider interrupts the chat's running Claude turn, and the interrupted turn's late messages are skipped as for any interrupt.

## Alternatives considered

**Interrupting on `model/selection`.** The selection is logged as soon as the person picks a model, which would stop Claude Code earliest, but the Aeven loop may still be reading a Claude Code step or waiting on a mirror for that step's tool calls; interrupting then strands those reads. The request header of the next step is logged only after that step's tools settled, so no read is open when it interrupts.

**Disposing the Claude Code session on a switch.** It would also stop the turn, but it ends the CLI process and its loaded context, so switching back would pay a cold start; an interrupt keeps the session for the next Claude Code request.

**Hiding mirror tools from other routes' requests.** It removes the temptation, but a model can still name a tool from its history, and enforcement belongs in the executor; the mirror's refusal covers every caller.

## Consequences

The switch interrupts at the next request header, not at the selection, so Claude Code can keep running while the new route compacts the conversation before its first request (47 s in the reported chat). Another route's call of a Claude Code tool name fails immediately, and the model reads that it should use its own tools.

## Verification

`packages/llm/llm-claude-code/tests/runtime.spec.ts` drives the runtime against a scripted Agent SDK query: Claude Code's own call returns its result, a call of the `Bash` mirror from another model is refused while the session lives, a result already taken cannot be awaited twice, a request header for another route interrupts the Claude turn while one for the route does not, and disposing the chat removes the listener. Without the change, the refusal cases hang and the interrupt case fails.
