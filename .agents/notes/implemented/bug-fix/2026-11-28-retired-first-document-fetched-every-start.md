# Agent Note: A retired first document was downloaded on every connection

Status: implemented

English | [中文](2026-11-28-retired-first-document-fetched-every-start.zh.md)

## Problem

After each restart the hosted Host's relay connection for one account received about 984 MB in the first minute. The relay traffic report ([note](../feature/2026-11-28-relay-traffic-report.md)) itemized it: 221 `docs.get` answers and almost nothing else. The hosted composition lists `workspaces` among `firstDocuments`, the documents fetched before the backlog when a device holds no state for them. `workspaces` is the legacy workspace document: `@aeven/workspace` carries it into `workspaces/2` and retires it, and a retired document stores nothing it receives. So the Host held no state for it on every start, fetched it again, and dropped it. On the relay it is 797 updates (737.8 MB) from 15–18 November that a 0.2 MB snapshot from 20 November supersedes; that snapshot was published without covering them, so the relay kept them.

## Decision

`AccountVault.fetchFirst` skips a document this device retired, and the hosted composition fetches `workspaces/2` first instead of `workspaces`.

## Alternatives considered

- **Only change the hosted list.** Rejected as the whole fix: any device or composition that names a retired document would repeat the download on every connection.
- **Delete the legacy document's frames from the relay.** Not done here: desktops on builds that predate `workspaces/2` may still read it, and the start-up download stops without it.

## Consequences

A start of the hosted Host no longer downloads the legacy workspace document. The 738 MB of superseded updates stay on the relay until that document is deleted there or a snapshot that covers them is published. `tests/vault.spec.ts` connects a device that retired a first document and checks that it asks for nothing; it fails on the previous code.
