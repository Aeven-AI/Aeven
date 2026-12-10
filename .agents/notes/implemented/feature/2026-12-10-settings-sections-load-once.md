# Agent Note: Settings sections load once and fade in when shown

Status: implemented

English | [中文](2026-12-10-settings-sections-load-once.zh.md)

## Problem

Opening a Settings section showed a spinner every time the section read its data: each section mounted when the reader first opened it, and the whole panel unmounted when Settings closed, so the next opening read everything again. The fade that follows a loading block ran on the theme's `--ds-ease-in-out`, which is `cubic-bezier(0.23, 1, 0.32, 1)`, a steep ease-out: content reached 90% opacity about 140 ms into the 0.4 s, so it looked as if it appeared at once. Sections that did not show a spinner did not fade at all.

## Decision

- The Settings shell (`SettingsRoot` in `@aeven/client-ui-settings-general`) mounts the addressed section first, then the other registered sections hidden, one per idle moment (`requestIdleCallback`, or a short timer where WebKit lacks it), so their reads run in the background after the shown section's.
- Once opened, the panel stays mounted: closing hides it (`display: none`) and drops its `dialog` role and `aria-modal`, and its Escape listener, close-button focus, and nav scrolling run only while it shows. Mounted sections keep their state and data, so a section opened again shows what it read at once, and only the section's own live updates change it.
- The shown section's pane fades in over the theme duration with a true `ease-in-out`, each time it becomes the one shown; a hidden pane leaving `display: none` replays the animation.
- `LoadingBlock` fades in the content that took its place with a true `ease-in-out`, and only when its parent is rendered; content that loads inside a hidden pane shows with the pane's own fade.

## Alternatives considered

**A cache in every section's store.** It would also survive a close, but each Settings package reads its data its own way; keeping the panel mounted keeps the data where it already lives, with one change in the shell.

**Mounting every section at once on open.** Their reads would compete with the shown section's; mounting one per idle moment lets the shown section's requests go first.

**Changing `--ds-ease-in-out`.** Popups, dialogs, and sidebar folds use that token for movement, where the steep start reads well; only the opacity-only fades take their own curve.

## Consequences

The first Settings opening of a page load reads every section's data in the background, and later openings read nothing anew; a value that changes elsewhere appears only where its section subscribes to updates. Work a section starts and normally cancels when Settings closes, such as a Telegram pairing attempt, now continues until the reader leaves it or reloads the page. Surfaces that look for an open dialog by `role="dialog"` do not see the closed panel.
