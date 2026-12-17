---
description: "Share action for the Web GUI: the share button before branch in the assistant message's action row, the share dialog with its thumbnail and link, and the link manager."
kind: "package-reference"
---

# @aeven/client-ui-message-share

English | [中文](README.zh.md)

## Summary

This package adds sharing to the Web GUI. It contributes the `share` entry of the finalized assistant message's action strip, a lucide `share-2` button directly before branch. The button opens a dialog that starts with the card the link will unfurl with in chat apps, says the link makes the response public, and the question that led to it while **Include the question when sharing** is on, and offers **Manage**, a black disc with the lucide `list` glyph, and **Create link**. A dialog opened on a message or file that already has a link shows that link as a pill that opens it, with a **Stop sharing** disc that deletes it, and its card as the API stored it, without drawing it again; the primary button then reads **Copy link**. Create link publishes the message through the `messageShare` Remote of [host-message-share](../../host/message-share/README.md) and copies the URL, or opens the system share sheet on a touch device; while it works, a spinner takes the place of its link glyph and the button keeps its width. Manage, titled **Shared files & chats**, lists every link the signed-in account created, each with a 60px round picture, a file's own thumbnail or a message's text, its title, **Chat** or **Created**, and its date, loading more as the list scrolls, with a **Stop sharing** action per link. The package also adds **Include the question when sharing** to the Advanced rows of Settings › General; it writes `includePrompt` in the per-account `message-share` namespace that host-message-share registers, on by default.

Files share through the same dialog. The package provides the `shareLinks` client service, whose `FileShareDialog` is the dialog titled **Share file** for one workspace file: Create link publishes a copy of the file through `messageShare.createFile`, and Manage opens the same link manager. The thumbnail is the file's card: its picture from the Artifacts page beside its name. The service's `fileLinks` answers which of a list of files already have a link, through `messageShare.fileLinks`; the dialog finds its own file's link the same way, and a message's through `messageShare.messageLink`.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this plugin alongside `ui-conversation` and the Host's `host-message-share` row. The share button appears in the action row of each turn's closing assistant message, after feedback and read aloud and before branch. The dialogs are the product's `Modal`; every string lives in the `share` locale namespace in Chinese, English, and Spanish.

### Failures

A refused share, a failed page load in the link manager, and a failed delete each open an error dialog over the dialog they came from, which stays open; a failed delete leaves the row in place. Closing the error dialog after a failed page load lets the list load that page again.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The package registers the `share` entry (order 30) of `conversation.chat.assistant-actions`. Its injected face binds the Session id into six verbs over `ctx.remote.messageShare`, folding a carrier failure into the `unavailable` code, and the `drawn` and `known` verbs that read the cards drawn and the links seen in this page. The plugin keeps the last answer about each message's and file's link, from the Created page's badge lookup and from earlier dialogs; a dialog opens on it at once and takes over what the Host finds when asked again behind it. `shareLinks.prepare` readies a file's dialog before it opens: it loads the stored card of a link that exists, and with `draw` it asks the API to draw the card of a file without one, which the dialog then shares instead of asking twice. The Created popup calls it as it opens, and with `draw` when the pointer or the focus reaches Share. The thumbnail of a link that exists is the card the Aeven API stored for it, at the link's `card` URL; otherwise, and when that image fails to load, it is the preview card the `preview` verb asks the API to draw when the dialog opens, the same image the link stores. The plugin keeps the last 16 drawn cards, by message or by file, for as long as the page is open: the dialog reopened on one shows its card at once, draws it again, and swaps the image only when the new card differs; the API keeps drawn cards too, so drawing the same card again and creating its link do not redraw it. A #f2f2f2 sheet with the black loading mark holds the thumbnail's 3:2 place, with 20px corners, and fades out once the image has loaded; a refused preview leaves the thumbnail out unless an earlier card is showing. The link manager names a shared response after its conversation when the page's session list holds one, instead of the opening words its public page shows; a file keeps the title the Aeven API stored, which is a web page's own `<title>`, else the file's name. A shared file's row shows the thumbnail its Created card shows: the Created page hands `shareLinks.registerPictures` the files that have one, and the Host's file lookup says which link is whose, since a listed link names its file only by a hash. A file without one, and a shared message, shows its link card cropped to its text on the grey disc. The list pages with the API cursor and loads the next page when a sentinel below the last row enters the list's scroll area.

| File | Role |
| --- | --- |
| [`src/client/index.ts`](src/client/index.ts) | Plugin entry: dictionaries and the slot entry |
| [`src/client/ShareAction.tsx`](src/client/ShareAction.tsx) | The button and which dialog is open |
| [`src/client/ShareDialog.tsx`](src/client/ShareDialog.tsx) | Share dialog: thumbnail, link pill with its Stop sharing disc, Manage and Create link |
| [`src/client/FileShare.tsx`](src/client/FileShare.tsx) | A workspace file's share dialog and the `shareLinks` service it is handed out by |
| [`src/client/ManageLinksDialog.tsx`](src/client/ManageLinksDialog.tsx) | Link manager with paging and per-link delete |
| [`src/client/link-title.ts`](src/client/link-title.ts) | What the link manager calls a link |
| [`src/client/ShareThumb.tsx`](src/client/ShareThumb.tsx) | Loads and shows the preview card |
| [`src/client/known-links.ts`](src/client/known-links.ts) | The links seen in this page, for opening the dialog on them |
| [`src/client/drawn-cards.ts`](src/client/drawn-cards.ts) | The cards drawn in this page, for reopening the dialog |
| [`src/client/locales.ts`](src/client/locales.ts) | `share` dictionaries |

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as sharing never enters the Session log or the model context.

#### KV Cache effect

None; sharing touches no request content.

## Known Limitations and Deferred Work

- **The thumbnail needs the Aeven API**: the card is drawn there, so without a connection or a signed-in account the dialog opens without it.
- **Chat view only**: the trajectory and waterfall views render no share action.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. The plugin owns one slot registration and one dictionary registration, both released by their effects, so no second authority exists to check at runtime.
