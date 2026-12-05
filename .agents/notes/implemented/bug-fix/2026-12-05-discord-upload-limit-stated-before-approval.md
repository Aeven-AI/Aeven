# Agent Note: Discord `send_file` states its size limit and refuses an oversized file before approval

Status: implemented

English | [中文](2026-12-05-discord-upload-limit-stated-before-approval.zh.md)

## Problem

On 2026-12-05 the owner asked a session to post a 96 MB promo video to two Discord servers. The agent encoded it to 17 MB and called `send_file`; the owner approved the post, and the Discord server then refused it with "The file is larger than this connector may upload." The agent re-encoded to 5.7 MB, far below what fits, and asked for approval again. The 10485760-byte cap lived only in the Discord server's defaults: the tool description, the error, and the Discord skill named no number, and the size check ran inside the upload, after the Host had asked the owner to approve a post that could not succeed.

## Decision

- **The description and the error carry the number.** `send_file` describes its limit from the configured cap ("at most 10.0 MB"), and the local refusal names the file's size and the cap. A 413 from Discord itself maps to its own sentence instead of the generic rejection.
- **The Host refuses before it asks.** The `account-integrations` approval rule reads the size of the file a Discord `send_file` call names and denies a file over the cap with the same two numbers. A path that is not absolute or not a readable regular file passes to the usual approval, and the Discord server reports that failure.
- **The Host owns the cap.** `discordMaxUploadBytes` (default 10485760, at most 536870912) is a validated `Config` field and reaches the Discord server as `DISCORD_MAX_FILE_BYTES`, so the Host's check and the server's check read one value.

## Alternatives considered

- **Read the guild's boost tier and derive the limit.** It would raise the cap for boosted servers without configuration, but costs a Discord request before every approval and ties the Host to Discord's tier table; the configured cap was kept.
- **State the limit only in the Discord skill.** The skill loads on demand and a deployment may change the cap, so the number would be absent or stale where the tool is called.

## Consequences

The agent can size a file to the limit on its first attempt, and the owner is never asked to approve an upload the connector would refuse. A deployment whose servers are boosted raises `discordMaxUploadBytes`; a cap above the server's real limit yields Discord's own 413 after approval.
