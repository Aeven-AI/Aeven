# Agent Note: A signed-out account is asked about once

Status: implemented

English | [中文](2026-12-30-a-signed-out-account-is-asked-about-once.zh.md)

## Problem

The hosted Host sent the waiting storage report of two signed-out accounts every hour and after every restart, and the Aeven API answered each with `401` and `reason: "signed_out"`: 32 refused requests on 2026-12-30 by 15:17 UTC, and 200 warnings since 2026-12-18. The hourly retry that [refused credentials got](2026-12-17-cloud-usage-survives-restarts.md) also covered an answer that stays the same until the person signs in, and what had been refused was kept in memory only.

## Decision

`cloud-meter` keeps a digest of the credentials and usage that the API answered with `signed_out`, in `queueFile` as well, and does not send the same again. The reports go out when the stored credentials change, when a quote of the account is accepted, or when the account has other usage to report. A storage report counts by its size, because the folder of an account nobody uses is measured every day at the same size. Holding the reports is logged once as information, since it is the normal state of a signed-out account.

A refusal without that reason, such as an expired token, keeps the retry after `refusedRetryMs`.

## Alternatives considered

**Remove the stored refresh token when the API calls the account signed out.** The API accepts that token again as soon as the person signs in on any device, and an owner without a credential is admitted to cloud work, so removing it would let a signed-out account's bots run unbilled.

**Answer a signed-out account's report with `200`.** An older Host takes `200` as delivered and drops the report.

**Retry once a day.** A daily request would still be refused every time for an account nobody uses.

## Consequences

An account that signs in again only on another device, runs nothing in the cloud and leaves its folder at the same size is not billed for storage until one of the three changes. The first start with this version asks once more for each signed-out account, because no digest was kept before.
