# Agent Note: Publish errors open a dialog, and the refused delete unpublishes the conversation's apps

Status: implemented

English | [中文](2026-12-09-publish-errors-in-dialogs-and-delete-unpublishes.zh.md)

## Problem

The publish dialog showed a failed publish, update, unpublish or rename as red text beside its buttons, where it was easy to miss. The dialog that refuses to delete a conversation with a published app offered only Close, so its owner had to find the page, open its publish dialog and unpublish there before deleting again.

## Decision

Every failure of the publish dialog opens the product's error dialog over it: the title "That didn't work", the reason as its description and an OK button, as the conversation's own failure dialogs do. A refused name stays in the field after OK so its owner can correct it. Escape reaches both dialogs' document listeners in one keydown, so the publish dialog ignores Escape while the error dialog shows.

The refused-delete dialog offers View, which opens the first published address, and Unpublish. Unpublish posts `{ sessionId }` to `POST /api/app-preview/unpublish-session`, which takes down the published copy of every site of that conversation the caller owns and answers the first refusal; the dialog then asks again to delete the conversation. The route and `POST /api/app-preview/unpublish` share one take-down step, which withdraws a publish forwarded to another device that has not started and has the account directory, or this Host, stop serving the copy.

## Alternatives considered

**Carry each site's page in the delete refusal and call the single-page unpublish route per site.** The refusal's `apps` field is a list of addresses read by the session controller and the SDKs; widening it changes a wire format across packages for one dialog, while the Host already finds a conversation's sites by its id.

**Delete the conversation right after Unpublish.** The button says Unpublish, so it does only that; the delete keeps its own confirmation.

**Keep the inline error and make it more visible.** The owner asked for a dialog, and the product already has one error dialog pattern.

## Consequences

- An unpublish from the refused-delete dialog that fails is logged to the console and leaves the dialog open, the same as a failed delete.
- View opens only the first address when a conversation published several apps.
- The client UI that refuses a delete names an app-preview route; the refusal reaches it only when the app-preview plugin answers `api-session/published-apps`.
