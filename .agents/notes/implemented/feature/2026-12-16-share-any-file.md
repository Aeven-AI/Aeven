# Agent Note: Share any file by public link

Status: implemented

English | [中文](2026-12-16-share-any-file.zh.md)

## Problem

Share sat on app pages only, and its dialog invited people by email, which from the desktop app always failed with “Couldn’t update the invitations.” The desktop Host built the invitation link from the origin of the app that asked, `http://127.0.0.1:<port>`, and the Aeven API refuses to mail a link outside `sites.linkOrigins` (`invalid-link`). Fixing the link alone would not let the invited reader in: they open it on the web app, whose Host neither knew the site was shared (the `shared` mark stays on the device that invited) nor had always read the owner’s site records.

## Decision

**A file shares as a message does, by link only.** The Files pane shows Share on every file that is on this device, before Open with, or beside Publish on an app; the Created page's popups and lightbox show Share left of Open chat. The dialog is the message share dialog, titled Share file: its card, Create link, which publishes a copy of the file to the Aeven API at `/s/<shareId>` through `messageShare.createFile`, and Manage, the same list of created links. It has no email invitations. `ui-message-share` hands the dialog out as the `shareLinks` client service. A refused share opens an error dialog over the share dialog, as Publish does.

**The card shows the file's picture.** `artifactThumbs.picture` returns the picture the Artifacts page draws of a file: a page's or document's screenshot, a PDF's first page, an image, or a video's frame. `messageShare.createFile` sends it ahead of the file's bytes (`pictureBytes`); the API fills the link's card with it, fading under the Æven mark and wordmark, stores it as `preview-v<n>.png`, and shows it on the link's page for a file the page has no viewer for. `previewFile` asks `POST /api/shares/files/card` for the same card, so the dialog shows what the link will unfurl with. The page plays a video with the app's controls, opens an image full-screen, shows a Markdown file as a reply, and shows any other file's picture; a document offers Open, which shows a PDF in a new tab and hands any other document to the reader's app, beside Download. Nothing it serves runs script on its origin.

**An app's link shows the app running.** For an `.html` page, `createFile` has `appProjects.shareSite` build the page's folder as a publish does and upload it to a site of its own on `*.aeven.app`, named from the account, the conversation and the folder, and sends its address as `site`; the link's page frames it. The page's own site and its published state stay as they are.

**Invitations from the desktop work where they are still made.** `app-preview` takes `appUrl`, the origin of the app an invited reader signs in to; the desktop bundle sets `https://chat.aeven.io`. `/api/app-preview/enter` admits the reader through `GET /api/sites/access/:name` alone, and reads the site owner's records (`siteOwner`) when this Host has not. The invitation routes keep a copy of the file's folder and its site record for the account's other devices.

## Alternatives considered

- **Invitations by email beside the link.** Dropped from the dialog: one way to share, the way a message shares.
- **The card drawn on the Host.** The API already draws message cards with the brand face and field; the Host sends a picture, and both cards come from one renderer.
- **A public link through the folder's published site.** Publishing would make every file of the folder public at once; a file link carries one copy.
- **Framing the app's preview site.** The preview is served by the owner's device and admits only the owner and invited readers; a shared link must open for anyone while that device is off.
- **Showing a PDF inside the link's page.** The page shows the PDF's picture; Open shows the PDF itself in the browser's own viewer.

## Consequences

- A file link holds the file as it was when the link was created; creating it again replaces the copy and its picture. Files over 64 MiB, the API's `shares.maxFileBytes`, are refused; a picture over `shares.maxPictureBytes` is refused.
- A file with no picture, or one whose drawing fails, gets the name-only card.
- A Created card whose file is not on this device, such as a generated clip, shares the stored copy its conversation's log cites (`copy`), keyed by that copy, and its card picture is drawn from the copy (`artifactThumbs.pictureOfCopy`). A card with neither file nor copy reports the file cannot be found.
- A Created card of a file with a link shows the share mark where a published app shows its globe; the globe prevails. `messageShare.fileLinks` asks `POST /api/shares/files/lookup` under the same key `createFile` uses, so the page needs no copy of the account's link list.
- A page this device does not hold, such as one made in a desktop folder file sync does not carry, shares from the copy its device kept of the folder, the one View opens here. A folder synced without `node_modules` takes the library files its pages load from that copy, for a share and for a publish alike, so the app online has every file the preview has.
- The Created links list shows each link's card as a round picture, its type, and a title that tells the links apart: a page's own `<title>`, which the API reads from the stored file, and a conversation's title, which only its owner's list shows. A link stored under a page's file name is retitled when it is next listed.
- Sharing an app builds and uploads it, which can take up to `siteTimeoutMs`; sharing it again replaces the copy, and a build that fails answers `unavailable`.
- The API deploys before the Host: an older API has no `/api/shares/files/card`, takes no `pictureBytes` or `site`, and answers no `siteOwner`.
