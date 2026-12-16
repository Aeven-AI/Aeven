---
description: "Reports when a conversation wants its owner's attention to the Aeven API, which notifies the owner's devices unless one of them shows that conversation."
kind: "package-reference"
---

# @aeven/push-notify

English | [中文](README.zh.md)

## Summary

`@aeven/push-notify` tells the Aeven API when a conversation this Host runs wants its owner's attention. It sends `POST /api/cloud/push/notify` under the conversation owner's Aeven credential, with the conversation id, its title, a preview and one of four moments:

- **finished**: the agent went idle after a turn that ended `completed` or `max-tokens`;
- **failed**: the agent went idle after a turn that ended `error` or `blocked`, or a bot run failed;
- **needs-input**: an approval, question or location request stayed unanswered for `inputGraceMs`;
- **bot-finished**: a bot run succeeded and has something to report.

The preview is plain text of at most `previewChars` characters, with Markdown, code blocks and images removed: the start of the turn's last reply for finished and bot-finished, and the first question or the approval's reason for needs-input. A failed moment and a location request carry none.

The API decides delivery. It holds each device's push registration, holds a notification back while the owner looks at that conversation on one of their devices, and words the line a notification shows in the owner's language, around the preview.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The `avn-web-app` bundle mounts it with `apiUrl` from `AEVEN_API_URL`, so desktop Hosts report under the signed-in account's `AEVEN_TOKEN`. The `avn-hosted-app` bundle restates the row with `credentialRefs: [AEVEN_REFRESH_TOKEN, AEVEN_TOKEN]`, so a hosted Host still reports after the account's last page has closed.

### Configuration

| Field | Default | Effect |
| --- | --- | --- |
| `apiUrl` | required | Aeven API origin the reports go to. |
| `credentialRefs` | `[AEVEN_TOKEN]` | Credentials holding each owner's Aeven session, presented in order until the API stops answering `401`. An owner with none is not reported. |
| `inputGraceMs` | `3000` | Milliseconds a request stays unanswered before it reports needs-input. Answers a policy gives settle inside it. |
| `requestTimeoutMs` | `10000` | Milliseconds one report may take before it is abandoned. |
| `previewChars` | `180` | Most characters of a report's preview, ellipsis included; at most the API's `300`. |

### What reports nothing

A turn the reader stopped, a turn closed after a crash, a turn-end kind another plugin adds, a bot run with nothing to report (`quiet`) and a bot run its owner stopped report nothing. Replicas of another device's conversations and subagent conversations never report: the device or parent that runs them does. While a bot run executes in a conversation, the conversation's own idle moment is left to the run's settlement, so a run reports once.

-----

<a id="model-experience"></a>
## Model Experience

None, as the plugin reports conversation moments to the Aeven API from session and agent events and registers no tool, schema, or prompt section.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Reports are not retried**: a report the API does not answer within `requestTimeoutMs` is dropped and logged; the moment is not reported again.
- **needs-input is a time rule**: a request a slow automated answerer settles after `inputGraceMs` reports needs-input although no person was asked.
- **Invariant omission** — No invariant companion is published because the plugin keeps no state another observer could contradict: each report is sent once from the event that caused it, and the Aeven API owns delivery.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The API routes are `/api/cloud/push/*` on servers/node; the clients' side is `@aeven/client-ui-push`. Design: `.agents/notes/implemented/feature/2026-12-10-push-notifications.md`.

</details>
