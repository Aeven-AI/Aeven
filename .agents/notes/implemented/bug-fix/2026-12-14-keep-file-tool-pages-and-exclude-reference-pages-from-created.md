# Agent Note: Keep File-Tool Pages Alongside Command Outputs and Exclude Reference Pages from Created

Status: implemented

English | [中文](2026-12-14-keep-file-tool-pages-and-exclude-reference-pages-from-created.zh.md)

## Problem

When a Turn both ran shell commands that produced files (such as downloading reference HTML like `ref/home.html` or media assets like `assets/hero-film.mp4`) and wrote a built web app (`index.html`) through a file tool, `producedFilesForClosing` in `@aeven/client-ui-deliverables` dropped every non-declared file whenever `declared.length > 0`. That hid `index.html` from the Turn's deliverables: before #1156 the app card previewed `ref/home.html`, and after #1156 the app card disappeared instead of previewing `index.html`. Separately, `@aeven/host-artifacts` still collected command-declared non-index HTML pages such as `ref/home.html` as `page` artifacts, listing scraped reference copies on `/created/apps` alongside the built site.

## Decision

`producedFilesForClosing` keeps file-tool-written `.html`/`.htm` pages alongside command-declared outputs when a Turn has declared outputs, while still leaving non-HTML source files such as `cv.json` and `deck.json` out. `appOf` also ranks a file-tool-written `index.html` ahead of a command-declared `index.html` regardless of depth. In `@aeven/host-artifacts`, `collectArtifacts` skips command-declared non-index `.html`/`.htm` pages (still recording them in `producedComparable`/`producedRelative` so prose mentions do not re-add them, while skill-exported pages such as `cv.html` and `deck.html` continue to enter through `pages`), and bumps `CACHE_VERSION` to 20 so existing artifact caches rebuild.

## Alternatives considered

**Remove the `declared`-only filter from `producedFilesForClosing` entirely.** Rejected because resume and slide-deck turns would start listing `cv.json` and `deck.json` beside their exported PDF/DOCX/PPTX deliverables.

**Filter reference pages by directory name (`ref/`, `rip/`).** Rejected because directory names are conventions, not provenance, and real sites can live in folders named `*-rip`.

## Consequences

Turns that download assets or reference markup with commands while writing `index.html` with file tools keep `index.html` in their deliverables and show the built site's app card. `/created/apps` lists the built `index.html`, file-tool-written pages, and skill-exported pages, without listing scraped reference pages such as `ref/home.html`.
