# Agent Note: The browser toolbar wears glass pills and its menu takes the screenshot

Status: implemented

English | [中文](2026-12-26-the-browser-toolbar-wears-glass-pills-and-its-menu-takes-the-screenshot.zh.md)

## Problem

The browser pane's toolbar held five flat controls beside a flat address field: Back, Forward, Refresh, the screenshot and the three-dot menu. The file explorer's page bar, in the same sidebar, already had the Liquid Glass pills and a refresh control inside its address pill. The product owner asked for the browser, on the desktop and in the phone app, to group Back and Forward in one glass pill, to put the refresh into a glass address pill as the phone app's page bar has it, and to move the screenshot into the options menu.

## Decision

`ChromeRow` keeps Back and Forward alone in its navigation group, which is now one pill. The refresh control is the first child of the address pill and copies the file explorer's `.siteReload`: the pill's height, a 16px glyph, one eased full turn per press. A press still stops a running load. Both pills take the file explorer's glass values under the pane's own names (`--browser-pill-fill`, `--browser-pill-shadow`), with the dark palette's values beside them. The screenshot is the last entry of `MoreMenu`, labelled "Create screenshot", on the desktop and on a phone, and the agent's pointer reaches it through the menu as it reaches Hard reload. The menu's card takes the menu's opaque fill (`--dsw-specific-menu`) through `Menu`'s `listClassName`: the shared card is translucent for the app's own surfaces, and over a visited page it let the page's white and the toolbar's edge through. On a phone the menu also offers Clear cookies where the shell reports `browser-cookies`: the app's cookies module removes the web view's cookies and writes back those of the app's own origin and API, so the app stays signed in.

## Alternatives considered

- **Keep the camera button and add the menu entry.** Rejected: two controls for one action, in a row the request was shortening.
- **Keep the continuous spin while a page loads.** Rejected: the request names the phone app's refresh, which turns once per press, and the progress bar under the row already shows a load.
- **Share one set of glass variables between the two panes.** Deferred: the values live in each pane's module today, and a shared token is a design-system change of its own.

## Consequences

A copied screenshot no longer shows a check in the toolbar; a failed one still opens the dialog. The locale key `capture.done` is gone. The agent cursor's start of the typed address moved from 14px to 6px inside the field, since the field's text now starts 4px in.
