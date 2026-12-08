# Agent Note: A Deleted Chat Takes Its Unpublished App with It

Status: implemented

English | [中文](2026-12-08-a-deleted-chat-takes-its-unpublished-app-with-it.zh.md)

## Problem

Deleting a conversation promises that everything recorded about it is gone. For a conversation that made an app, four things stayed:

- The site record in `app-preview`'s registry and its name in the account directory, which counts toward the account's site limit for good.
- A published copy, which kept answering at its public address. The unpublish route finds the page through its conversation, so the owner could no longer take it down from the app.
- The app's cloud database, with whatever its visitors entered.
- The app's folder in the account's `chats` folder, without the files the log records the conversation created: packages, build output and scripts a command wrote stayed.

No plugin listened for `session-persistence/erased` on behalf of a site, and the Aeven API had no call that gives a site up.

## Decision

The owner decided that a conversation with a published app is not deleted, and that the app says so in a dialog: the address is public and other people use it, so taking it down is a step of its own.

- `avn-api-session-controller` asks `api-session/published-apps` before a delete and refuses with `session/delete-unavailable`, reason `published-app`, naming the addresses. The client's `sessions.delete` throws `SessionDeleteError` with the Host's error; the workspace browser shows a dialog that names the app and tells the reader to unpublish it first.
- `avn-host-app-preview` answers that event, and on `session-persistence/erased` removes each unpublished site of the conversation: its database, then its row in the account directory through the new `DELETE /api/sites/:siteId`, then its registry record and what was kept of it for the account's other devices. Only the device that asked calls the API; every device forgets its own record.
- `avn-working-directory` asks `working-directory/erased-folders` and removes each named folder that lies inside `chats` and that the erased log produced a file in. `app-preview` names a site's folder only when no other conversation has a site for it.

## Alternatives considered

**Delete a published app with its conversation.** A public address would stop answering as a side effect of tidying a chat list, and its visitors' data would go with it.

**Keep a published app and delete only the conversation.** The site, its database and its folder would stay with no conversation to manage them from; the unpublish, rename and invite routes all find a site through its conversation.

**Have `app-preview` remove the folder itself.** The rule for what may be removed from `chats`, and the log fold that says what the conversation produced, are the working-directory service's.

## Consequences

- A site made before this change whose conversation is already deleted stays until it is removed by hand.
- A folder is kept when another conversation has a site for it, so an app continued from a second conversation survives the first one's delete; it is also kept when a conversation only previewed it.
- When the account directory cannot be reached, the site's record stays and a warning is logged; nothing retries it.
- The delete dialog still asks for confirmation before the Host is asked, so the reader learns about the published app after confirming.
