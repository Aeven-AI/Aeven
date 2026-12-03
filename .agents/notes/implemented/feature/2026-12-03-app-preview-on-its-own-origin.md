# Agent Note: The Page Preview Runs on Its Own Origin

Status: implemented

English | [中文](2026-12-03-app-preview-on-its-own-origin.zh.md)

## Problem

The Files pane renders a workspace HTML file by inlining every stylesheet, script, image, and module into one document and showing it from a `blob:` address in a frame sandboxed with `allow-scripts` alone. That frame has an opaque origin: the page has no `localStorage`, cookies, service workers, or history routing, its `fetch`, `XMLHttpRequest`, and `src` assignments are patched and relayed over `postMessage`, and a page is capped at 8 MB per file and 32 MB in all. Apps Aeven builds break there in ways they do not break in a browser tab. The owner asked for the preview to load from a real address on `aeven.app`, private to the creator while they work, as the first step toward publishing that address.

## Decision

A new Host plugin, `@aeven/host-app-preview`, serves each conversation's workspace as a site on its own origin, `https://<name>.aeven.app`, through a new host-name route seat in `@aeven/host-webserver` (`registerHost`). The site's root is the workspace root, so relative and rooted references mean what the inlined preview gave them. Only the hosted bundle mounts it, behind `AVN_HOSTED_PREVIEW_ORIGIN`.

Access uses no cookie, because a frame of another site may be refused one. The signed-in app obtains a single-use grant from `POST /api/app-preview`, which checks the conversation belongs to the caller. The site's entry document exchanges the grant for a credential and gives it to a service worker of the site's origin, which states it in a request header on every request. A request without a valid credential gets the same `404` for every name. The address is therefore not a secret, stays the same for a conversation, and keeps the page's browser storage.

The pane asks the Host for the site first and frames it with `allow-same-origin`, which is safe because the site is a different site from the chat. Where the Host serves none, the file is outside the workspace or not on the Host, or the browser refuses the service worker, the pane keeps the inlined preview.

## Alternatives considered

- **A secret, per-open host name with no credential.** Rejected by the owner: a copied address would open for anyone while it lived. It also reset page storage on every open.
- **A partitioned cookie as the credential.** Not chosen as the only carrier, because Safari and Brave handling of cookies in a frame of another site was unverified. The service worker carrier was verified in Brave.
- **A host name per app folder.** Deferred to publishing. A page that references files above its folder would break under a folder root, and the inlined preview resolves rooted references from the workspace root.
- **A two-label name such as `app.<id>.aeven.app`.** Cloudflare's free certificate covers one label under `aeven.app`.
- **A registry in the Aeven API's database.** Deferred to publishing, where names must be unique across deployments and Unpublish must work without the Host. One hosted Host needs only a file.

## Consequences

`aeven.app` now carries user content beside `chat.aeven.app`, which serves the chat with session cookies on the same registrable domain. A preview page could set a `Domain=aeven.app` cookie that reaches it. The [sharing plan](../../proposed/feature/2026-11-24-artifacts-sharing-and-apps.md) already decided the fix: `chat.aeven.app` becomes a redirect, the API's session cookies take the `__Host-` prefix, and `aeven.app` is submitted to the Public Suffix List. Those belong to the deployment and the API, not to this change, and should land before `AVN_HOSTED_PREVIEW_ORIGIN` is set in production.

Deployment needs the `*.aeven.app` DNS record pointed at the Host's proxy and a proxy vhost that forwards the pattern with its `Host` header unchanged.

The owner can publish a site from a black Publish button that ends the file bar: the Host copies the folder of the page into a per-site folder and serves that copy to everyone at the same address, while the owner's credentialed requests keep reading the workspace through the site's entry address. The button reads Update once a copy exists, and the options menu copies the public link or unpublishes. The registry file records the copy; no database is involved while one hosted Host serves the sites.

Not built: the scan before serving and the limit on who may publish that the sharing plan requires, static serving by the proxy with edge caching and a purge per host name, and inviting people. Publishing should not be enabled in production before the scan and the cookie changes above.

## Verification

`tsc -b` passes for `@aeven/host-app-preview`, `@aeven/host-webserver`, and `@aeven/client-ui-sidebar-files`. A local harness mounted the real plugin and web server with stub file services at `http://{name}.localhost:3977`. With curl: a navigation without a credential answered `404` HTML and an asset `404` text, the same as an unassigned name; a grant exchanged once and was refused the second time; a credential served the page with the page script added, a `206` byte range, and a redirect for a folder; an encoded `..` path, another conversation, and a path above the workspace were refused. In Brave, through a framing page of another origin: the frame asked for a grant and reported `ready`; the stylesheet, image, module script, and `fetch` loaded; `localStorage` counted a second visit on the same origin; a link press reported `navigate`; and after a Host restart the stale credential led to a new grant and the page loaded again. Publishing in the same harness: a visitor got `404` before publish and the page after it, without the page script; an asset inside the folder answered, the root redirected to the page, and a dot-file and a file outside the folder answered `404`; another conversation's publish was refused; an edit showed to visitors only after the next publish, which left one copy on disk; unpublish returned the address to `404` and removed the copy. In Brave the owner's frame showed an unpublished edit while the same address opened in a tab showed the published copy. The hosted composition, Safari, and the pane inside the chat, including the Publish button itself, were not exercised: the hosted Host does not run on the development Mac.
