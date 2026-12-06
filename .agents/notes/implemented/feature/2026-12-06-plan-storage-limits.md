# Agent Note: Cloud storage by plan, and downgrades

Status: implemented

English | [中文](2026-12-06-plan-storage-limits.zh.md)

## Problem

Every hosted account folder had the same 5 GiB, 200,000-file project quota, set once by the [quota helper](2026-11-06-hosted-sandbox-files.md) and never changed, and the file cloud allowed every account the same 5 GB. Plans differ in price but not in storage, and nothing defined what happens to a folder that holds more than a smaller plan includes.

## Decision

The Aeven API's plan table states `storage: { bytes, files }`: Free 1 GiB, Pro 5 GiB, Heavy 10 GiB, Super Heavy 30 GiB, with 200,000 files for Free and Pro, 400,000 for Heavy, and 1,200,000 for Super Heavy. An account without a subscription that has bought credits at least once gets 5 GiB (`storageAfterPurchase` on the free plan). Storage within the plan is included; storage reports are recorded at no charge, because the disk quota, not a price, bounds the folder. The file cloud reads each account's plan figure.

`GET /api/cloud/meter` returns the folder limit as `storage`. `avn-cloud-meter` keeps it with the funding quote and answers the new `sandbox-jail/disk-limit` event. `avn-sandbox-jail` appends the KiB and file limits to `quotaCommand`, and the quota record holds `<id> <account> <KiB> <files>`. A command runs the quota step when the answer differs from the record. With no answer, a listed folder keeps its limit and an unlisted one gets `diskLimit`, so an unreachable API never lowers a limit.

A downgrade still takes effect at the period end. The first measurement over the new plan opens a 30-day grace period: the limit is held at what the folder stored plus 512 MiB, and a notice is mailed, with reminders 7 days and 1 day before the end. After the grace period the plan's limit applies, so the disk refuses new files until the folder fits. Nothing is deleted. A plan change or a measurement back within the plan closes the grace period. Session logs live outside the account folder, so conversations keep saving while a folder is blocked. Before a downgrade or cancellation, the plan picker states when the folder is over the target plan, and each plan tile lists its storage.

## Alternatives considered

Billing storage above the plan was rejected: the plan's storage is a promise of room, and a charge the account cannot see coming is worse than a refused write it can fix.

Blocking writes in the Host instead of in the kernel quota was rejected: the jail's commands, office tools, and the file sync all write the folder, and only the quota sees all of them.

Deleting files past the grace period was rejected: the account may still upgrade, and the folder is synced to the account's desktops.

## Consequences

Deploying needs the updated `aeven-sandbox-quota` installed in `/usr/local/sbin` before the Host restarts, because the Host now passes the limits itself. Lines the old helper wrote have no limits, so each account runs the quota step once on its next command and its line is rewritten. Free accounts over their figure enter a grace period on their next daily measurement.

An operator's stored plans section without `storage` takes the shipped figure of each plan id.

The grace notices are mailed whatever the account's notification preference, as a password reset is.
