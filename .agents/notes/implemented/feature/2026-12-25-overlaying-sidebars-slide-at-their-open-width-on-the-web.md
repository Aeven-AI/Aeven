# Agent Note: Overlaying sidebars slide at their open width on the web

Status: implemented

English | [中文](2026-12-25-overlaying-sidebars-slide-at-their-open-width-on-the-web.zh.md)

## Problem

Where a sidebar lies over the conversation (at most 1024px wide, and wherever the frame marks `data-rightbar-overlay`), the web widened it from zero, which lays the column out on every frame. The native client had its own added rules that kept the open width and moved the column with a transform. The two clients moved differently, and the product owner asked for the native motion on the web, with what is on a closing sidebar gone by the time its edge has moved a tenth of the way.

## Decision

The slide rules live in `SidebarRoot.module.css` and `SidebarRightRoot.module.css`, which both clients read: the content column keeps its open width and translates, the rows translate back inside it so the moving edge uncovers them in place, and the panel and body fade. Closing, the body, the search and the header icons fade over `duration * 0.045` on a linear curve: the slide's curve, `cubic-bezier(0.32, 0.72, 0, 1)`, reaches a tenth of its travel after 4.2% of its time. Opening keeps the fade that starts after 40% of the slide. A folded left sidebar's header seats take no pointer input, since they now stand unseen over the conversation's bar. The native stylesheets keep only what the web has no word for: `slides-off`, the blur blocks and the right panel's pointer input.

## Alternatives considered

- **Keep two sets of rules.** Rejected: the clients drifted apart once already.
- **A slower closing fade tied to the slide's own curve.** Rejected: on that curve the edge is at 90% almost at once, so a fade that follows the curve is still half visible there.

## Consequences

Above 1024px, where the left sidebar sizes a column, nothing changes. Prototyped in the live page at 500px with the left sidebar; the right sidebar and the final rules were seen only in the native client, on the Android emulator, with every frame on time.
