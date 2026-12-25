---
description: "Public links to shared assistant messages: the messageShare Remote publishes a message to the Aeven API, lists the signed-in account's links, and deletes them."
kind: "package-reference"
---

# @aeven/host-message-share

English | [中文](README.zh.md)

## Summary

`@aeven/host-message-share` lets a signed-in user publish one finalized assistant message at a public URL, with the text of the last message the person sent before it while the account's `includePrompt` setting is on. It registers that setting per account in the `message-share` namespace, on by default, and Settings › Appearance writes it; a message's images are never published with it. The Host builds the snapshot from the persisted Session log, never from text a browser sends, and sends it to the Aeven API's `/api/shares` routes with the user's own `AEVEN_TOKEN`; the API files every link under that account and serves it at `/s/<shareId>`. Sharing the same message again refreshes the snapshot behind the same link. The `messageShare` Remote also draws the link's preview card before the link exists, lists the account's links a page at a time, and deletes one or all of them; the browser half is [ui-message-share](../../client/ui-message-share/README.md).

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The `avn-web-app` bundle mounts it with `apiUrl` from `AEVEN_API_URL` and `workspaceMount` set to the `workspace-files` row's mount. It needs `sessionPersistence`, `sessions`, `credentials`, and `identityUsers`; `attachments` and `workspaceRegistry` are read when present.

### Configuration

| Field | Default | Effect |
| --- | --- | --- |
| `apiUrl` | required | Aeven API origin that stores and serves the links; HTTPS, or HTTP on loopback. |
| `credentialRef` | `AEVEN_TOKEN` | Credential holding each user's Aeven access token. |
| `timeoutMs` | `60000` | Budget for one API call. |
| `workspaceMount` | none | Path prefix of the workspace-files route, so a Markdown image served from it is published; omitted, such images are dropped. |
| `maxImages` | `8` | Images one share carries; later images are dropped. Must not exceed the API's `shares.maxImages`. |
| `maxImageBytes` | `4194304` | Largest image one share carries; larger images are dropped. Must not exceed the API's `shares.maxImageBytes`. |
| `imageMaxPixels` | `2560000` | Pixel budget an image content block is scaled down to before it is sent. |
| `imageTargetBytes` | `409600` | Encoded size an image content block is compressed toward before it is sent. |
| `maxFileBytes` | `67108864` | Largest file one file link carries; a larger file is refused as `too-large`. Must not exceed the API's `shares.maxFileBytes`. |
| `maxLookupFiles` | `500` | Files one `fileLinks` call names to the API at a time. Must not exceed the API's `shares.maxLookupFiles`, which also bounds a message lookup. |
| `siteTimeoutMs` | `600000` | How long `createFile` waits for `appProjects` to build and upload the running copy of an HTML page before it answers `unavailable`. |

### Remote methods

| Method | Request | Value |
| --- | --- | --- |
| `create` | `{ sessionId, messageId }` | The link: `shareId`, `url`, `card` (the stored card's URL, when the API names it), `title`, `sessionId`, `messageId`, `createdAt`, `updatedAt` |
| `list` | `{ cursor? }` | `{ items, nextCursor }`, newest first; `nextCursor` is `null` on the last page |
| `delete` | `{ shareId }` | `{ removed: true }` |
| `deleteAll` | none | `{ removed }`, the number of links deleted |
| `preview` | `{ sessionId, messageId }` | `{ mediaType: 'image/png', data }`: the card the link unfurls with, base64-encoded; the API stores nothing |
| `createFile` | `{ sessionId, path, copy? }` | The link to a copy of one workspace file, with `kind: 'file'` and `file: { name, mediaType, size }` |
| `previewFile` | `{ sessionId, path }` | The card the file's link unfurls with, as `preview` draws a message's |
| `fileLinks` | `{ files: [{ sessionId, path }] }` | `{ links: [{ sessionId, path, link }] }` for the named files that already have a link |
| `messageLink` | `{ sessionId, messageId }` | `{ link }`: the message's link, or `null` when it has none, through `POST /api/shares/lookup` |

Every method answers `{ ok: true, value }` or `{ ok: false, error: { code } }`, where `code` is `signed-out`, `session-not-found`, `target-not-found`, `too-large`, `share-limit`, `not-found`, or `unavailable`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### The snapshot

The target is the append-origin `assistant/message` event whose message id matches; an interrupted message is refused. Only that message is published, never a `user/message`, so neither the question nor injected context reaches a public page. Its text blocks become Markdown, followed by its image blocks, and the title is the first line of that Markdown. When a live Session has not yet stored the message, the Host flushes it and reads the log again.

### Files

`createFile` reads the file through `workspaceFiles.locateFile` and `fs.readBytes` as the acting user, under the read rule of the workspace-file route; when the workspace holds no file at `path` and the request names `copy`, it reads that stored copy from `attachments` instead, only if the Session's log cites it, and keys the link by the copy. An `.html` or `.htm` page this Host does not hold is read from the copy another device kept of its folder, through `appProjects.keptPage`, so a page that opens from that copy also shares from it; the same call answers the built page of an app with no page file, such as a phone app. It sends its bytes as the body of `POST /api/shares/files` with the media type its name gives. Where `artifactThumbs` runs, the picture it draws of the file goes ahead of the bytes, named by the `pictureBytes` query; the link's card fills with it under the Æven wordmark, and the link's page shows it for a file the page has no viewer for. For an `.html` or `.htm` file, `createFile` first has `appProjects.shareSite` publish a running copy of the page's folder to a site of its own, and sends that site's address as the `site` query, so the link's page shows the app running in a frame instead of its picture; the page's own site and its published state stay as they are. A refusal answers `signed-out`, `target-not-found`, `too-large`, or `unavailable`, the last for a build that fails, an app whose files hold a credential, or a Host without `appProjects`. `previewFile` sends the same picture to `POST /api/shares/files/card`, so the dialog's thumbnail is the card the link will unfurl with. The link's key is a hash of the file's workspace path, so the same file shared again, whatever spelling of its path the caller used, refreshes one link. `fileLinks` derives the same key for each named file through `workspaceFiles.workspacePath` and asks `POST /api/shares/files/lookup` in batches of `maxLookupFiles`; a page only a kept copy holds is asked for under its requested path, and a file whose Session or path the acting user cannot read is left out. A Host without the workspace-files route answers `unavailable`.

### Images

The Markdown names image `n` as `share-image:n`, and the bytes travel base64-encoded beside it; the API re-encodes them. An image content block is read from the attachment store as a scaled-down copy within `imageMaxPixels` and near `imageTargetBytes`. A Markdown image is published when its source is a file inside the Session's working directory or a registered workspace, either as a path or as a URL on the workspace-files route; the real path must stay inside one of those roots. An `https` or `data:` image stays as written, and any other source keeps only its alt text, because a reader of the public page could not load it.

### Source map

| File | Role |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `MessageShareService`: config, the `messageShare` Remote, Session inspection |
| [`src/snapshot.ts`](src/snapshot.ts) | Finds the message in the log and builds the Markdown, title, and images |
| [`src/api.ts`](src/api.ts) | `/api/shares` client and the mapping of API refusals to failure codes |
| [`src/types.ts`](src/types.ts) | Remote request, value, and failure types |
| — | No runtime invariant companion is published; links live only on the Aeven API, so the Host holds no second observation to check. |

</details>

-----

<a id="model-experience"></a>

A picture the message names from a local file is embedded only when it lies in the session's own directory or in a workspace the sharing account owns; one in another account's workspace is dropped ([decision](../../../.agents/notes/implemented/bug-fix/2026-12-25-shared-pictures-and-card-builds-stay-with-their-owner.md)).

## Model Experience

None, as sharing reads the Session log and never adds to it, so no request the model receives changes.

#### KV Cache effect

None; sharing touches no request content.

## Known Limitations and Deferred Work

- **The final step only**: the response is the turn's closing assistant message, the same text the copy action takes; text the model wrote in earlier steps of the turn is not published.
- **A deleted link may stay in caches**: chat apps and social sites keep the preview card they fetched, and the API serves images with an hour of caching.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
