# Agent Note: App card from opened and built pages

Status: implemented

English | [中文](2026-12-19-app-card-from-opened-and-built-pages.zh.md)

## Problem

A Turn that improved a cloned game ended without an app card. Its only edit of an HTML file was in an `edit` call that failed on a later file, and readers dropped the whole call. Its build script wrote `salmon-run.html` and `dist/index.html` from `src/` in a folder with no `index.html`, so the command watch did not treat the folder as an app. The page it then opened in the Files sidebar was not read at all.

## Decision

Readers keep the files a partly failed `edit` reports as already edited. The command watch records web pages a command writes without naming them, marked `built`. A successful `sidebar_files` open of a web page is recorded, marked `opened`. Both marks name candidates for the preview and never a changed file, so the Created page and file history ignore them. The client chooses the last opened page, then the built page nearest the app's folder, and only when the Turn wrote code in that app's folder. An explicit `app_entry` still wins.

## Alternatives considered

- **Preview the edited `src/index.html`:** it loads a script only the build writes, so it does not run.
- **Treat every built page as a declared output:** a `git pull` or an exporter's intermediate page would then become a file row or a card.

## Consequences

Logs written before this change gain the card when they hold an opened page. They gain nothing from an unrecorded build. The partial edit is read from the tool's error text, which names the count of files it did not reach, so a change to that text must update `appliedCalls`.
