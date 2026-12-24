# Agent Note: The question in shared links, and the Advanced rows

Status: implemented

English | [中文](2026-12-16-share-question-and-advanced-switch.zh.md)

## Problem

A shared link showed the reply alone, so a reader often could not tell what it answered. Settings › General also showed every row at once; rows most people never change, such as Notifications and Your Chrome, sat among the everyday ones.

## Decision

**A shared link shows the question by default.** `@aeven/host-message-share` registers a per-account `message-share` settings namespace with `includePrompt`, on by default, and reads it when it builds a snapshot. The prompt is the text of the last message with a `user` source before the shared reply in the Session log, so context a plugin injects as a user-role message is never published, and neither are that message's images. The Aeven API already stored a `prompt`; its share page now draws it as the web app draws a sent message, a bubble on the right above the reply. The share dialog says the question becomes public while the setting is on.

**The Host enforces the choice.** The share request carries no flag: the Host reads the account's setting in the operation that publishes, so no caller can publish the question against it.

**Advanced is a heading over the rows few people change.** The section opens with the Appearance rows (-10), which name its navigation entry and title; a General heading (-5) follows them, over everyday rows such as Notifications, Run in background and Share question. Every row ordered after the Advanced heading (990) is an Advanced row and always shows. Your Chrome (992) comes first; Suggestions (1010), Enter while busy (1011) and Permissions (1012) come last.

## Alternatives considered

- **A flag on the share request, read from the client's setting.** The Host would publish whatever the flag said; reading the setting where the snapshot is built keeps the decision with its owner.
- **A switch on the heading that hides the rows until it is turned on.** With the switch off, the rows look missing, and settings such as Permissions cannot be found.

## Consequences

- Links created before this change keep an empty prompt and show the reply alone until they are shared again.
- A row registered with an order above 990 joins the Advanced rows.
- A `ui-advanced` section stored while the heading had a switch stays in the settings document and is not read.
