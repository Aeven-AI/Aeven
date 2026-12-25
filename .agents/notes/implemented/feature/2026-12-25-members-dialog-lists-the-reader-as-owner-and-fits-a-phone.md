# Agent Note: The Members dialog lists the reader as owner and fits a phone

Status: implemented

English | [中文](2026-12-25-members-dialog-lists-the-reader-as-owner-and-fits-a-phone.zh.md)

## Problem

The Work together dialog of a Workspace or chat that is not shared yet listed nobody, and the product owner read that as a fault: "No members?? Not even owner??". On a window 360px wide the dialog's footer left the address field 41px beside the role control and the Invite button. In the same windows the index page's name in a site's address pill was cut at both ends, because a centring flex row held 34px free at each end of a pill 113px wide.

## Decision

While `together.load` answers null, `TogetherDialog` lists one row: `readerDisplayName()` from `@aeven/client-ui-primitives` with the owner role's label. The row is absent when the page states no name. In windows up to 640px wide `.togetherInvite` stacks its three controls one per row, as a Modal's stacked footer does, and `.siteHome` keeps 8px at its end. `.siteHome` is a centred block, so a longer name starts at its edge and ends in an ellipsis.

## Alternatives considered

- **Ask the Host for the reader's member row.** No project exists before the first invitation, so the Host has no member list to answer with; the page already states the reader's name.
- **Wrap the invite row instead of stacking it.** The native client's layout engine did not wrap an item whose basis is a percentage of a row sized by growth, and the Modal already stacks footers on phones.

## Consequences

The owner row shows the name the page states, which is the name the first invitation's mail carries. An index page's name longer than its pill ends in an ellipsis on every width.
