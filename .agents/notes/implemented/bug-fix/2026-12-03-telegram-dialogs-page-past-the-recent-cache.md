# Agent Note: Telegram chat lookups page through every dialog, and saved contacts get a listing

Status: implemented

English | [中文](2026-12-03-telegram-dialogs-page-past-the-recent-cache.zh.md)

## Problem

On 2026-12-03 Aeven could not find a Telegram chat with a contact on an account with 1,082 dialogs. The vendored `bstuff/telegram-mcp` loads only the `TELEGRAM_MCP_DIALOG_LIMIT` (400) most recent dialogs into its cache, and `list_chats`, `resolveChat` and the Aeven person lookups in `aeven/refs.ts` filter that cache alone, so a raised `limit` or `refresh: true` still never reached an older chat. The connector had no saved-contacts listing; `contacts.GetContactIDs` through `telegram_api_call` returned half the list with a zero after each id, because teleproto's schema declares it `Vector<int>` while Telegram sends 64-bit ids ([Telethon #4524](https://github.com/LonamiWebs/Telethon/issues/4524)).

## Decision

`source/src/client.ts` keeps a teleproto dialog iterator as a cursor beside the loaded dialogs and exports `findDialogs(match, { need })`, which loads older pages of `TELEGRAM_MCP_DIALOG_LIMIT` dialogs only while fewer than `need` loaded dialogs match. Loads run one at a time, and walked pages stay cached until `TELEGRAM_MCP_DIALOG_TTL` expires. `resolveChat` (by id and by title) and `userDialogs`/`userById` in `aeven/refs.ts` ask for one match, so a chat among the recent dialogs costs no extra request and only a miss walks older pages. `list_chats` takes an `offset`, searches every dialog when filtered, and names the next offset. The Aeven-owned `list_contacts` reads the address book through `contacts.GetContacts`, whose `User` objects carry full ids, and pages it by name. This is the one edit to `source/`; the package README records it for upstream syncs, and the served tool list grows to 52 ([daemon note](../architecture/2026-10-07-telegram-connector-daemon.md)).

## Alternatives considered

**Raise `TELEGRAM_MCP_DIALOG_LIMIT`.** Every cache refresh would fetch every dialog, which slows every lookup on large accounts, and an account past any fixed limit would hit the same failure.

**Keep `source/` unmodified and override `list_chats` from `aeven/`.** Every upstream tool that takes a `chat` resolves through `resolveChat`, so older chats would stay unreachable everywhere else.

## Consequences

A lookup that misses the recent dialogs walks older pages one request at a time, so the first miss on a large account takes longer than a cache hit; later lookups reuse the walked pages until `TELEGRAM_MCP_DIALOG_TTL` expires. In return every chat on the account is reachable from every tool that takes a `chat`. `source/` carries one local edit that each upstream sync must keep.

## Verification

`tsc` and the daemon build pass. The live check asks Aeven for the chat from the report on the dev desktop.
