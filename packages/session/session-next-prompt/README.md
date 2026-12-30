---
description: "Suggested next message after a completed turn, for users and maintainers configuring it or debugging a missing suggestion."
kind: "package-reference"
---

# @aeven/session-next-prompt

English | [中文](README.zh.md)

## Summary

`avn-session-next-prompt` predicts the message a user will send next. When a turn the user started has completed and the agent is idle, one short model call on the conversation's own route writes one line, which the composer shows in grey while its draft is empty. The suggestion is a log-only event, so every device that shows the conversation offers the same one, and it never enters a later request. A new turn or a rewind clears it. Each account turns it off in Settings › Appearance, under Advanced.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount it beside the session store, the projection registry and the model runtime in a composition with a composer. The web bundle mounts it with its defaults; headless, SDK and ACP profiles do not, because nobody reads a suggestion there.

### When a suggestion is made

The last turn must have ended as `completed`, contain a message the user typed, and end with reply text. Failed, stopped and cut-off turns, turns an automation or goal started, and subagents get none. The agent must be idle, so a queued message runs first. A message sent meanwhile cancels the call. An answer of `NONE`, one longer than `maxSuggestionChars`, one starting with `/`, or one that stops before its sentence does gives no suggestion: a line ending in a comma, colon or semicolon, or in the English words `and`, `but`, `or`, `because` or `, so`.

### What is never suggested

The model is told to answer `NONE` when the reply asks about the user's own life, feelings or opinions, or about a fact only the user knows, and while the user is telling their own story. It answers a question for the user only when the reply offers a choice or asks whether to go ahead.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `maxMessages` | `4` | Latest user messages and replies quoted |
| `maxMessageChars` | `2000` | Characters quoted from one message; head and tail are kept |
| `maxRecallChars` | `3000` | Characters quoted from the head of one remembered block; `0` quotes none |
| `maxWords` | `12` | Word count the model is asked to stay within |
| `maxSuggestionChars` | `120` | Longest suggestion accepted; a longer one is dropped, never cut |
| `maxOutputTokens` | `512` | Output cap; reaching it gives no suggestion |
| `reasoningEfforts` | `[off, minimal, low]` | Efforts to request, best first; the first one the route offers is used |
| `timeoutMs` | `30000` | Deadline of one call |

The `next-prompt` settings namespace holds each account's `enabled` choice, on by default and carried to the account's other devices.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The plugin listens on `agent/status`. `session/next-prompt-request` records the exact request before dispatch and `session/next-prompt` the accepted text; the client-visible `nextPrompt` projection folds the latter and returns to null at `turn/start` and `session/rewind`. Both events are appended as `ignorable`, so a build that does not know them still opens the conversation. Only the device that ran the turn suggests: events applied from another device do not pass through a live agent.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: configuration, turn selection, quoting, the call, answer parsing, projection |
| [`src/types.ts`](src/types.ts) | Events, projection key and settings types |
| [`src/client.ts`](src/client.ts) | The same types under the client namespace |
| — | No invariant companion is published: the suggestion and its projection come from one event, so there are no independent observations to compare. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Conversation UI](../../client/ui-conversation/README.md) — the composer that shows the suggestion and the Settings row.
- [Session title generation](../session-title-llm/README.md) — the other short call on a conversation's own route.
- [Session projections](../session-projection/README.md) — how the value reaches clients.

-----

<a id="model-experience"></a>
## Model Experience

### Suggestion request

#### What the model sees

A separate request: a fixed system prompt that asks for the user's next message in the user's own language and tone, and one user message holding the quoted end of the conversation as a JSON array of `role` and `text`. When the conversation's requests carry `recall`-form context, such as the memory profile and the memories retrieved for a message, the earliest and the latest block precede the array between `<remembered>` tags, so a suggestion states names, dates and facts as the conversation's own model was told them. The conversation's own requests never contain the suggestion unless the user sends it.

#### Token effect

One request per completed turn, at most `maxMessages` × `maxMessageChars` quoted characters and two blocks of `maxRecallChars` in and `maxOutputTokens` out, charged like any request on that route.

#### KV Cache effect

Independent of the conversation's prefix, which it neither reuses nor changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Tool work is not quoted** — the prediction reads messages only, so a step visible only in a tool result cannot be suggested.
- **Unfinished lines are recognised in English only** — a suggestion ending in a conjunction of another language is shown.
- **A route that always reasons** can spend `maxOutputTokens` before it answers; that turn then has no suggestion.

<a id="dev-note"></a>
### Dev Note

None.
