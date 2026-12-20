# Agent Note: One answer on every device

Status: implemented

English | [中文](2026-12-20-one-answer-on-every-device.zh.md)

## Problem

A live comparison of one account on a desktop and on Aeven Web, after the sync rules had one home, still found places where the two disagreed, and the limits listed in the READMEs were the remaining ways to lose or repeat work:

- An app whose page another device named by an absolute path had a card that said it was missing.
- A site published while its conversation had no workspace was recorded under the folder's absolute path. Once a workspace held the folder, the card read that record and the Publish button read another, so one said published and the other did not.
- Files that had moved from `workspaces/<id>` to `chats/` opened on every device except the one that had written them.
- A computer with a wrong clock won or lost every comparison with the account's other devices by the size of its error.
- Two edits of one memory made while the devices were apart kept whichever entry Yjs kept, and a row carried no time to tell which was later.
- A device that lost its connection while it answered a prompt went on answering after another device had taken the prompt.
- Git sync never ran in a shared project's folder on Aeven Web, because the jail runs a command there for a member only and nobody asked for it.

## Decision

- **Paths.** A page's card looks for `index.html` beside the manifest in the place this device opens it. A keyed page follows the published record of its folder when that record names the same folder by its absolute path and the page opens there. A path this device wrote below `workspaces/<id>` follows the move to `chats/` as another device's path does.
- **The account's time.** The relay's handshake states its clock. Beyond `clockToleranceMs`, `accountNow()` follows that clock, and every stamp another device compares comes from it. Waits inside one process stay on the computer's clock, because a correction that arrives during a wait would stretch it.
- **Memory.** The SQLite triggers record the columns an update changed and when. An entry carries these times, and devices keep the later edit of each column. A device whose later edit lost its place in the document publishes the row again. Entries without times follow the earlier rules, so a device on an older build keeps working.
- **Prompts.** A device marks that it works on an input other devices have too. Once it cannot renew the mark and the mark lapsed, its turn waits before the next step until it is connected, and the session's claim then decides whether it continues.
- **Upkeep.** `SandboxPolicy.upkeep` names the Host's own work. In a shared project's folder the jail runs it as the project: the project's folder only, limits and an egress identity of its own, no member's credentials, no admission check, and no reported cost. A hook any member can commit therefore runs with no other member's access.

## Alternatives considered

- **Run upkeep as a member.** It would reach private remotes, and a hook one member planted would push with another member's GitHub credential.
- **One time per memory row.** A score written by maintenance on one device would then replace a correction a person made on another.
- **Stop the turn when the connection drops.** A short loss is common and harmless, and the work would be lost; waiting after the mark lapsed costs nothing while nobody else took the input.
- **Correct the clock by asking the server for its time.** The handshake already states it, so no request and no server change is needed.

## Consequences

A private repository of a shared project reaches Aeven Web only as a copy from a member's device. The step that runs while a mark lapses still finishes. A relay that states no time leaves each computer on its own clock.
