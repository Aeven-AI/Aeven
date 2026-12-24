# Agent Note: The composer suggests the next message

Status: implemented

English | [中文](2026-12-22-suggested-next-message.zh.md)

## Problem

After a reply the composer shows a fixed placeholder, although the next message often follows from the reply: an answer to its question, or the step it offers.

## Decision

[`session-next-prompt`](../../../../packages/session/session-next-prompt/README.md) makes one short model call when the agent goes idle after a completed turn the user started, and logs the suggested message. [`ui-conversation`](../../../../packages/client/ui-conversation/README.md) shows it in place of the placeholder. Tab, the right arrow, or a press on it while the draft has focus fills it in; without focus a press only focuses the draft. Nothing is sent until the user sends it. Settings › General holds one switch per account under Advanced, on by default.

The call uses the conversation's own provider and model. The suggestion is a session event, so the account's devices show the same one. `Session.append()` accepts `{ ignorable: true }` for log-only events, and both events carry it: a synced conversation still opens on a build that does not know them.

## Alternatives considered

**A fixed Æven model for every suggestion** may cost less, but would send the text of a conversation held with another provider to a second one.

**Writing the suggestion inside the reply's own request** would delay the end of the turn and put suggestion text in the conversation's history.

**Keeping the suggestion on the page that asked for it** would make each device pay for its own and show a different one.

## Consequences

Each completed turn costs one more short request. A route that cannot switch reasoning off may spend the output cap first and give no suggestion.
