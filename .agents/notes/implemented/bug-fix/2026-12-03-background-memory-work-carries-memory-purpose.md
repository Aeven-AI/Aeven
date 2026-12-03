# Agent Note: Background memory work carries the `memory` purpose and retries

Status: implemented

English | [中文](2026-12-03-background-memory-work-carries-memory-purpose.zh.md)

## Problem

On 2026-12-03 a chat running on Claude Code learned nothing: every capture judgment, reflection, and procedure distillation failed with `llm_unavailable`. These calls ran outside any conversation turn but reached the route as ordinary requests, and the Claude Code route serves an ordinary request only as the chat's own conversation. A learning run that failed once was dropped, and a background write that never settled held its session's write queue indefinitely.

## Decision

`GenerateOptions.purpose` gains `memory`. The MemOS host bridge (`memory-memos/src/host-llm.ts`) sets it on every background call except the turn-start relevance judgment (`RECALL_RELEVANCE_OP`), which runs inside the recall budget and must fail fast; the tool-capability learner sets it on its learning and maintenance calls. A route that serves only live chats answers a purposed request once, as Claude Code already does for titles and compaction.

The learner retries a failed run `retries` times (default 2), waiting `retryDelayMs` (default 30 s) and doubling each time; dispose aborts the wait. MemOS auxiliary calls without their own deadline get `auxiliaryTimeoutMs` (default 120 s), and one background write holds its session queue for at most `writeTimeoutMs` (default 10 min) before the next write starts and the late one is logged when it settles.

## Alternatives considered

**Teach each route to recognise background callers.** Every route would need its own detection, and the purpose field already carries this distinction for titles and compaction.

**Send the relevance judgment with the `memory` purpose too.** A one-shot answer on Claude Code starts a process, about 2.5 s per call, which would hold the turn's start; refusing it lets recall fall back at once.

## Consequences

Learning and capture work on every route, including Claude Code, at the cost of a one-shot model call per background job on routes that answer purposed requests that way. A run that fails transiently is retried instead of lost. A learner that is shut down while a job waits still drops that job; moving the queue into a host-level service that persists pending jobs is deferred.
