# Agent Note: A page load reads its first data by plain request

Status: implemented

English | [中文](2026-12-24-first-data-by-plain-request.zh.md)

## Problem

A signed-in load of the hosted Web client kept its loading cover for 1.1 to 1.5 s with every file cached. The cover waits for the Workspace list, the Session list, and the open conversation's first page. The Workspace list and the first page arrived only as the opening frames of streams on the Remote WebSocket, which took 0.55 to 0.85 s to open from a distant network and another 0.4 s to deliver them. The Session list was read twice per load, once at start and once when the connection reported itself connected, and each answer carried `tokenUsage` and `subagentTiming` for all 1,626 rows although only a subagent's row draws them: 731 KB, 135 KB compressed.

## Decision

[`@aeven/api-workspace-controller`](../../../../packages/api/workspace-controller/README.md) serves its complete projection through a unary `list`, and [`@aeven/api-session-controller`](../../../../packages/api/session-controller/README.md) serves a conversation's opening window through a unary `opening`. The Client sends both when it starts, beside the streams. Whichever answer arrives first is shown; [`RemoteJournalStream`](../../../../packages/api/gateway/README.md) publishes the follow snapshot afterwards only when its cursor differs from the window already shown. `opening` activates a stored Session exactly as a follow generation does, so the log is read once. Selecting a conversation waits for both lists, so Workspace navigation asks for the first page of the conversation the page address names as soon as it starts (`sessions.expectOpen`), and that conversation's first open takes the answer; without this the read began only after the Session list had arrived, about 0.5 s later.

A complete Session list carries a digest of its rows, and the read after a reconnect names the digest it holds; the Host answers `unchanged` without rows when the rows it would send have that digest. The list request names the keys a row of a Session other than a subagent's draws.

## Alternatives considered

**Counting the Host's list announcements** as the revision would spare the Host building the rows for the second read, but a rename reaches Clients as a projection value and not as one of those announcements, so a title changed between the two reads could be lost; a digest of the rows cannot miss any field. **Opening the WebSocket earlier** was rejected: its opening time is network round trips the page cannot remove, while the page's HTTP connection is already open. **Dropping the second list read** would lose changes made between the first read and the moment event delivery is ready.

## Consequences

A Host of an earlier release has neither method; the Client then opens from the streams as before, and such a Host ignores the two new list fields and sends complete rows. A page load sends two more small requests. The Host still builds the rows for the second list read; only their transfer and their handling in the page are saved.
