# Agent Note: Hosted Claude Route Follows the Setup Token

Status: implemented

English | [中文](2026-12-14-hosted-claude-route-follows-setup-token.zh.md)

## Problem

The hosted bundle registered the per-account `claude-code` route for every account that touched it, signed in or not, with the fallback model list. Desktop routing (`withDesktopModels`, `modelDesktop`, `assertModelDesktopOn`) skips a route the Host serves itself, so a web chat on Claude stayed on the hosted Host and failed with `Not logged in` instead of moving to the account's desktop that publishes a signed-in Claude route.

## Decision

In `accounts: true` mode `@aeven/llm-claude-code` registers an account's adapter only while `ClaudeCodeAccount.holdsSetupToken()` is true. The account reports a token change through `onModelsChanged` (stored token loaded, token accepted or refused, sign-out), and the plugin registers or releases the route there. The account source resolves after `ClaudeCodeAccount.load()` has read the stored token, so the first catalog after a restart already reflects it.

## Alternatives considered

**Prefer a desktop's route in the catalog and routing whenever one publishes it.** Rejected because an account signed in on the hosted Host would then lose its cloud Claude chats to a desktop, and every routing site would need the same exception.

**Run `claude auth status` to decide.** Rejected because a hosted account signs in only with a setup token, which the account already holds in memory, while the CLI check spawns a jailed process per decision.

## Consequences

A hosted account without a setup token sees Claude only from its desktop, as before hosted Claude Code existed; after a setup-token sign-in its Claude chats run on the hosted Host. The Settings Claude card is unaffected, since it reads the account's status route, not the LLM registry.

Since 2026-12-30 the hosted bundle disables the route: [Claude runs only on a person's own computer](../architecture/2026-12-30-claude-runs-only-on-a-persons-own-computer.md). The decision still describes `accounts: true`.
