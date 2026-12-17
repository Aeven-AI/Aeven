# Agent Note: Sync keeps its sign-in through a relay restart

Status: implemented

English | [中文](2026-12-17-sync-keeps-its-sign-in-through-a-relay-restart.zh.md)

## Problem

Almost every restart of the Aeven API between 2026-12-09 and 2026-12-17 was followed by `the relay refused every credential of …` in the hosted Host's log, for up to eight accounts at once. While the API restarts, nginx answers `/sync` with `502`. `RelayConnection.open` reported every HTTP answer to the WebSocket handshake as `refused`, so the first reconnect marked the access token as refused and the next one deleted the sync grant. The Host then held no credential for the account and stopped connecting until one of its clients signed in again. On 2026-12-17 at 17:00:22 UTC nginx logged seven such answers and five accounts stopped syncing in the same second; the API listened again four seconds later.

The relay had the same fault inside: a grant or project lookup that failed answered `401`, as an unknown grant does.

## Decision

**Only `401` refuses a credential.** The relay sends it for an unknown, expired, or signed-out credential and for an account that is not a member of the project. Every other answer reports `unavailable`: the Host keeps its credential and reconnects after `reconnectMs`, as it does when nothing listens.

**The relay answers `503` when it could not look the credential up.**

## Consequences

An API restart pauses sync for its duration. A Host that already deleted its grant gets a new one when a client of the account next connects. A device on an earlier build still drops its sign-in on any answer. A proxy that permanently blocks `/sync` with another status shows the account as offline, without asking for a sign-in that would not help.

## Alternatives considered

**Treat `5xx` as unavailable and everything else as refused.** A `403` or `429` from a proxy or a captive portal would still delete a valid grant.

**Keep the grant until several refusals in a row.** A signed-out device would present a dead grant for longer, and a long outage would still delete a valid one.
