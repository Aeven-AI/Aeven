# Agent Note: The composer suggests the next message

Status: implemented

English | [中文](2026-12-22-suggested-next-message.zh.md)

## Problem

After a reply the composer shows a fixed placeholder, although the next message often follows from the reply: an answer to its question, or the step it offers.

## Decision

[`session-next-prompt`](../../../../packages/session/session-next-prompt/README.md) makes one short model call when the agent goes idle after a completed turn the user started, and logs the suggested message. [`ui-conversation`](../../../../packages/client/ui-conversation/README.md) shows it in place of the placeholder. Tab, the right arrow, or a press on it while the draft has focus fills it in; without focus a press only focuses the draft. Nothing is sent until the user sends it. Settings › General holds one switch per account under Advanced, on by default.

The call uses the conversation's own provider and model. The suggestion is a session event, so the account's devices show the same one. `Session.append()` accepts `{ ignorable: true }` for log-only events, and both events carry it: a synced conversation still opens on a build that does not know them.

The model answers a question for the user only when the reply offers a choice or asks whether to go ahead. It is told to suggest nothing when the reply asks about the user's own life, feelings or opinions, or about a fact only the user knows, and while the user is telling their own story. In a conversation of 30 December 2026 about the user's family, eight of ten suggestions stated events, dates or feelings as the user; the user's own answers contradicted three of them. The request also quotes the earliest and the latest `recall`-form context block of the conversation, which hold the memory profile and the memories retrieved for the last message, and a suggestion that stops before its sentence does is dropped.

## Alternatives considered

**Suggesting the opening words of a personal answer** would still put words about the user's life in the composer, and the user who accepts them has to finish a sentence somebody else began.

**Retrieving memories for the suggestion itself** would add a second retrieval per turn; the blocks the turn already logged are the facts its reply was written from.

**A fixed Æven model for every suggestion** may cost less, but would send the text of a conversation held with another provider to a second one.

**Writing the suggestion inside the reply's own request** would delay the end of the turn and put suggestion text in the conversation's history.

**Keeping the suggestion on the page that asked for it** would make each device pay for its own and show a different one.

## Consequences

Each completed turn costs one more short request, which carries up to two remembered blocks of `maxRecallChars`. A personal conversation mostly shows the fixed placeholder. A route that cannot switch reasoning off may spend the output cap first and give no suggestion.
