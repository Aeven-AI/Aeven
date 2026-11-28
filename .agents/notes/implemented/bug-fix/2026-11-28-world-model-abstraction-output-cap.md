# Agent Note: World-model abstraction and skill crystallization keep their own output cap on the shared model

Status: implemented

English | [中文](2026-11-28-world-model-abstraction-output-cap.zh.md)

## Problem

On the hosted Host, MemOS world-model abstraction failed for almost every cluster with `Aeven host LLM reached the token cap before completing`: 1,240 failed calls in one `hosted.log`, and 138 of 147 L3 runs created no world model. Each failed call spent 1,024 output tokens of the account's inference and its answer was discarded. One account's database held 317 retry records, all with reason `llm_failed`, of which 143 had reached the quarantine that follows four failures. Skill crystallization failed the same way ten times.

MemOS gives `l3Llm` and `skillEvolver` a default output cap of 4,096 tokens, but builds their clients only when a slot names its own provider and model. Aeven leaves both blank and routes every MemOS call through the session's model, so abstraction and crystallization ran on the shared client and its 1,024-token cap, which their JSON answers exceed.

## Decision

A slot that names no model runs on the shared provider and model with its own `maxTokens` and `timeoutMs`. `sharedWithSlotLimits` in the vendored `core/llm/slot-limits.ts` returns those settings, and `core/pipeline/memory-core.ts` builds the slot's client from them when the shared client exists. The caps stay MemOS configuration (`l3Llm.maxTokens`, `skillEvolver.maxTokens` in `config.yaml`).

`RETRY_STATE_VERSION` in `core/memory/l3/l3.ts` becomes 3, and a retry record of an earlier version reads as no record. Records written under the 1,024-token cap would otherwise keep 143 clusters of that account quarantined after the cap is fixed. [vendor/README.md](../../../../vendor/README.md) logs both as local modification 43.

## Alternatives considered

- **Raise `llm.maxTokens` for every MemOS call.** Rejected: the summarizer, scorers, and classifiers run during or right after a turn and rely on the small cap to bound a runaway answer.
- **Set `l3Llm.provider` to `host` from `@aeven/memory-memos`.** Rejected: the slot schemas do not admit the `host` provider and the client is built only for a named model, so it needs a placeholder model name and a cast.
- **Clear the retry records with a one-time script on each device.** Rejected: every device and every account holds its own records, and the version check clears them wherever the fixed code first runs.

## Consequences

Abstraction and crystallization answers may use up to 4,096 output tokens; calls that fit in 1,024 cost the same as before. After the update each account retries the clusters it had backed off or quarantined, once, through the background LLM limit. The slot clients record their status under the shared `llm` role and keep their own circuit breaker. `tests/slot-limits.spec.ts` covers the slot settings, the cap that reaches the host bridge, and the retry-record version.
