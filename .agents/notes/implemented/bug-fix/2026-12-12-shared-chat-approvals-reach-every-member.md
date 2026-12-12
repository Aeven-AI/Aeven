# Agent Note: Every member of a shared project's chat sees and answers its approvals and questions

Status: implemented

English | [中文](2026-12-12-shared-chat-approvals-reach-every-member.zh.md)

## Problem

In the hosted ZenWax chat, a shared project's chat, a turn asked for approval to click on `zenwax.aeven.app` in the preview. The person watching the chat was signed in as another member than the one whose message had started the turn, and saw nothing: `@aeven/api-gateway` delivered an Agent-scoped waterfall only to the Clients of the account the turn acts for (`Session.actor`), so the turn waited on an approval no open window showed until the person stopped it.

## Decision

`scopedEventAudience` in `@aeven/api-gateway` gives `approval/request` and `user-questions/request` of a shared project's Session the project as audience, so `IdentityUsers.mayReach` delivers them to every member's Clients; the first answer settles the request and withdraws the others, as it already did across one account's windows. An approval whose `allowSessionCoverage` is `account` stays with the turn's member: it acts through that member's connected account, such as sending from their mailbox. Every other scoped waterfall, such as `browser/automation` and `location/request`, still reaches only the turn's member, whose browser and device serve it.

## Alternatives considered

**Keep approvals with the member who started the turn.** A turn a background job or another member's message continues has no one watching on that account, and a member in the chat cannot unblock it.

**Let every member answer connected-account approvals too.** Another member would then approve a send from someone else's mailbox.

## Consequences

A member who did not start a turn can allow or reject its browser clicks and sandbox escalations and answer its questions, and the turn runs on with that answer under the account it acts for. A member removed from the project stops receiving them, because `IdentityUsers.mayReach` checks the project role at delivery.
