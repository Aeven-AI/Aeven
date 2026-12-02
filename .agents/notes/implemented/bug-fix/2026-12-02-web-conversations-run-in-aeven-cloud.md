# Agent Note: A conversation typed on Aeven Web runs in Aeven Cloud, which can fetch public files

Status: implemented

English | [中文](2026-12-02-web-conversations-run-in-aeven-cloud.zh.md)

## Problem

One conversation on chat.aeven.io with a Codex subscription model showed five faults:

- Its turns ran on the user's desktop, although Aeven Cloud serves that model. [Remote](../feature/2026-11-10-remote-runs-web-chats-on-the-desktop.md) sent every web conversation to a present desktop by default.
- Each message appeared as "Queued" for a moment. The controller listed a forwarded input no device had applied yet as a queued row, also while no turn ran.
- The film the desktop turn built had no pictures on the web. The pictures were among about 1 GB the account's folder on Aeven Cloud still had to download, and Syncthing pulls in random order.
- A later turn in Aeven Cloud could not write into folders the desktop had created: Syncthing applied the sender's mode `0755`, which narrowed the ACL mask and removed the jail user's write access.
- That turn could not download the pictures either: the jail's egress allow list held package registries only.

## Decision

- **Routing.** `homeOf` on the always-on device forwards only a conversation that is pinned to a desktop. A conversation no device has run yet stays on the always-on device unless the user chose a desktop for it. The pin comes from "Choose desktop" or from a model route only a desktop serves (`claude-code`, `copilot-oauth`). `selectModel` on the always-on device takes a conversation back when the user switches from such a route to one it serves itself.
- **Queue rows.** `withPending` lists inputs no device has applied yet only while a turn runs. With no turn running such an input starts the next turn within `remoteFallbackMs`, and its sender shows it as sent.
- **Pull order.** Shared folders pull `newestFirst`.
- **Permissions.** `avn-file-sync-syncthing` gains `ignorePerms`, which the hosted bundle sets.
- **Egress.** `allow` accepts `*` for every host and `deny` lists hosts refused even then. The hosted bundle allows every host on port 443 and denies `github.com` and `*.github.com`, which stay on the credentialed Git and API routes. The proxy accepts only a fully qualified DNS name without a trailing dot, so a single label, an IP address, or `github.com.` is refused, and it also refuses 6to4 and Teredo addresses. The address check, the connection of the checked address, the per-account connection and byte bounds, and the 2 GB daily bound are unchanged.

## Alternatives considered

Keeping the desktop default behind a setting was rejected: the user decided that a model the web serves runs on the web, and the desktop remains one press away in "Choose desktop".

Listing an unapplied input as a queued row after a delay would keep it visible on other devices while it waits, at the cost of a timer per input; the wait is bounded by `remoteFallbackMs` (10 s), so the row is dropped instead.

A longer egress allow list of picture and data hosts was rejected: the user's requests name arbitrary public sites, and the proxy's address check, port list, and byte bounds do not depend on the host name.

## Consequences

Computer use and the desktop's browser need "Choose desktop" or a desktop-only model for a web conversation. A jailed command can read any public HTTPS site and upload to it within the account's bounds; plain HTTP, other ports, private addresses, and package installs through `apt` stay refused. On another device a message waiting for its first turn is not shown until that turn logs it.

## Verification

The session-controller, session-sync, and sandbox-jail specs pass. Live checks on chat.aeven.io: a Codex conversation runs in Aeven Cloud with the desktop app open, a Claude conversation runs on the desktop, no message shows "Queued" before its turn, and a jailed command downloads a picture from a public site.
