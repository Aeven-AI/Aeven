# Agent Note: Earlier motion film versions stay players

Status: implemented

English | [中文](2026-12-04-earlier-motion-versions-stay-players.zh.md)

## Problem

[Motion films are reviewed apart from being shown](2026-11-09-motion-review-apart-from-show.md) folded each replaced `show_motion` card into one "Earlier version · time · length" line that opened the film its call stored. In a chat that showed five versions of two films, the person saw two players and three short lines and asked whether the older videos had been removed. A version reachable only through a collapsed line read as gone.

## Decision

- **Every version stays a full player.** In `MotionToolView` ([`avn-client-ui-imagine`](../../../../packages/client/ui-imagine/README.md)), the newest `show_motion` card for a folder in a session plays the folder's current files; each earlier card for the same folder plays the film its call stored, with the same player chrome and MP4 export as any stored film. The "Earlier version" line, its toggle, and its copy are gone.
- **Earlier films load near the viewport.** An earlier card fetches its stored film once the card comes within 400 px of the viewport, as the Artifacts page's motion previews do; where the browser has no `IntersectionObserver` it loads at once. Until then the card is the compact loading row.
- **A replaced card drops the folder's film.** A card that becomes an earlier version clears the film it was showing before its stored film loads, and a load whose effect was cleaned up never sets the card's film, so an earlier card never plays the folder's current files.

## Alternatives considered

**Keeping the fold, expanded by default.** The line would still mark versions as secondary and add a control nobody asked for; the player already carries the film's time and length.

**Loading every stored film on mount.** Simplest, but a long film's stored copy is 15–21 MB of HTML, so a chat with many versions would fetch them all and build a player per film on open; loading near the viewport keeps the cost to what the person scrolls to.

## Consequences

A chat with many versions is taller, one player per version. Scrolling up to an earlier version shows the loading row briefly before its film appears. Every version plays as its call stored it, so the person can compare versions side by side.

## Verification

`packages/client/ui-imagine/tests/motion-tool-view.client.spec.tsx` renders an earlier and a newest call for one folder: the newest plays the folder preview, the earlier card fetches nothing until it is reported near, then fetches its stored film and becomes a player with no "Earlier version" line; without `IntersectionObserver`, every earlier film loads at once.
