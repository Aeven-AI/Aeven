# Agent Note: Invitation links

Status: implemented

English | [中文](2026-12-17-invitation-links.zh.md)

## Problem

An invitation to a shared workspace or chat was mailed with a link to the app's front page. A reader without a session met the plain sign-in screens, which did not say who had invited them or which address to use, and a reader who had joined had to find Accept in Notifications. Someone signed in with another address saw nothing at all. Invitations sent no push, inviting an address again was refused, and an account that accepted before a member's device had sealed it the project key saw an empty project without an explanation.

## Decision

Each invitation has its own page, `/invite/<offer id>`, and its mail has one button that opens it. `GET /api/invitations/<offer id>` answers without a session: who invited which address to what while the invitation is open, and only how it ended afterwards. The id is 128 random bits and travels only in mail and push, so knowing it is the permission to read those fields; accepting still needs the account that holds the address.

Signed out, the sign-in screens show that invitation in place of their title, start on sign-up for an address without an account, fill the address in, and return to the link after any kind of sign-in. Signed in, the mail link joins at once, because opening it is the answer, and a notification asks first, because a tap on one is not. One controller in the account plugin, `InvitationJoin`, serves the link, the notification and Accept in Notifications, and shows one dialog for what can stand in the way.

The owner's and the admins' Hosts seal the project key to an invited account as soon as it has a public key, which usually precedes the acceptance. When an account still lacks the key, the relay asks every connected member's Host to read its projects, which seals it. While none is online the dialog names the member it waits for.

Inviting an address with an open invitation mails that invitation again, at most every five minutes and five times in all.

The mail, the sign-in screens and the dialog draw the inviter the same way, as their picture or their initial, and the mail has the sign-in screens' type sizes.

## Alternatives considered

**Join from the mail link without an account check.** A forwarded mail would then admit whoever opens it.

**Ask before joining from the mail link too.** The mail already says who invites the reader to what, and its button says Join.

**Put the project key in the link.** The content would be readable at once, and by anyone the mail reaches, the mail providers included.

**Return the reader to the invitation through a query parameter of the sign-in address.** The sign-in screens already return to a kept page across provider windows and verification steps; a parameter would be lost in them.

## Consequences

- Whoever holds an open invitation's link can read the inviter's name and picture, the title and the invited address, and whether that address has an account.
- The sign-in screens wait up to four seconds for the invitation, under the boot's cover, only when one was followed.
- A page that opens from an older mail keeps working: its link leads to the app, where Notifications lists the invitation.
