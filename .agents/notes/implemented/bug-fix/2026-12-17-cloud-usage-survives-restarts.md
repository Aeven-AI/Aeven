# Agent Note: Cloud usage survives restarts and sign-outs

Status: implemented

English | [中文](2026-12-17-cloud-usage-survives-restarts.zh.md)

## Problem

The Aeven API logged `cloud.meter.charge_failed` once a minute per signed-out account, from 2026-12-01 on. The Host measures every account folder daily and reports it with the account's stored refresh token; the API refuses that token once the account has no session left, and the Host sent the same report again every minute. Those reports charge nothing, but the warning hid what else could fail.

Of 192 Host stops between 2026-12-01 and 2026-12-17, one wrote a usage report while stopping, although an account had used its sandbox in the minute before 74 of them. Cordis stops the plugins of one parent together, last mounted first. `cloud-meter` is mounted after `sandbox-jail`, so it sent its queue and dropped its listener before the jail reported its last CPU seconds. Reports the API had not accepted were in memory only.

Three more ways to lose a charge existed without a record of one: the API answers a charge it could not make with `200` and `outcome: "failed"`, which the Host took as delivered; the API kept that charge's ledger row, so a second report of it would have read as a duplicate; and a signed-out account's bot could keep running commands and own-model turns that nothing could bill. The API process itself ended on `SIGINT` without settling the replies it was streaming, which left their ledger rows `reserved` and uncharged.

## Decision

**The meter asks the jail before it stops.** `sandbox-jail/report-usage` makes the jail emit the usage it has not reported, synchronously. The meter emits it before every send and as the first step of its disposer, while both plugins still listen, whichever order they stop in.

**Unsent reports live in `queueFile`.** It is written before each send and on stop, so a stop waits on nothing and the next start sends the rest. Resending is safe because the API charges each id once.

**Refused credentials are not presented again until they change.** `credentials/session-updated` is that change, with an hourly retry as a fallback.

**A signed-out account starts no new cloud work.** The API states `reason: "signed_out"` in the refusal, which an expired token does not carry, so an open page whose token is being renewed is unaffected. Usage from before the sign-out stays queued and is charged after the next sign-in.

**A failed charge stays owed.** The Host keeps the reports answered as `failed`. The API removes the row of a charge it could not make, finishes one a stopped process left `pending`, and on a stop cuts its clients and waits up to five seconds for their requests to settle.

## Consequences

A Host that stops keeps every second it measured; one that is killed loses at most its last two intervals. An API stop takes up to five seconds longer while replies are streaming. A bot whose owner signed out on every device stops working until the owner signs in again. A missing charge now leaves a trace: a waiting report in `queueFile`, or `inference.stop.unsettled` in the API log.

## Alternatives considered

**Accept charges from an ended session.** The signature still names the account, so billing could continue without a sign-in. A stolen token would then keep spending its owner's credit after the owner signed out everywhere to stop it.

**Give the Host its own credential to bill any account.** It removes the dependency on sign-ins, and adds a secret whose holder can charge every customer.

**Mount the meter before the jail.** The order in one composition file would then decide whether usage is billed, with nothing to notice when it changes.

**Wait for the API when stopping.** A restart would take up to ten seconds longer whenever the API is slow, and a kill at the Host's five-second limit would still lose the reports.
