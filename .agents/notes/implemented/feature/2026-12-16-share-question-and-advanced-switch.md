# Agent Note: The question in shared links, and the Advanced switch

Status: implemented

English | [中文](2026-12-16-share-question-and-advanced-switch.zh.md)

## Problem

A shared link showed the reply alone, so a reader often could not tell what it answered. Settings › General also showed every row at once; rows most people never change, such as Notifications and Use your Chrome, sat among the everyday ones.

## Decision

**A shared link shows the question by default.** `@aeven/host-message-share` registers a per-account `message-share` settings namespace with `includePrompt`, on by default, and reads it when it builds a snapshot. The prompt is the text of the last message with a `user` source before the shared reply in the Session log, so context a plugin injects as a user-role message is never published, and neither are that message's images. The Aeven API already stored a `prompt`; its share page now draws it as the web app draws a sent message, a bubble on the right above the reply. The share dialog says the question becomes public while the setting is on.

**The Host enforces the choice.** The share request carries no flag: the Host reads the account's setting in the operation that publishes, so no caller can publish the question against it.

**Advanced is a switch.** The Advanced heading of Settings › General carries a switch, off by default and stored per account in the `ui-advanced` namespace. Every row ordered after the heading (990) shows only while it is on. Notifications (991), Use your Chrome (992) and Include the question when sharing (993) moved under it. The rows are siblings in order, so a hidden marker after the heading and a sibling selector hide them in CSS; no row needs to know about the switch.

## Alternatives considered

- **A flag on the share request, read from the client's setting.** The Host would publish whatever the flag said; reading the setting where the snapshot is built keeps the decision with its owner.
- **A slot filter for Advanced rows.** `renderSlot` filters by one id only; ordering already marks the Advanced rows, and the sibling selector needs no renderer change.

## Consequences

- Links created before this change keep an empty prompt and show the reply alone until they are shared again.
- A row registered with an order above 990 joins the Advanced rows and is hidden while the switch is off.
