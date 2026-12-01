# Agent Note: Æven ships no telemetry

Status: implemented

English | [中文](2026-12-01-remove-all-telemetry.zh.md)

## Problem

Æven's product stance is that the app reports nothing about its users: no conversation content, usage events, or installation identifier leaves the machine for telemetry. The upstream harness Æven inherits did not meet that stance. The shared base mounted an OpenTelemetry session exporter whose default mode was `FEEDBACK_ONLY`: recording `/feedback` posted the raw, unredacted session log (message text, tool arguments and results, workspace paths) to DeepSeek's `https://harness-telemetry.deepseeksvc.com/v1/logs` collector. A persistent anonymous id stored at `$AVN_HOME/.anonymous-user-id` rode every DeepSeek and Aeven gateway request as `x-aeven-user-id`, so every model request from one installation could be correlated. The Cua driver provider exposed a switch that let the driver report usage to Cua, the Claude Code subagent ran with its CLI's own usage and error reporting on, and the vendored memory Viewer offered an "Enable anonymous usage stats" toggle. Each surface was a default or an option that sent data off the machine for purposes other than serving the user's request.

## Decision

Æven ships no telemetry. No profile mounts a usage-reporting backend, and no package offers one to mount.

### Removed surfaces

1. **Session telemetry.** The packages `@aeven/session-telemetry`, `@aeven/session-telemetry-otel`, and `@aeven/anonymous-user-id` are deleted, and the `session-telemetry-otel` row is gone from the `avn-base` patch. No `ctx.sessionTelemetry` service or `session-telemetry/record` waterfall exists, the CLI profile boot reads no `AVN_TELEMETRY_MODE`, `AVN_TELEMETRY_OTLP_URL`, or `AVN_TELEMETRY_DISABLED`, and nothing creates `$AVN_HOME/.anonymous-user-id`.
2. **`/feedback`.** [`avn-command-feedback`](../../../../packages/feedback/command-feedback/README.md) records the remark as a `feedback/record` session event and acknowledges with `Feedback recorded for session <id>.`. The acknowledgement carries no anonymous id and no sharing disclosure, and nothing is sent off the machine.
3. **LLM request headers.** [`avn-llm-deepseek`](../../../../packages/llm/llm-deepseek/README.md) and [`avn-llm-aeven`](../../../../packages/llm/llm-aeven/README.md) send `user-agent`, `x-aeven-session-id`, and `x-aeven-compact` as documented in the [wire extensions](../../../../docs/deepseek-llm-api-wire-extensions.md); they send no `x-aeven-user-id`.
4. **Claude Code subagent reporting.** [`avn-subagent-claude-code`](../../../../packages/subagent/subagent-claude-code/README.md) sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` on every child after the inherited and configured environment, so no setting re-enables the CLI's telemetry and error reporting.
5. **Cua driver usage reporting.** [`avn-computer-use-cua-driver-mcp`](../../../../packages/computer-use/computer-use-cua-driver-mcp/README.md) has no `telemetry` option; every driver launch sets `DO_NOT_TRACK=1`.
6. **Vendored MemOS.** The vendored MemOS memory core has its ARMS telemetry module removed, and its prebuilt Viewer shows no usage-stats setting and sends no open ping; [vendor/README.md](../../../../vendor/README.md) logs the local modifications.

### Superseded notes

This note supersedes, and the same change archives, these implemented notes: [OTel session-telemetry revival](../../archived/feature/2026-07-23-session-telemetry-otel-revival.md), [telemetry anonymous user id](../../archived/feature/2026-07-31-telemetry-anonymous-user-id.md), [Web telemetry default mount](../../archived/feature/2026-07-31-web-telemetry-default-mount.md), [feedback-gated session telemetry](../../archived/feature/2026-08-05-feedback-gated-session-telemetry.md), [buffer-free feedback telemetry](../../archived/simplification/2026-08-06-buffer-free-feedback-telemetry.md), [shared feedback/telemetry user id](../../archived/architecture/2026-08-07-shared-feedback-telemetry-user-id.md), [feedback acknowledgement sharing disclosure](../../archived/feature/2026-08-07-feedback-acknowledgement-sharing-disclosure.md), [telemetry default off](../../archived/feature/2026-08-10-telemetry-default-off.md), [DeepSeek request user-id header](../../archived/feature/2026-08-11-deepseek-request-user-id-header.md), and [feedback-gated telemetry default](../../archived/feature/2026-08-25-feedback-gated-telemetry-default.md).

## Alternatives considered

**Keep the exporter and default it to `DISABLED`.** Rejected: an off-by-default collector still ships a working upload path to a third-party endpoint, environment switches that one variable flips, and a feedback acknowledgement that describes sharing policy. The stance is that Æven does not collect, not that collection is off.

**Point the exporter at an Æven-owned collector.** Rejected: it changes who receives the session log, not whether the log leaves the machine, and it would make Æven responsible for storing raw conversations no user asked to send.

**Keep the anonymous id for request correlation only.** Rejected: a stable per-installation id on every model request is a tracking identifier regardless of which feature reads it. Requests within one session remain correlatable through `x-aeven-session-id`, which identifies a conversation rather than an installation.

**Keep the Cua `telemetry` option for users who want to help Cua.** Rejected: an Æven-exposed switch that sends usage data to a third party contradicts the stance. A user who wants to report to Cua can run the driver outside Æven.

## Consequences

- No Æven code path posts session content, usage events, or an installation identifier anywhere for telemetry. Page-view analytics on the hosted site (`googleAnalyticsId` in [`@aeven/hosted-app`](../../../../packages/bundle/hosted-app/README.md), the same property as the aeven.io website) is site analytics, not product telemetry, and stays. The only network traffic is what the user's request needs: model calls, tools the model runs, connectors the user enabled, and account sync the user signed in to.
- `/feedback` remarks stay in the local session log. Nobody receives them unless the user shares the session; a future feedback channel needs its own explicit, per-report consent design and a new Agent Note.
- Maintainers lose the session uploads that made `/feedback` reports diagnosable and the per-installation correlation of gateway requests. Debugging a user report needs the user to share the relevant session.
- [`avn-session-log-deepseek`](../../../../packages/session/session-log-deepseek/README.md) stays mounted with `enabled: false`. It is a provider-request contribution that a deployment opts into to send Session-log suffixes to the official DeepSeek API, not an analytics channel, and no shipped profile enables it.
- Reintroducing any telemetry requires a new Agent Note that reverses this decision.
