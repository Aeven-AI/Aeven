---
description: "SPA dist server for the Web shell: claims the webserver fallback seat and serves the built frontend with traversal rejection and SPA index fallback."
kind: "package-reference"
---

# @aeven/host-frontend-static

English | [中文](README.zh.md)

## Summary

Browsers get the built Web shell from `avn-host-frontend-static`: it claims the [webserver](../webserver/README.md) fallback seat and serves the built frontend directory with locked semantics — the dist root, configured index path, and `/sessions/:id` client routes render `index.html` (HTTP 200), other existing files are served directly, any other absent or non-file target inside the dist root — including a missing configured index — returns an empty 404, traversal outside the dist root is 403, unknown extensions ship as `application/octet-stream`, and non-GET/HEAD without a matching named route is 405. Every successful index response is rendered through the webserver's `renderIndex`, which is how the boot manifest reaches the page. The fallback seat is single-owner: a second claim throws, and unloading the plugin releases the seat.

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

Compose this plugin in a browser-facing host that serves the built Web shell: it claims the webserver's fallback seat and answers every request no named route matches. It needs one config value — where the built frontend's `index.html` lives.

### Minimal configuration

```yaml
- name: '@aeven/host-frontend-static'
  config:
    distIndex: /absolute/path/to/dist/index.html
```

`distIndex` is an assembly fact of the composing application: [`avn-web-app`](../../bundle/web-app/README.md) resolves it through the frontend package's exports and mounts this plugin; a deployment never hardcodes it.

### What the server enforces

Requests are served from the dist root (the directory containing `distIndex`). The dist root, configured index path, and a missing extensionless path under `/sessions/` render `index.html` with HTTP 200; any other existing file is served directly with its MIME type, and unknown extensions ship as `application/octet-stream`. A path that resolves outside the root is rejected with 403, so a crafted path cannot read files above the dist. Any other absent or non-file target inside the dist root — a missing asset, an existing directory, an unknown route, or a missing configured index — returns an empty 404. Non-GET/HEAD requests without a matching named route are answered 405. Files under `assets/` carry Vite content hashes in their names and are sent `public, max-age=31536000, immutable`; index responses are sent `no-cache`, which keeps them out of shared caches while leaving the page eligible for the back/forward cache. The web client's service worker, `/sw.js`, keeps one address across builds and is sent `no-cache` too, so no cache on the way holds an old one. Index responses also carry a `Link` header with one `rel=preload` entry per module script, module preload, stylesheet, and style or font preload under `assets/`, so a CDN such as Cloudflare can send those files as 103 Early Hints while the index is still on its way; plugin batches are left out because their revisions change at every Host start. A single-range `Range` request is answered 206 (or 416 past the end) so media elements can seek. Whole and partial file responses state their `Content-Length`: Cloudflare answers a reader's `Range` from its cache only for a response whose length it knows, and iOS Safari plays a video, or shows its first frame, only from 206 answers. Every successful index response is rendered through the webserver's `renderIndex`, so the boot manifest reaches both entry paths and Session deep links.

Root, configured-index, and Session-route responses call `ctx.connection.authorizeIndex` before reading HTML. A valid process token receives a 303 redirect plus the persistent browser cookie; an existing valid cookie serves the index; every other index request receives the Connection-owned 401 response. Non-index files remain public static assets. Connection owns the token, cookie, expiry, and signing-record semantics.

### Observable failures

Traversal returns 403 rather than an error page. An absent or non-file target outside the explicit Session route prefix returns an empty 404, so a stale asset or unknown pathname is an explicit failure rather than a broad silent fallback. Claiming the seat twice throws, and while the seat is unclaimed the webserver answers 404 — which is what a browser sees if this plugin's fiber is disposed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The package is one function plugin around `serveStatic`: `apply` resolves the dist root from `distIndex`, builds a `renderIndex` closure that runs `ctx.webServer.renderIndex` over the raw `index.html`, and registers the fallback handler under an effect scope. The seat is single-owner by the webserver's contract — a second registration throws — and effect-scoped, so disposing the fiber releases the seat.

### The traversal fence

`serveStatic` normalizes the requested pathname and joins it to the dist root, then requires the target to be the root itself or stay under it. The check uses `sep` rather than `/` because `resolve()` emits backslash paths on Windows, where a `/` suffix would reject every legitimate subpath as traversal.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `serveStatic` and `apply`: fallback claim, traversal rejection, index rendering, MIME table |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the serving contract is not enough: the seat owner's contract, then the composition that resolves the dist and the subsystem reference.

- [Webserver](../webserver/README.md) — the fallback seat this plugin claims and the index taps it runs.
- [avn-web-app bundle](../../bundle/web-app/README.md) — the application that resolves `distIndex` and mounts this plugin.
- [HTTP server subsystem](../../../docs/subsystems/web-server.md) — how the fallback seat fits the route tables.
- [Generated configuration catalog](../../../docs/config-catalog.md#aevenhost-frontend-static) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

None, as the SPA dist server answers browser asset requests and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when a served asset class is not yet covered. They are current package constraints, not a task backlog.

- **The MIME table is a fixed list** — it covers the Vite-emitted asset set, the shipped PWA manifest, and the fonts, icons, still images and clips the web app ships; other extensions fall back to `application/octet-stream` until an asset class ships. Multi-range requests are answered with the whole file.
- **SPA path routing is explicit** — Conversation paths (`/c/:id`), `/inspiration`, `/automations`, invitations (`/invite/:id`), and the authentication paths resolve to the SPA index. Another top-level route requires a matching server rule and real-composition coverage rather than a broad fallback for every miss.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. The only owned relation is the single fallback seat, which cannot be probed from the teardown stream — `internal/plugin` fires before the disposing fiber's effects run, so the legitimate owner still holds the seat at notification time and any claim probe would false-positive on every correct disposal (unlike the webserver companion, whose reserved-path probes never collide with a live registration). The seat's register/release symmetry is covered by the package's real-composition HMR-safety test instead.
