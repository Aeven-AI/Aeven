---
description: "Card pictures for the Artifacts page: one WebP per file version, drawn by a browser, pdf.js, sharp, or an embedded thumbnail, kept under an id every device of the account computes alike, and shared between them."
kind: "package-reference"
---

# @aeven/host-artifact-previews

English | [中文](README.zh.md)

## Summary

The Artifacts page shows each file Aeven made as a card, and `avn-host-artifact-previews` draws the card's picture. It registers `GET`/`HEAD` `/api/artifact-preview?sessionId=…&path=…` on the Connection fetch table, resolves the file through the [workspace file service](../../api/workspace-files/README.md) under the same ownership and read rules as `/api/workspace-file`, and answers a WebP: a web page, Markdown file, or text file is screenshotted in a shared headless browser, a PDF's first page is drawn by pdf.js in a worker thread, a picture is scaled down, and an Office or iWork file shows the PDF of the same name beside it or else the thumbnail it carries. Each file version is drawn once and kept in `cacheDir` under an id every device of the account computes alike, and file sync, where it runs, shares the account's pictures with its other devices, so a picture one device drew is not drawn again on another. A file with no picture answers an empty 204, never an error status. The plugin provides `artifactThumbs`, which gives the [Artifacts list](../artifacts/README.md) each file's picture id, and gives the [message share plugin](../message-share/README.md) a file's picture for its link's card, the last stored one for a file not on this device.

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

Compose this plugin in a Host that serves the Artifacts page. It injects `connection`, `workspaceFiles`, and `fs`; it reads `sessionPersistence`, `attachments`, and `identityUsers` only for stored copies, and `@aeven/motion-hyperframes` is an optional peer used to find or download a browser.

### Minimal configuration

```yaml
- id: artifact-previews
  name: '@aeven/host-artifact-previews'
  config:
    cacheDir: !!js avnHomePath('artifact-previews')
```

[`avn-web-app`](../../bundle/web-app/README.md) mounts this row and uses an installed Chrome without downloading one; the desktop Host patch adds `browserCacheDir: avnHomePath('motion', 'browser')`, so page previews share Motion's downloaded headless shell. [`avn-hosted-app`](../../bundle/hosted-app/README.md) sets `browserPath` from `AVN_HOSTED_PREVIEW_BROWSER`.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `cacheDir` | required | Directory the pictures are cached in. |
| `browserPath` | unset | Chromium executable for page and text previews; unset, an installed Chrome, Chromium, Edge, or Brave. |
| `browserCacheDir` | unset | Directory a headless shell is downloaded into when no browser is installed; unset, nothing is downloaded. |
| `width` / `height` | `480` / `600` | Picture size in pixels, minimum 64; the cards are 4:5. |
| `posterWidth` | `1280` | Width in pixels of a video's poster. |
| `quality` | `80` | WebP quality, 1 to 100. |
| `concurrency` | `2` | Drawings that run at once; the rest wait in arrival order. |
| `timeoutMs` | `15000` | Budget for one screenshot or PDF drawing; a whole drawing is cancelled after twice this. |
| `browserIdleMs` | `60000` | How long the headless browser stays open with no preview to draw. |
| `networkIdleMs` | `3000` | Longest wait for a loaded page's network to go quiet before its screenshot. |
| `settleMs` | `800` | Time a loaded page gets to finish drawing before its screenshot. |
| `maxSourceBytes` | `64 MiB` | Largest file read for a picture; a page on this disk is exempt and only this many characters of its opening are read. |
| `builtPages` | `['dist/index.html', 'build/index.html']` | Built pages tried, relative to an app source page's folder. |
| `projectQuietMs` | `5000` | How long an app project goes without a change before its new picture is drawn in the background; a card that asks sooner has it drawn at once. |
| `documentChars` | `12000` | Characters of a Markdown or text file set on its document page. |
| `maxWorkerHeapMb` | `512` | Heap ceiling of the PDF worker, minimum 64. |
| `openingChars` | `4000` | Accepted and validated; no current code path reads it. |
| `blankStdev` | `3` | A screenshot whose colour channels all have a standard deviation below this, of a page that shows no text, control or media inside it, is blank and gets no picture. |
| `pdfToolPath` | none | poppler's `pdftocairo` executable, which draws a PDF's first page in place of pdf.js; a drawing it fails falls back to pdf.js, and a machine without the program is not asked again until the Host restarts. |
| `officePath` | none | LibreOffice's `soffice` executable, which turns an Office or iWork file with neither a sibling PDF nor an embedded thumbnail into a PDF to draw. |
| `ffmpegPath` | none | `ffmpeg` executable that takes a video's card picture: one representative frame from its first 60, chosen by ffmpeg's `thumbnail` filter. Without it a video has no picture and its card plays the clip. |
| `toolDirectory` | OS temp directory | Directory `pdftocairo` and `soffice` work in, one private directory per run, removed afterwards. |
| `toolRunner` | none | Argv `pdftocairo` and `soffice` run under, such as a bubblewrap jail that sees only `/usr` and `toolDirectory`; omitted, they run directly. |

### Which files get a picture

The extension picks the renderer: `html` and `htm` are pages; `pdf` is a PDF; `png`, `jpg`, `jpeg`, `gif`, `webp`, `avif`, and `svg` are pictures; `md`, `markdown`, and `txt` are text; `docx`, `pptx`, `xlsx`, `key`, `pages`, and `numbers` are Office or iWork files; `mp4`, `mov`, `webm`, and `m4v` are videos. Every other extension answers 204 without reading the file. A picture is rotated by its EXIF orientation and cut to the card from its top. An SVG that paints its whole area fills the card the same way; any other, such as a logo, is shown whole on white, or on near-black when it is itself light (`src/drawing.ts`). A Markdown file is rendered with GitHub-flavoured Markdown on a white document page, without its YAML front matter; raw HTML in it is shown as text and images are hidden, so the page loads nothing and is shot as soon as it is laid out, without the waits a web page gets. A `.txt` file keeps its lines. An Office or iWork file shows the first page of the sibling PDF, which the slides and CV skills export, under that PDF's own picture id, so the two cards share one drawing; without a sibling PDF it shows the first of `preview.jpg`, `QuickLook/Thumbnail.jpg`, `preview-web.jpg`, `preview-micro.jpg`, or `docProps/thumbnail.{jpeg,jpg,png}` in its zip container.

### The route

`?revision=1` answers a 16-character revision derived from the renderer versions and the picture size and quality. `?account=1` answers 204 with the caller's account id in `X-Aeven-Account`, or 401 for a caller with none; a proxy in front of the Host uses it to keep one copy of each immutable picture per account and answer every device of that account from it. A request naming a picture id as `id` is answered from the account's stored pictures before the Session or the file is looked at, when a picture is stored under that id. A picture answered under the id the request named carries `Cache-Control: private, max-age=31536000, immutable`; every other picture answer is `private, no-cache` with the picture id as `ETag`, and a matching `If-None-Match` answers 304. A missing `sessionId` or `path`, or a path containing NUL, answers 400. An absent or foreign Session, a refused path, a directory, a file not on this device, a file larger than `maxSourceBytes`, and a version drawn as no picture are answered with the picture a device of the account last stored for that file, when one has arrived here, and otherwise 204. A Markdown or text file not on this device is drawn from the text its Session's log records: the content of its last `write` or `str_replace_editor` create, with each later successful `edit` or `str_replace` applied in order. The route never waits for a sync to bring the file.

With `copy=<attachmentId>&whole=1` and a video path, the route answers the stored video's poster instead of its card picture: the same representative frame, uncropped, in the video's own shape and `posterWidth` wide. A video player shows it before the clip loads. The poster's id is derived from the copy's content address, it is answered with the cache policy of a picture that never changes, it records no pointer, and a `tool/result-file` event naming the copy also counts as the log citing it. An erased Session's posters are removed by the attachment ids its log names.

With `copy=<attachmentId>`, a file not on this device is drawn from that stored copy, when the Session belongs to the caller and a `tool/result` event in its log names the id in its metadata, as `meta.producedFiles` and a Motion film's `meta.film` do, or in its content, as a generated picture or clip does. A copy never changes, so its picture id is the copy's content address. A page's copy gets no picture, because the page's folder does not travel with it. An Office copy without an embedded thumbnail gets one only through LibreOffice.

### Observable failures

A drawing that throws is logged as a warning with the picture id and is not recorded: that picture is not tried again until the Host restarts, because the cause, such as a timeout, may pass. A missing browser is not remembered at all: `BrowserUnavailableError` answers 204, and the next request tries to start the browser again. A video on a Host that names no `ffmpegPath`, and an Office or iWork file without a thumbnail on a Host that names no `officePath`, answer 204 and leave no marker, so a Host that names the program draws the same version. A version that drew as no picture is recorded in a marker outside the shared folder, so one device's blank drawing never stops another device from drawing the file. A page whose own address answers HTTP 400 or above, a page that drew one flat colour and shows no text, control or media, and an app source page with no build beside it all get no picture. A reader who leaves does not cancel a drawing, because later views of the same version read its result.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### The cache

A picture id is the leading 40 hex characters of a SHA-256 over the renderer version, the kind, the picture size and quality, and what names the version: for a file, its Session id, its logged path, its modification time in whole seconds and its size, which file sync carries to every device unchanged; for a stored copy, the copy's content address. `PreviewCache` stores `<cacheDir>/shared/<account>/<first two id characters>/<id>.webp`, written through a temporary name and renamed so a reader never sees half a file, and an empty `<cacheDir>/none/<first two id characters>/<id>.none` marker for a version this device drew as no picture. `<cacheDir>/shared/<account>/present/<device>.json` records the files each device holds, written by `publishPresent` in one order whatever order a scan listed them in, and only when the list changed and read by `presentElsewhere`, which skips this device's own record, a record it cannot parse, and a record of a device that holds none of the account's files, since another device that has not recorded its files yet may hold them. `<cacheDir>/shared/<account>/by-file/<xx>/<key>.<device>.txt` holds, per Session and path, the id of the picture each device last stored for that file; the newest one whose picture is here answers for a file that is not on this device. Each device writes only its own, so file sync never finds two versions of one, and a device replacing a picture keeps one another device still names. When `session-persistence/erased` reports a Session erased, the plugin removes, for every path with a picture kind that the Session's log names (and the PDF beside each Office or iWork file), the pictures its pointers name, those pictures' markers, and the pointers, drops the Session's files from this device's `present` record, and forgets the Session's rebuilt file texts; file sync then removes the shared files from the account's other devices. Where `fileSync` is mounted, each account's `shared` folder is shared, as a `derived` folder that keeps no conflict copies, under a folder id derived from the account as soon as account sync serves it, and `artifact-previews/present` is emitted when another device's record changed. Concurrent requests for one id share a single drawing. `artifactThumbs.idOf` also queues the drawing of a file whose picture is not stored yet, one at a time behind the readers' own requests, so the account's other devices receive it without anyone opening the card. `RENDER_VERSION` is bumped per kind when a renderer changes what it draws, which changes every id and the route revision for that kind.

### The browser

`PreviewBrowser` launches one `puppeteer-core` browser on the first screenshot, reuses it while previews keep coming, closes it `browserIdleMs` after the last one, and ends it when the plugin is disposed, also while it is still starting or opening a tab: every screenshot then fails, and none waits for an answer Puppeteer no longer gives. Puppeteer's own signal handlers are off, so a stop signal leaves closing to disposal, and once the browser has ended its output pipes are released, because Google's updater, which Chrome starts, can outlive it and hold them. Without `browserPath` it asks `@aeven/motion-hyperframes/browser` for an installed browser, or for a downloaded headless shell when `browserCacheDir` is set. A tab lays out at twice the card size with a device scale factor of 0.5, waits for `load`, for the network to go quiet, for fonts, two animation frames, and `settleMs`, then screenshots. Every main-frame navigation other than the one that opens the page is aborted, so a redirect stub is shot as itself.

### Pages

A page on this machine's disk opens through `serveFolder`, a loopback server on a free port, one per page folder, kept running while the browser is and closed with it, that serves only regular files inside the page's folder, after resolving symbolic links, with `GET` and `HEAD`, so the page's JavaScript modules and relative assets load. An `index.html` is opened at `/`, the address an app's own router knows as its home page. A page not on this disk is set as content. `needsAppServer` marks a page that loads TypeScript, JSX, Vue, or Svelte sources, imports a bare package name without an import map, or carries `%PUBLIC_URL%` or `%BASE_URL%`; such a page is replaced by the first existing `builtPages` entry, or gets no picture.

Where [`@aeven/host-app-preview`](../app-preview/README.md) provides `appProjects`, a page that is the `index.html` of a Vite project on this disk is drawn as the app, whatever its markup says. Its picture id also covers its Session's latest edit in its folder, which the list passes as `edited`, and its build output's `index.html` modification time and size, so an edit or a build gives it a new id. The picture is drawn from the build when the build is newer than the page and those edits, else from the page as the project's dev server answers it, borrowed through `appProjects.lend` and released after the screenshot, else from the older build; a project with neither gets no picture. A card that asks for the new id has it drawn then; otherwise it is drawn in the background once the project has gone `projectQuietMs` without a change, only for the newest version of each file. Storing it removes the picture it replaces. A project with no `index.html`, such as a TanStack Start app, is drawn the same way from the page path its folder's address stands for; its `package.json` takes the page's place in the picture id and in the comparison with the build. A phone app, whose project says how its picture is taken, is drawn at its phone's screen size, and that picture is drawn again inside the phone its shared page shows, at twice `width` and `height`, because the install modal shows it larger.

### PDFs

With `pdfToolPath`, `pdftocairo` draws page 1 as a PNG twice the card's width, which sharp cuts to the card; measured on one 930 kB deck it took 0.5 s where pdf.js took 1.4 s. Each run gets a minimal environment, its own directory, and `timeoutMs`. Without the program, `drawPdf` starts a worker thread per PDF with `resourceLimits.maxOldGenerationSizeMb` set to `maxWorkerHeapMb`. The worker loads `pdfjs-dist` and draws page 1 scaled to the card width on a white `@napi-rs/canvas` canvas, cut from the top. The worker is terminated after `timeoutMs`, on abort, or after it replies. From built `lib/` the entry is `lib/pdf-worker.cjs`; from source it boots `pdf-worker.ts` through tsx.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config, route, revision and cache headers, stored-copy access, per-kind drawing |
| [`src/drawing.ts`](src/drawing.ts) | An SVG's card picture |
| [`src/kinds.ts`](src/kinds.ts) | Extension table, sibling PDF path, app-source-page detection |
| [`src/cache.ts`](src/cache.ts) | `previewKey`, disk cache, `DrawingQueue` |
| [`src/browser.ts`](src/browser.ts) | Shared headless browser and screenshots |
| [`src/folder-server.ts`](src/folder-server.ts) | Loopback read-only folder server |
| [`src/pdf.ts`](src/pdf.ts), [`src/worker.ts`](src/worker.ts), [`src/pdf-protocol.ts`](src/pdf-protocol.ts) | PDF worker launch, drawing, and messages |
| [`src/office.ts`](src/office.ts) | Embedded Office and iWork thumbnails |
| [`src/text.ts`](src/text.ts) | Markdown and text document page |
| [`src/tools.ts`](src/tools.ts) | `pdftocairo` and LibreOffice runs in a private scratch directory |

</details>

-----

<a id="further-exploration"></a>

The build drawn for an app's source page is the first `builtPages` candidate that resolves inside that page's folder; one reached through a link that leaves the folder is skipped ([decision](../../../.agents/notes/implemented/bug-fix/2026-12-25-shared-pictures-and-card-builds-stay-with-their-owner.md)).

## Further Exploration

Read these for the file resolution this route shares, the stored copies it draws from, and the composition that mounts it.

- [Workspace files service](../../api/workspace-files/README.md) — `locateFile` and the ownership rules of `/api/workspace-file`.
- [Attachment](../../attachment/attachment/README.md) — the stored copies `copy=<attachmentId>` reads.
- [Motion HyperFrames](../../motion/motion-hyperframes/README.md) — the browser resolution and headless-shell download this package reuses.
- [avn-web-app bundle](../../bundle/web-app/README.md) — the composition that mounts this row.
- [HTTP server subsystem](../../../docs/subsystems/web-server.md) — how Host routes are served.

-----

<a id="model-experience"></a>
## Model Experience

None, as the route draws card pictures for the Artifacts page and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define which files get no picture or which costs stay unbounded. They are current package constraints, not a task backlog.

- **The cache is never pruned** — every drawn version and every no-picture marker stays under `cacheDir`, on every device the account's pictures are shared with; an edited file leaves its earlier pictures behind until the directory is removed. Erasing a Session removes only the pictures its files' pointers name; its files' earlier versions and the pictures of stored copies, which are keyed by content address and shared with other Sessions, stay.
- **Office and iWork files are rendered only where `officePath` names LibreOffice** — elsewhere a file with neither a sibling PDF nor an embedded thumbnail gets no picture.
- **The programs are jailed only where `toolRunner` says so** — without it `pdftocairo` and `soffice` read the account's files as the Host's own user.
- **A page's npm packages come from the npm CDN when they are not on this device** — file sync does not carry `node_modules`, so the folder server redirects a missing package file to jsDelivr at the version `package-lock.json` names, and the preview browser needs network access for it; a folder without a lockfile entry for the package draws without it.
- **WebGL uses the GPU where there is one** — a 3D page drew in 1.4 s on an Apple M2 Max against 6.5 s in software; a machine without a GPU, such as a server, draws in software.
- **Page and text pictures need a browser** — without an installed Chromium-family browser, `browserPath`, or `browserCacheDir`, pages, Markdown, and text files answer 204 on every request.
- **App source pages draw through a build unless `appProjects` lends a dev server** — without `@aeven/host-app-preview`, or with its `devServers` off, an app is drawn from its last build, so edits made after that build show only once it is built again.
- **An app's picture follows only the edits its own Session logged** — an edit made outside that Session, such as in the reader's editor or by a command, changes the picture only once the page or the build output changes.
- **A page not on this disk loads no relative parts** — it is set as content without its folder, so its stylesheets, scripts, and images that use relative addresses are missing from the picture.
- **Office files are not rendered** — a file without an embedded thumbnail and without a sibling PDF gets no picture, and a PDF shows only its first page.
- **Other formats get no picture** — SVG, video, audio, and every extension outside the table answer 204.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because the package owns one route registration and a cache whose only record of a version is its own key file; no second observation of an owned relation exists that could diverge from it.
