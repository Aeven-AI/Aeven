# Agent Note: GitHub Copilot as a subscription route

Status: implemented

English | [中文](2026-12-02-github-copilot-subscription-route.zh.md)

## Problem

People who pay for GitHub Copilot had no way to use that plan's models in Aeven; they needed an API key or another subscription. `avn-subscription-auth` already serves ChatGPT Codex through pi-ai's native OAuth provider, and pi-ai 1.7.0 ships a `github-copilot` provider with a device-code sign-in and a per-account model filter.

## Decision

`avn-subscription-auth` adds `COPILOT_OAUTH_PROVIDER` beside the Codex definition: route `copilot-oauth`, pi-ai provider `github-copilot`, device-code sign-in only, its own credential and listing-cache files, and a card in the Subscriptions group. Aeven's own agent loop, memory, and tools run unchanged; only inference goes to Copilot.

- The sign-in answers pi-ai's GitHub Enterprise domain question with the blank answer (github.com) through the definition's `loginTextAnswer`.
- The model listing is the account's picker models that pi-ai records in the credential at sign-in and on each token refresh, kept only where pi-ai's Copilot catalog knows the id, because the catalog carries the API (Anthropic Messages, OpenAI Responses, or Chat Completions) each model uses. GitHub's base model `gpt-4.1`, which every plan serves without premium requests, is added to that catalog and always listed.
- A plan without premium requests (Copilot Free) lists only `gpt-4.1`: on 2026-12-02 Copilot refused every other model to such an account with `model_not_supported`, although its `/models` listing marked them enabled. The sync reads the premium allowance from `copilot_internal/user`.
- The credential file accepts the fields pi-ai's Copilot credential adds (`enterpriseUrl`, `availableModelIds`, `availableClassifierModelIds`); the stricter check refused the sign-in.
- The plugin's `copilot` setting (default `true`) offers Copilot; the hosted bundle sets `false`, so Copilot is offered on local Hosts only, like Claude Code. Without it no Copilot session, route, model sync, or usage reader exists, and a browser window shows the card only as a launcher for the Available in Aeven Desktop dialog, as it does for Claude.
- Requests resolve the API host from the token's `proxy-ep` field, so Business and Enterprise plans reach their own host.
- Usage reads `api.github.com/copilot_internal/user` with the GitHub OAuth token and shows the monthly premium-request allowance, or the monthly chat allowance on a plan without premium requests.

The sign-in watch of each pi-ai subscription now reads that subscription's own status; it read Codex's status for every definition.

## Alternatives considered

**The official Copilot SDK (`@microsoft/copilot-sdk`).** It signs in through an OAuth app of Aeven's own and is GitHub's sanctioned route, but it runs Copilot's agent runtime rather than Aeven's loop, so it fits the `avn-llm-claude-code` shape rather than a model route. The owner chose the pi-ai route on 2026-12-02.

## Consequences

- The route signs in as VS Code Copilot Chat (its OAuth client id and editor headers, set by pi-ai). GitHub has approved no Aeven client, so GitHub may refuse or flag it, as with the Codex route.
- GitHub Enterprise Server domains are not offered.
- A model GitHub adds appears only after pi-ai adds it to the Copilot catalog.
