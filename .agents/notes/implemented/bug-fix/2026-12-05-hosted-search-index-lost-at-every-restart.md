# Agent Note: the hosted Host lost its Created search index at every restart

Status: implemented

English | [中文](2026-12-05-hosted-search-index-lost-at-every-restart.zh.md)

## Problem

On 2026-12-05 the owner searched the Created page for `alan` on chat.aeven.io and got 22 results where the desktop gave 60; minutes later, with nothing deployed, the same search gave 47. The owner had reported the same gap after earlier deploys.

On the hosted machine `artifacts/search.sqlite` and `artifacts/lists.json` were last written on 2026-12-02 at 11:13 UTC, and the running Host held neither open. That day the hosted bundle gained an `artifacts` row that set only `backgroundScanMs`. A patch row's `config` replaces the whole `config` of the row it targets (`applyEntryPatches` assigns each key of the patch), so the hosted Host ran without `cacheFile` and `searchFile`. Its search index lived in memory, every restart emptied it, and a search answered from the part of about 1,700 Sessions it had indexed again so far.

## Decision

- **The hosted row is removed.** web-app's row already sets the same `backgroundScanMs`, so the hosted Host composes that row unchanged, with both files.
- **`verify-cordis-config` rejects a dropped key.** A bundle patch row that overrides a row another bundle inserts must restate every key of that row's `config`, or the key is recorded in `DROPPED_CONFIG_KEYS` with the reason the bundle runs without it. The keys other rows left out before the check existed are recorded as not reviewed.

- **The desktop's `artifact-previews` row restates web-app's keys.** The check also reads each app's own patch file. The desktop row set only `cacheDir` and `browserCacheDir`, so no desktop had `ffmpegPath` and no desktop drew a video's card picture; before 2026-12-05 each such video also got a permanent no-picture marker ([fix](../../../../packages/host/artifact-previews/README.md)).

## Alternatives considered

- **Restate the two keys in the hosted row.** The row then duplicates web-app's and drops the next key web-app adds.
- **Merge a patch row's `config` into the target's.** The include plugin is vendored, and several rows rely on replacement to remove a key, such as hosted `app-preview` without `devServers`.

## Consequences

The first hosted start after this change indexes every Session once more, while the index kept from 2026-12-02 answers searches; later restarts keep the index. Of the keys recorded as not reviewed, `hosted-app:api-workspace-files:historyDir` and the two `hosted-app:memory-memos` keys may be further unintended drops.

## Verification

`verify-cordis-config.spec.ts` covers a dropped key, a restated config, and a recorded key. The check fails on the removed row. `avn --profile hosted --dump-config` prints the `artifacts` row with `cacheFile` and `searchFile`.
