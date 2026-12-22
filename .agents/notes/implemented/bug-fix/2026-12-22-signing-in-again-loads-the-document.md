# Agent Note: Signing in after a session ended loads the document again

Status: implemented

English | [中文](2026-12-22-signing-in-again-loads-the-document.zh.md)

## Problem

A page whose session ended showed the sign-in screen in its own document, as [the hand-back](2026-09-22-session-end-hands-the-page-back.md) decided. Signing in there left an empty page. The kernel booted the application a second time in the same document, and `window.__ModuleLoader__.create()` refuses a second module system: `create called after module-system boot`. The report of that error was invisible, because the sign-in screen had detached the boot page and `fail()` wrote into the detached element. A tab whose browser switched to another account took the same path without a screen and also ended empty.

The hand-back's spec stopped at the sign-in screen and never signed in again.

## Decision

- **A document boots the application once.** A later pass that finds a session raises the preloader and calls `window.location.reload()`. The address is already the one the reader asked for, and the new document paints the same preloader, so the cover stays up throughout. The sign-in screen still appears without a document load.
- **A failure report takes the mount point back.** `BootPage.fail()` attaches its page again when nothing else is mounted there.

This replaces the hand-back note's statement that no document load remains on any path a session can take.

## Alternatives considered

- **Keep the module system and boot a second plugin tree over it.** The plugin modules would stay evaluated, so whatever they hold at module level for the account that left would be there for the next one. The page would also keep the client build it was opened with, which can be days old.
- **Reload as soon as the session ends.** The reader would sign in from a fresh document, but the load would replace a screen the kernel can already present in place.

## Consequences

- Signing in again after a session ended takes one document load. A first sign-in still continues in place.

## Testing

`boot.client.spec.ts` ends the session, signs in again and expects one document load under the cover, over a facade that refuses a second `create()` as the served one does. A second case fails the boot after a sign-in and reads the report from the document. Both fail against the earlier source.
