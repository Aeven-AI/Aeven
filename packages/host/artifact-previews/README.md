---
description: "Card pictures for the Artifacts page: one WebP per file version, drawn by a browser, pdf.js, sharp, or an embedded thumbnail, and served from a disk cache."
kind: "package-reference"
---

# @aeven/host-artifact-previews

English | [中文](README.zh.md)

## Summary

The Artifacts page shows each file Aeven made as a card, and `avn-host-artifact-previews` draws the card's picture. It registers `GET`/`HEAD` `/api/artifact-preview?sessionId=…&path=…` on the Connection fetch table, resolves the file through the [workspace file service](../../api/workspace-files/README.md) under the same ownership and read rules as `/api/workspace-file`, and answers a WebP: a web page, Markdown file, or text file is screenshotted in a shared headless browser, a PDF's first page is drawn by pdf.js in a worker thread, a picture is scaled down, and an Office or iWork file shows the thumbnail it carries or else the PDF of the same name beside it. Each file version is drawn once and kept in `cacheDir`; a file with no picture answers an empty 204, never an error status.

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
| `quality` | `80` | WebP quality, 1 to 100. |
| `concurrency` | `2` | Drawings that run at once; the rest wait in arrival order. |
| `timeoutMs` | `15000` | Budget for one screenshot or PDF drawing; a whole drawing is cancelled after twice this. |
| `browserIdleMs` | `60000` | How long the headless browser stays open with no preview to draw. |
| `networkIdleMs` | `3000` | Longest wait for a loaded page's network to go quiet before its screenshot. |
| `settleMs` | `800` | Time a loaded page gets to finish drawing before its screenshot. |
| `maxSourceBytes` | `64 MiB` | Largest file read for a picture; a page on this disk is exempt and only this many characters of its opening are read. |
| `builtPages` | `['dist/index.html', 'build/index.html']` | Built pages tried, relative to an app source page's folder. |
| `documentChars` | `12000` | Characters of a Markdown or text file set on its document page. |
| `maxWorkerHeapMb` | `512` | Heap ceiling of the PDF worker, minimum 64. |
| `openingChars` | `4000` | Accepted and validated; no current code path reads it. |
| `blankStdev` | `3` | A screenshot whose colour channels all have a standard deviation below this is blank and gets no picture. |

### Which files get a picture

The extension picks the renderer: `html` and `htm` are pages; `pdf` is a PDF; `png`, `jpg`, `jpeg`, `gif`, `webp`, and `avif` are pictures; `md`, `markdown`, and `txt` are text; `docx`, `pptx`, `xlsx`, `key`, `pages`, and `numbers` are Office or iWork files. Every other extension answers 204 without reading the file. A picture is rotated by its EXIF orientation and cut to the card from its top. A Markdown file is rendered with GitHub-flavoured Markdown on a white document page; raw HTML in it is shown as text and images are hidden, so the page loads nothing. A `.txt` file keeps its lines. An Office or iWork file shows the first of `preview.jpg`, `QuickLook/Thumbnail.jpg`, `preview-web.jpg`, `preview-micro.jpg`, or `docProps/thumbnail.{jpeg,jpg,png}` in its zip container; without one it shows the first page of the sibling PDF, which the slides and CV skills export.

### The route

`?revision=1` answers a 16-character revision derived from the renderer versions and the picture size and quality. A request carrying that revision as `r` and the file's current `<version>:<size>` token as `ver` is answered `Cache-Control: private, max-age=31536000, immutable`; every other picture answer is `private, no-cache` with the cache key as `ETag`, and a matching `If-None-Match` answers 304. A missing `sessionId` or `path`, or a path containing NUL, answers 400. An absent or foreign Session, a refused path, a directory, a file not on this device, a file larger than `maxSourceBytes`, and a version drawn as no picture all answer 204. The route never waits for a sync to bring the file.

With `copy=<attachmentId>`, a file not on this device is drawn from that stored copy, when the Session belongs to the caller and a `tool/result` event in its log lists the id in `meta.producedFiles`. A copy never changes, so its key omits a file version and `r` alone makes it immutable. A page's copy gets no picture, and an Office copy without an embedded thumbnail gets none, because neither the page's folder nor the sibling PDF travels with it.

### Observable failures

A drawing that throws is logged at debug level and cached as no picture, so that version is not drawn again. A missing browser is the exception: `BrowserUnavailableError` is not cached, the request answers 204, and the next request tries to start the browser again. A page whose own address answers HTTP 400 or above, a page that drew one flat colour, and an app source page with no build beside it all get no picture. A reader who leaves does not cancel a drawing, because later views of the same version read its result.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### The cache

`previewKey` hashes the renderer version, the kind, the file's display path, its filesystem version token and size, and the picture size and quality with SHA-256. `PreviewCache` stores `<cacheDir>/<first two key characters>/<key>.webp`, or an empty `<key>.none` marker for a version without a picture, written through a temporary name and renamed so a reader never sees half a file. Concurrent requests for one key share a single drawing. `RENDER_VERSION` is bumped per kind when a renderer changes what it draws, which changes every key and the route revision for that kind.

### The browser

`PreviewBrowser` launches one `puppeteer-core` browser on the first screenshot, reuses it while previews keep coming, closes it `browserIdleMs` after the last one, and closes it when the plugin is disposed. Without `browserPath` it asks `@aeven/motion-hyperframes/browser` for an installed browser, or for a downloaded headless shell when `browserCacheDir` is set. A tab lays out at twice the card size with a device scale factor of 0.5, waits for `load`, for the network to go quiet, for fonts, two animation frames, and `settleMs`, then screenshots. Every main-frame navigation other than the one that opens the page is aborted, so a redirect stub is shot as itself.

### Pages

A page on this machine's disk opens through `serveFolder`, a loopback server on a free port bound for one screenshot that serves only regular files inside the page's folder, after resolving symbolic links, with `GET` and `HEAD`, so the page's JavaScript modules and relative assets load. A page not on this disk is set as content. `needsAppServer` marks a page that loads TypeScript, JSX, Vue, or Svelte sources, imports a bare package name without an import map, or carries `%PUBLIC_URL%` or `%BASE_URL%`; such a page is replaced by the first existing `builtPages` entry, or gets no picture.

### PDFs

`drawPdf` starts a worker thread per PDF with `resourceLimits.maxOldGenerationSizeMb` set to `maxWorkerHeapMb`. The worker loads `pdfjs-dist` and draws page 1 scaled to the card width on a white `@napi-rs/canvas` canvas, cut from the top. The worker is terminated after `timeoutMs`, on abort, or after it replies. From built `lib/` the entry is `lib/pdf-worker.cjs`; from source it boots `pdf-worker.ts` through tsx.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config, route, revision and cache headers, stored-copy access, per-kind drawing |
| [`src/kinds.ts`](src/kinds.ts) | Extension table, sibling PDF path, app-source-page detection |
| [`src/cache.ts`](src/cache.ts) | `previewKey`, disk cache, `DrawingQueue` |
| [`src/browser.ts`](src/browser.ts) | Shared headless browser and screenshots |
| [`src/folder-server.ts`](src/folder-server.ts) | Loopback read-only folder server |
| [`src/pdf.ts`](src/pdf.ts), [`src/worker.ts`](src/worker.ts), [`src/pdf-protocol.ts`](src/pdf-protocol.ts) | PDF worker launch, drawing, and messages |
| [`src/office.ts`](src/office.ts) | Embedded Office and iWork thumbnails |
| [`src/text.ts`](src/text.ts) | Markdown and text document page |

</details>

-----

<a id="further-exploration"></a>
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

- **The cache is never pruned** — every drawn version and every no-picture marker stays under `cacheDir`; an edited file leaves its earlier pictures behind until the directory is removed.
- **Page and text pictures need a browser** — without an installed Chromium-family browser, `browserPath`, or `browserCacheDir`, pages, Markdown, and text files answer 204 on every request.
- **App source pages are not served** — a page that needs a development server draws only through a build listed in `builtPages`; this package never starts a development server.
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
