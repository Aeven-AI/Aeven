# Agent Note: Antigravity Hashed MCP Bridge Name and Overlapping Prompt Sync

Status: implemented

English | [中文](2026-12-14-antigravity-bridge-hash-and-steering-sync.zh.md)

## Problem

In an Antigravity (`agy acp`) session, `agy` aliases each per-session MCP server with a hex hash suffix such as `aeven_b640157f`. `unwrapBridgeCall` checked only the literal name `aeven`, so bridged tool calls like `skill` were misclassified as Antigravity's own tools: `handlePermission` asked for a duplicate approval, `bridge.expect()` was never called, and the HTTP MCP `tools/call` deadlocked until `agy`'s 3-minute timeout expired. When the user sent a mid-turn steering message while a prompt was still open, `AntigravitySession` tracked `turnOpen` as a single boolean and pushed `turn-end` as soon as the first prompt resolved, ending the Aeven turn with `content: []` and leaving the second prompt's events and stale `turn-end` out of phase for every later turn. Adjacent text prompt blocks were also concatenated without separators by `agy acp`, and buffered parallel tool calls were split into one step per call.

## Decision

`unwrapBridgeCall` in `@aeven/llm-antigravity` now matches both `aeven` and `aeven_<hex>` (and `mcp__aeven_<hex>__<tool>`), including permission payloads where `name` is omitted and `rawInput` carries the `ServerName`/`ToolName` envelope. `AntigravitySession` counts in-flight `session/prompt` RPCs (`activePrompts`) and emits `turn-end` only when the last in-flight prompt finishes; `readStep` also batches immediately buffered parallel `tool-call` updates into one step via `AsyncQueue.peek()`. `AntigravityRuntime` joins adjacent text prompt blocks with `\n\n` via `joinPromptTextBlocks` and deduplicates concurrent `handlePermission` calls for the same `sessionId:toolCallId`.

## Alternatives considered

**Cancel the in-flight `session/prompt` before sending a steering prompt.** Rejected because `agy acp` queues and executes the steering prompt cleanly after the active turn; cancelling would discard in-progress work unnecessarily.

**Match any `aeven_*` server name prefix.** Rejected because a user could configure an unrelated MCP server starting with `aeven_`; restricting the suffix to hexadecimal digits matches `agy`'s session-scoped alias format without catching unrelated servers.

## Consequences

Bridged Aeven tools (`skill`, connectors, `preview_*`) route through Aeven's tool pipeline instead of hanging for 3 minutes, mid-turn steering messages no longer desynchronize subsequent turns into empty `content: []` replies, and parallel Antigravity tool calls surface together in a single Aeven step.
