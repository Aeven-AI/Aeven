# Agent Note: Claude runs only on a person's own computer

Status: implemented

English | [中文](2026-12-30-claude-runs-only-on-a-persons-own-computer.zh.md)

## Problem

The hosted bundle mounted `llm-claude-code` for every account when its sandbox was on. A browser sign-in cannot reach a hosted Host, so the Claude card asked for a pasted `claude setup-token` value and the Host kept it. Anthropic's terms for products that run Claude Code ask that a person signs in to the unmodified CLI themselves and that the product does not collect or store the sign-in.

## Decision

The hosted bundle disables `llm-claude-code`. On the web and the phone the Claude card names the account's desktop that serves the route, or opens the Available in Aeven Desktop dialog, as GitHub Copilot's card does. A chat on a Claude model runs on that desktop. `install-cli-providers.sh` no longer installs the Claude CLI on a sandbox host.

This replaces, for the shipped bundles, [the route that followed a setup token](../bug-fix/2026-12-14-hosted-claude-route-follows-setup-token.md).

## Alternatives considered

**Keeping the token in the account's encrypted store** was rejected: the Host would still hold and use it.

**Removing the per-account mode from `llm-claude-code`** is left open. No shipped bundle sets `accounts: true`; the code stays until it is removed on its own.

## Consequences

A person without a computer running Aeven cannot use a Claude subscription. Tokens stored before this change stay in the accounts' `.aeven-cli/claude` folders on the hosted machine until they are deleted there.
