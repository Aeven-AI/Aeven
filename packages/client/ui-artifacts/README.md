---
description: "The Created page at /created and its sidebar row: every finished file Æven made across the account's conversations as date-grouped cards, with kind filters, search, a lightbox for pictures and clips, and popups that open a file or its conversation."
kind: "package-reference"
---

# @aeven/client-ui-artifacts

English | [中文](README.zh.md)

## Summary

The Created page shows the files Æven finished across the account's conversations as date-grouped cards, with All, Apps, Images, Videos, Slides, Resumes, and Documents filters and a search. A plain click on a picture or clip opens the conversation's lightbox, which pages through every picture the page lists, or every clip; its Open chat button, left of Download, opens the shown file's chat as a popup's Open chat does, and its Share button, left of Open chat, opens the shown file's share dialog over the lightbox. A plain click on any other card opens a popup in the Inspiration page's popup layout: the card's picture, or a Markdown document's own text, beside the title, the kind, and the date, with its actions. Open chat opens the card's conversation with the file in the right sidebar's Files pane. A round Share button between View, or Open, and Open chat opens the file's share dialog over the popup; all three are black with white ink, and the two labelled ones share the row's width equally. Share shows where the message share plugin provides `shareLinks`. The other action, View for an app and Open for any other file, opens the file itself: an app's published site, or its preview site while unpublished, in the page's default browser through `sitePages.openIn` on a desktop Host and through `sitePages.view` elsewhere and for an app with no page file, such as a phone app, a file on a desktop Host in its own application, and elsewhere the file in a new browser tab; a Markdown document and a desktop file held only as a stored copy have no such action. A Markdown document's popup grows from its loading height to the text's as the text fades in. A modified click opens the card's own link in a new tab. A reload shows the last list from browser storage while the Host reads the fresh one. Lists, searches, and pictures come from the Host; while it is out of reach the page shows the kept list, or Try again when none was kept.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose it in a web client that should offer the Created page. It injects `slots`, `locale`, `uiWorkspace`, `sessions`, `remote`, and `remote.artifacts`, and reads `sidebarFiles`, `remote.session`, and `remote.workspaceFiles` when present; it has no configuration. `apply` registers the `artifacts` dictionaries (English, Chinese, Spanish), the start addresses, the sidebar row, and the page inside effects on the plugin fiber, so disposing the fiber withdraws all of them.

The page claims seven start addresses through `uiWorkspace.registerStartAddress`: `/created` for All and `/created/apps`, `/created/images`, `/created/videos`, `/created/slides`, `/created/resumes`, and `/created/documents` for the filters, so a filtered view can be linked and reloaded. Each claim sets the composer placeholder ("Make something") and `builtInWorkspace: true`, so a message typed there starts a chat in the built-in Workspace rather than in the project folder that was open. Each address fills the `conversation.start` slot with the same page and its filter chosen; pressing a filter opens that filter's address.

The `sidebar.nav` row "Created" sits at order 1, under Bots and above Inspiration, and links to `/created`; a plain click opens the page in place and clears any search, and a modified click is left to the browser.

The page reads the list with `remote.artifacts.list`, one page of conversations per call, following `nextCursor` until it is `null`, so the first cards show while older conversations are still being read. It searches with `remote.artifacts.search({ query })` once typing pauses for 150 ms, and again every 2 s while the answer reports `complete: false`; the search keeps the page's date order and shows only matches inside the chosen filter, and the query is written into the address as `#!q=<text>` so a reload or the back button restores it. The `artifacts/change` Remote event replaces one conversation's artifacts in the shown and kept lists.

A published app’s top-left button opens its public address in a new tab and stays unchanged on hover. Any other file with a public link shows the share mark there instead, which opens the link; the page asks `shareLinks.fileLinks` once for each batch of cards it draws, and again for every drawn card once the share dialog closes. While the session list loads, clicking a cached card follows its link directly. A card's link is its conversation's address with the file named in a hashbang fragment, `/c/<uuid>#!file=<path>&copy=<attachment id>`. While an app's page shows as its code, such as after the app card's Source code or the Files pane's source toggle, the fragment adds `&view=source`, and an address with it opens the page through `sidebarFiles.source`; it drops again once the page shows running. Open chat in a card's popup, a link opened on its own such as in a new tab or by a reload, and a link entered while that conversation is on screen all call `sidebarFiles.open(sessionId, path, copy)` once the Files pane is available, passing the stored copy's `/api/attachment-file` URL when the artifact has one. The address carries the fragment while a Files pill shows the file, read through `sidebarFiles.shows` and `sidebarFiles.subscribe`, so a reload opens the file again; the fragment leaves the address once no pill shows the file, such as after the reader closes it or moves to another conversation, and when the sidebar has no viewer for it or reports it missing. A card of a file another device holds with no stored copy here, other than a page, shows the missing-file dialog through `sidebarFiles.showMissing` on the Created page instead of opening its conversation. A card that carries `site`, a published app whose files this device lacks, links to that address and opens it in a new tab.

Other Client plugins open a file the same way through the `artifactLinks` service this plugin provides: `artifactLinks.open({ sessionId, path, attachmentId })` opens the file in the Files sidebar and keeps its fragment in the address while a Files pill shows it, which is how a produced app card's Preview survives a reload.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The page draws 24 cards as it opens and 12 more each time the reader comes within two screens of the last one. A card draws again only when what it shows changed, and a list read again that holds the same files changes nothing on the page.

Each artifact has one Host kind (`page`, `image`, `video`, `slides`, `document`, `pdf`) and an optional family (`resume`, `deck`). A page shows under Apps, and also under Resumes or Slides when it belongs to a résumé or a deck; an image under Images; a video under Videos; slides under Slides; a document or PDF under Resumes or Slides by its family, else Documents. Cards group into Today, Yesterday, Previous 7 days, Previous 30 days, then one group per calendar month, newest first, four to a row, three below 721 px of content width and two below 449 px.

A card tries picture addresses in order (`pictures.ts`). Every kind asks first for the Host's card picture at `/api/artifact-preview`, a small still addressed by session and path and, where the list gave the artifact a `thumb`, by that picture id, which makes the answer one the browser keeps for good. An Office or iWork file asks before it for the picture of the PDF the same Session exported beside it. An image or video then falls back to its stored copy, or to the file through `sidebarFiles.fileUrl` when no copy was kept and the file is on this device. A stored-only artifact, such as a generated picture or clip, and a file not on this device ask for the card picture drawn from the stored copy; a file not on this device with no copy shows the picture another device stored for it, or none. At most four pictures load at once, eight where the page came over HTTP/2 or HTTP/3, cards within 300 px of the viewport first. The page draws 48 cards at first and 48 more whenever the reader comes within a screen of the last one drawn; a return to the same history entry with the back button draws as many as it left and scrolls back to its offset. While the page opens on a pill's address, and while a quick search is on its way, one loader under the pills hides every card. It fades in fully and stays until the cards are drawn and the pictures on screen have loaded, for at most 1 s once cards are listed, then fades out as the cards fade in together. The card's background takes the average colour of the picture's lower half. A card with no picture that loads shows its kind's file glyph.

A Motion film is a `video`. One whose call stored a page is listed `pending`, with no copy: its card posts the Session and call to `/api/motion/film-video` once per page visit, and the Host's change notice replaces the card when the video is stored.

The browser keeps one record per signed-in account in `localStorage` under `aeven.created.<userId>` (`local` without a sign-in): the last complete list and up to 4,000 picture outcomes (which address loaded and the card's colour), written at most once per 500 ms. A reloaded page paints kept cards from the browser cache; each page of the fresh read replaces its own conversations' cards, so new work shows with the first page, and the complete list replaces the rest. A card whose picture had no source that loaded is kept as such: the next visit shows its paper card at once, with no spinner, and asks its sources once more behind it.

| File | Holds |
|---|---|
| [src/client/index.ts](src/client/index.ts) | Start addresses, sidebar row, Remote calls, picture sources, artifact links |
| [src/client/ArtifactsPage.tsx](src/client/ArtifactsPage.tsx) | Filters, search, list reading, date groups, cards, the lightbox |
| [src/client/ArtifactDialog.tsx](src/client/ArtifactDialog.tsx) | A card's popup |
| [src/client/links.ts](src/client/links.ts) | Artifact link format and parsing |
| [src/client/kept.ts](src/client/kept.ts) | The per-account browser record |
| [src/client/groups.ts](src/client/groups.ts) | Date groups and per-conversation list updates |
| [src/client/slots.ts](src/client/slots.ts) | The picture queue: four at once, eight where the page came over HTTP/2 or HTTP/3 |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these for the surfaces a card hands off to and the shell that hosts the page.

- [ui-sidebar-files](../ui-sidebar-files/README.md) — the Files pane that opens a card's file.
- [ui-workspace](../ui-workspace/README.md) — start addresses and the built-in Workspace.
- [Web client architecture](../../../docs/subsystems/web-client.md) — how browser plugin rows load and register slots.

-----

<a id="model-experience"></a>
## Model Experience

None, as the page only reads the account's artifacts through the `artifacts` Remote and opens them in the Files pane; it registers no tool, schema, or prompt section, and a message typed on a Created address is the reader's own message, which the conversation owns.

#### KV Cache effect

None; the page sends no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the page shows and what it leaves to the Host and the Files pane.

- **No invariant companion** — No runtime invariant companion is published because the only state the package keeps, the browser record of the last list and picture outcomes, is a display cache that each complete `artifacts.list` read replaces, so the Host's answer is the sole authority and there is no owned relation for an observer to check.
- **Opening a file needs the Files pane** — without `sidebarFiles`, a card opens only its conversation, and an artifact link opens nothing beyond the conversation.
- **Search runs on the Host** — matches come from `artifacts.search`; while the Host is still indexing, results grow on each 2 s retry rather than arriving at once.
- **The filter set is fixed** — the six filters are those listed above; a PDF has no filter of its own and shows under Resumes, Slides, or Documents by its family.
- **The kept list is per browser** — a browser that refuses storage keeps nothing, so each load waits for the Host before showing cards.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
