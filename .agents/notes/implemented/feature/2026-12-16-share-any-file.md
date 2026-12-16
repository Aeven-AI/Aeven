# Agent Note: Share any file by public link

Status: implemented

English | [中文](2026-12-16-share-any-file.zh.md)

## Problem

Share sat on app pages only, and its dialog invited people by email, which from the desktop app always failed with “Couldn’t update the invitations.” The desktop Host built the invitation link from the origin of the app that asked, `http://127.0.0.1:<port>`, and the Aeven API refuses to mail a link outside `sites.linkOrigins` (`invalid-link`). Fixing the link alone would not let the invited reader in: they open it on the web app, whose Host neither knew the site was shared (the `shared` mark stays on the device that invited) nor had always read the owner’s site records.

## Decision

**A file shares as a message does, by link only.** The Files pane shows Share on every file that is on this device, before Open with, or beside Publish on an app; the Created page's popups and lightbox show Share left of Open chat. The dialog is the message share dialog, titled Share file: its card, Create link, which publishes a copy of the file to the Aeven API at `/s/<shareId>` through `messageShare.createFile`, and Manage, the same list of created links. It has no email invitations. `ui-message-share` hands the dialog out as the `shareLinks` client service. A refused share opens an error dialog over the share dialog, as Publish does.

**The card shows the file's picture.** `artifactThumbs.picture` returns the picture the Artifacts page draws of a file: a page's or document's screenshot, a PDF's first page, an image, or a video's frame. `messageShare.createFile` sends it ahead of the file's bytes (`pictureBytes`); the API draws it on the link's card beside the file's name, stores it as `preview-v<n>.png`, and shows it on the link's page for a file the page has no viewer for. `previewFile` asks `POST /api/shares/files/card` for the same card, so the dialog shows what the link will unfurl with. The page plays a video or audio file and shows an image or a PDF, with Download; nothing it serves runs script on its origin.

**Invitations from the desktop work where they are still made.** `app-preview` takes `appUrl`, the origin of the app an invited reader signs in to; the desktop bundle sets `https://chat.aeven.io`. `/api/app-preview/enter` admits the reader through `GET /api/sites/access/:name` alone, and reads the site owner's records (`siteOwner`) when this Host has not. The invitation routes keep a copy of the file's folder and its site record for the account's other devices.

## Alternatives considered

- **Invitations by email beside the link.** Dropped from the dialog: one way to share, the way a message shares.
- **The card drawn on the Host.** The API already draws message cards with the brand face and field; the Host sends a picture, and both cards come from one renderer.
- **A public link through the folder's published site.** Publishing would make every file of the folder public at once; a file link carries one copy.

## Consequences

- A file link holds the file as it was when the link was created; creating it again replaces the copy and its picture. Files over 64 MiB, the API's `shares.maxFileBytes`, are refused; a picture over `shares.maxPictureBytes` is refused.
- A file with no picture, or one whose drawing fails, gets the name-only card.
- A Created card whose file is not on this device shares nothing: the dialog reports the file cannot be found.
- The API deploys before the Host: an older API has no `/api/shares/files/card`, takes no `pictureBytes`, and answers no `siteOwner`.
