# Agent Note: A page signing out leaves its session before it asks the API

Status: implemented

English | [中文](2026-12-12-sign-out-leaves-the-session-first.zh.md)

## Problem

Signing out from the account menu on chat.aeven.io left the next page on the loading spinner until the reader reloaded it. The account menu calls `signOut` and then loads `/`. While `/logout` ended the session, the signing-out document kept working: the account socket reported the ended session, which ran the gate again in that document, and the Host calls the application still made found no bearer and renewed it. Each renewal takes the origin-wide `aeven-session-refresh` Web Lock and calls `/refresh-token`. In the nginx log of the failed sign-out, the load of `/` finished while the old document's `/refresh-token` was still open, and the new document never sent a request to the API: its gate waited on the lock the old document held. In the sign-outs that worked, the old document's renewal finished first.

## Decision

`signOut` calls `beginSignOut` before it asks the API, which marks the document as between sessions. From then on `sessionBearer` returns nothing without renewing, the transport answers `401` without reaching the Host, and `leaveForSignIn` from the account socket runs no gate. The caller of `signOut` decides what the page shows next: the account menu loads `/`, and the restore screen's sign-out settles the screen so the gate reads the session again. The next pass that watches a session clears the mark, as it does after any ended session.

## Alternatives considered

**Bound the wait for the refresh lock.** A renewal that proceeds without the lock can present a refresh cookie another tab already rotated, and the API ends the session on that. The lock stays unbounded, and the document that leaves takes no lock.

## Consequences

`tests/watch.client.spec.ts` signs out with the transport installed and then drives a Host call, a bearer read, the account socket's report, and an hour of renewal timers; on the code before the change, the page sent two more requests to `/refresh-token` after `/logout`.
