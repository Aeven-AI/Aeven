# Agent Note: Discord and Telegram file tools stay in the owner's folder

Status: implemented

English | [中文](2026-12-25-discord-and-telegram-file-tools-stay-in-the-owners-folder.zh.md)

## Problem

On a Host that serves several accounts, connector programs run as the Host's own Unix user, outside the per-account jail. Discord's `send_file` and Telegram's `send_file` read any path that user can read and sent it out, and Telegram's `download_media` created and wrote any folder that user can write, without an approval prompt. An account could name a file in another account's folder. Ghost and Squarespace uploads were already confined to the owner's folder; these two were not. Found by reading the code; not tried against the live Host.

## Decision

Both connectors take the Ghost rule. `discordReadRoot` and `telegramReadRoot` name the folder that holds one folder per account; the Host passes `<root>/<owner>` as `DISCORD_READ_ROOTS` and `TELEGRAM_MCP_READ_ROOTS`, and the hosted bundle sets both. With roots named, a file whose real path lies outside them is refused before any request, and `download_media` writes only inside them or the daemon's own download folder, creating nothing elsewhere. The Host's size check before a Discord approval follows the same roots, so it reports nothing about a file outside them. An owner id that is not a plain folder name gets no server instead of an unconfined one. Telegram's two tools live in vendored code: the check is in `native/telegram-mcp/aeven/paths.ts` and the vendored files change by one import and two calls, logged in that package's README.

## Alternatives considered

- **Run connector programs inside the account's jail.** Rejected for now: the jail has no route to the connector's credentials and network, and each connector would need its own.
- **Reach Telegram's handlers through the MCP SDK's private registry.** Rejected: it breaks silently on an SDK update, where a logged edit of two calls does not.

## Consequences

Without the keys, as on a desktop, both connectors behave as before. On hosted Aeven a file in a shared project's folder that belongs to another account is refused, as Ghost already refuses it. Telegram saves downloads to its own folder by default, which a jailed session may not be able to read; it can name a folder of its own. The Host-side wiring is covered by type checks only.
