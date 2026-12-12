# Agent Note: Copies carry a brief, picked chats, and a first chat

Status: implemented

English | [中文](2026-12-12-copies-carry-a-brief-chats-and-a-first-chat.zh.md)

## Problem

Send a copy and Transfer carried a project's files only. The recipient got a folder with no account of what the project was, how it was built, or what was decided in the chats it was made in, and the accepted workspace opened empty, with nothing in Created.

## Decision

Before a copy or a transfer by email is bundled, the sender's Host has the model write `PROJECT-BRIEF.md` into the sender's folder from the workspace's chats, newest first and within `briefInputBytes`, on `briefRoute` or the newest chat's route with purpose `project-brief`. The sender keeps and may edit the file; each send writes it again. A failed or late call never stops the send.

Chats stay out unless the sender ticks them in the dialog's checklist, which starts with none ticked. A ticked chat travels as a read-only `Chats from <name>/<title>/transcript.md` of people's messages and Æven's replies, with its pictures beside it.

Accepting starts a chat in the new workspace: it is named after the project, logs `project-offer/received` with the copy's app pages and documents, which Created lists under that chat, and carries a plugin notice from which Æven introduces the project and offers to set its app up, on the recipient's credit. The Notifications dialog then opens that chat. Publishing stays the recipient's decision.

## Alternatives considered

**Copy whole chats as sessions.** Chats hold other members' messages, tool output and context the recipient was never part of, and they would replay under the recipient's account; transcripts carry what a person read.

**Write the brief on the recipient's side.** The recipient's Host never sees the chats, and the brief would cost the recipient for the sender's project.

**List the received files without a chat.** Created lists files per chat, so a copy with no chat has nowhere to show them.

## Consequences

- Each send makes one model call on the sender's credit and takes up to `briefTimeoutMs` longer.
- Accepting a copy costs the recipient one turn.
- A Host older than this one refuses a chat log that holds `project-offer/received`.
