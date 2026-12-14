# Agent Note: App Card Skips Command-Saved Reference Pages

Status: implemented

English | [中文](2026-12-14-app-card-skips-command-saved-reference-pages.zh.md)

## Problem

A Turn whose produced files included any `.html` page showed an app card. The page was the web page nearest the workspace root, with `index.html` preferred only at the same depth. When a build first fetched a design reference with a command into `ref/home.html`, that Turn's app card previewed the scraped source copy, which looked broken beside the built site. A reference page nearer the workspace root than the built project's `index.html` also won, because depth came before the index name.

## Decision

`ProducedFile` carries `declared: true` when every mutation of its path came from command-produced files rather than a file tool. `appOf` in `@aeven/client-ui-deliverables` now ranks an `index.html` ahead of every other web page regardless of depth, then the page nearest the root. When a Turn has no `index.html`, it names an app page only among pages not marked `declared`; a page only a command fetched or copied, such as a reference copy, stays a file row and creates no app card. The moved-app selection still uses every page in the Turn once an app page qualifies.

## Alternatives considered

**Skip folders named `ref`, `reference` or `source`.** Rejected because folder names are conventions, not evidence, and a real app may use them.

**Require every app page to be `index.html`.** Rejected because a single page a file tool wrote, and a moved app's page written under another folder, would lose the card.

## Consequences

A Turn whose only app output is a command-written HTML page named something other than `index.html` no longer shows an app card; its file row still opens and previews it. The selection is client-side, so turns already logged are corrected when the Web client loads.
