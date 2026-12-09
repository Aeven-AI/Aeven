# Agent Note: One Site per App Folder, and Two Load-Sensitive Specs

Status: implemented

English | [中文](2026-12-08-one-site-per-app-folder-and-two-load-sensitive-specs.zh.md)

## Problem

Three defects surfaced while the hosted app build was checked on 2026-12-08:

- A request to `POST /api/app-preview` that named a page by its absolute path made a second site for a folder that already had one. `workspacePath` drops the leading slash, the lookup then finds the file from the filesystem root, and the site was keyed by that root-relative folder. The published app `zenwax` gained a second record, `senior-side-switch`, for the same folder, with its own name claimed in the account directory.
- A new hosted conversation built its app from another conversation's app. Conversations without a folder of their own share the account's `chats` folder, so the model listed it, found the earlier app, and copied its code as a starting point.
- Two specs failed in a full `pnpm run test` and passed alone. `runtime-programs.spec.ts` paces 2500 writes 1 ms apart, at least 2.5 s, under the default 5 s limit. `json-backend.spec.ts` expects that a unit's own write is never reported as foreign; the unit stamped the document only after the rename and the directory sync, and the watcher's reconcile runs 50 ms after the rename's watch event, so a slow sync let the reconcile report the unit's own write.

## Decision

`avn-api-workspace-files` gains `workspacePath(sessionId, path, signal)`, which states a path relative to the Session's workspace or answers undefined outside it, under the read rule `locateFile` applies. The preview's open, publish, unpublish and rename routes read the request's path from the filesystem root through it before they key a site, so both spellings of a page reach one record. A path outside the workspace keeps its root-relative folder, as before.

The web-apps skill tells the model that the other folders beside a new app are the person's other work, to start from the template, and to read, copy or change one only when the person names it. The conversations keep sharing the folder: the person's files stay in one place they can browse, and an app made in one conversation stays reachable from the next when they ask for it.

`ExternalWatcher` gains `begin(path)`. The `per-record` unit calls it before each write, delete and backup of a document, and the matching `record` or `forget` ends it. A reconcile pass neither reports nor restamps a document whose change is in flight, and a document whose stamp is recorded is never dropped as vanished meanwhile. This removes the redundant self-report in the product as well as in the spec. The Python spec states a 40 s limit; its run is bounded by its own 30 s wall limit.

A hosted conversation asked for "a small one-page website for a flower shop, with photos of bouquets" after this shipped. The model loaded `visual-work`, not `web-apps`, whose description leaves out a single static page; it listed the folder, read two earlier apps, and generated pictures without asking. `visual-work` now states the same two rules: the question about stock photos or generated pictures, and a new folder for the work beside folders it leaves alone.

## Alternatives considered

**Give every conversation its own folder under `chats`.** It would hide earlier apps from the model, and also from the person, who finds every app in one folder today and continues one from a new conversation by naming it.

**Lengthen the JSON spec's waits.** The report is produced by the product, not by the spec's timing; a longer wait only gives the reconcile more time to run.

**Stamp before the directory sync.** The window between the rename and the stat remains, only shorter.

## Consequences

- A site record made under a root-relative folder before this change stays until it is removed by hand; the routes no longer make one.
- The skill line is guidance: a model can still read a neighbouring folder, and nothing in the file policy stops it.
- A foreign write that lands on a document while the unit's own change to it is in flight is stamped with that change and not reported, as it already was whenever the unit's stamp ran before the reconcile.

## Verification

`site.spec.ts` opens one page by both spellings and expects one site name; it fails on the previous route. `external-watch.spec.ts` drives a pass between `begin` and the stamp for a write and for a delete, and expects a later foreign write to the same place to be reported.
