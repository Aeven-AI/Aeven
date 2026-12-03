# Agent Note: App Card Pictures Follow Edits, and a Publish Reuses the Synced Build

Status: implemented

English | [中文](2026-12-03-app-card-pictures-and-synced-publish.zh.md)

## Problem

Two complaints about Vite apps on the Created page and in the Files pane.

1. The card picture of a Vite app stayed wrong or stale. A picture's id came only from the `index.html` modification time and size. Edits to the app's sources and a new build left the id unchanged, so nothing was redrawn. The page was also shot as a plain file, without the project's build or dev server. An app whose source page loads `/src/main.js`, which `needsAppServer` does not recognize, drew without its `public/` assets.
2. Publishing a built app took about a minute for a 200 MB site. The API adopts a file from the account's synced Aeven folder only at the path it is published under. The fresh `dist/` was not synced yet, so every file was uploaded from the device, even though the same files sat in the project's synced `public/` folder.

## Decision

`@aeven/host-app-preview` provides `appProjects`. `projectAt(page)` recognizes a page that is the `index.html` of a Vite project on this disk and names its newest build output. `lend(project)` borrows the project's dev server, which the preview and the card picture share per project folder. A server started for a loan alone stops when the loan is released.

`@aeven/host-artifact-previews` draws such a page as the app. Its picture id adds the Session's latest logged edit in the page's folder (`Artifact.edited`, computed by `@aeven/host-artifacts` from the produced-file fold) and the build output's stamp. The drawing uses the build when the build is newer than the edits, else the dev server, else the older build. A card that asks for the new id has it drawn at once and shows its loader meanwhile; the owner accepted a longer load over a stale picture. The background drawing waits until the project has gone `projectQuietMs` without a change, and covers only the newest version of each file, so an agent editing in a loop does not queue a drawing per edit. Storing it removes the picture it replaced.

A publish of a built project names, for each file, where the synced copy already holds it: `public/<path>` when the size matches, else `<output>/<path>`. The API's prepare step accepts this optional `from` and verifies the size and hash before adopting the file. The site is still committed under the published paths.

## Alternatives considered

- **Watch or walk the project folder for changes.** Rejected for cost: `node_modules` and build outputs dwarf the sources, and the list is computed on every view. The log already records every edit Aeven makes.
- **Keep the previous picture until the new one is stored.** Built first, then dropped at the owner's request: a stale card read as a bug, and a loader that runs a few seconds is acceptable.
- **Upload only changed files by hashing the previous published version.** Needs the API to keep per-file hashes across versions. Adoption from the synced folder already exists and covers the common case.

## Consequences

An edit made outside the Session that made the page, in an editor or by a shell command, changes the picture only once the page or its build changes. TanStack Start projects without an `index.html` are still not listed as pages. A publish is fast only after file sync has carried the project's `public/` folder to the account's folder; a file not yet synced is uploaded as before.
