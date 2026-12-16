# Agent Note: Share any file by link or invitation, and invitations from the desktop

Status: implemented

English | [中文](2026-12-16-share-any-file.zh.md)

## Problem

Share sat on app pages only, and inviting someone from the desktop app always failed with “Couldn’t update the invitations.” The desktop Host built the invitation link from the origin of the app that asked, `http://127.0.0.1:<port>`, and the Aeven API refuses to mail a link outside `sites.linkOrigins` (`invalid-link`). Fixing the link alone would not let the invited reader in: they open it on the web app, whose Host neither knew the site was shared (the `shared` mark stays on the device that invited) nor had always read the owner’s site records.

## Decision

**The app address is configuration.** `app-preview` takes `appUrl`, the origin of the app an invited reader signs in to. The desktop bundle sets `https://chat.aeven.io`; the hosted Host leaves it unset and keeps the origin of the app that asked, `chat.aeven.io` or `chat.aeven.app`.

**The account directory decides who enters.** `/api/app-preview/enter` admits the reader through `GET /api/sites/access/:name` alone, without the local `shared` mark. The API’s answer names the site’s owner (`siteOwner`), so a Host that has not read that owner’s site records reads them before it looks the site up.

**Inviting keeps the folder’s copy.** The invitation routes keep a copy of the file’s folder and its site record for the account’s other devices, as opening a page does, so a file whose folder has no page also reaches the web app.

**A file shares as a message does.** The Files pane shows Share on every file that is on this device, before Open with, or beside Publish on an app. The dialog is the message share dialog, titled Share file: its card, Create link, which publishes a copy of the file to the Aeven API at `/s/<shareId>` through `messageShare.createFile`, and Manage, the same list of created links. The API's page for a file link plays a video or audio file, shows an image or a PDF, and offers Download; any other type downloads, and nothing it serves runs script on its origin. `ui-message-share` hands the dialog out as the `shareLinks` client service, and the Files pane puts its invitations under the link.

**Invitations stay for people with an Æven account.** Under the link, Invite is the outline button; the dialog keeps the invitations it last showed for the file, so opening it again draws them at once, and draws no spinner while the first read runs.

## Alternatives considered

- **Sync `shared` in the kept site record.** The mark would need its own change time to settle between devices, and the directory already holds the invitations.
- **One site per shared file.** Scoping a share to one file would need a site keyed by file as well as folder; a page already needs its whole folder.
- **A public link through the folder's published site.** Publishing would make every file of the folder public at once; a file link carries one copy.

## Consequences

- An invited reader can open every file of the shared file’s folder; a file link shows only its own copy.
- A file link holds the file as it was when the link was created; creating it again replaces the copy. Files over 64 MiB, the API's `shares.maxFileBytes`, are refused.
- The web app’s Host asks the Aeven API on every enter, including the owner’s own.
- The enter route needs an Aeven API that answers `siteOwner`; an older API admits nobody, so the API deploys first.
