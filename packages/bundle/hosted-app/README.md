---
description: "The avn hosted bundle: the web patch layer narrowed for a Host that Aeven operates for many accounts, which runs no command outside a per-account jail and no file operation on its own machine and keeps no setting one account could change for another."
kind: "package-bundle"
---

# @aeven/hosted-app

English | [中文](README.zh.md)

## Summary

`@aeven/hosted-app` is the bundle layer for Aeven Web served to many people from one Host. It applies after `@aeven/web-app` and states two rules as rows: nothing runs on the Host's machine for a session, and nothing one account changes applies to another. Filesystem, the Host's browser, device, computer-use, code runtime, workflow workers, code subagents, the skill catalog, and workspace folders are off; the `preview_*` browser tools stay and reach the reader's own browser through the Aeven extension, and the shell and the right sidebar's terminal run only with `AVN_HOSTED_SANDBOX=1`, each command and each terminal shell inside its account's [jail](../../sandbox/sandbox-jail/README.md); web search and fetch, imagine, attachments, memory, and in-process subagent delegation stay. Account settings resolve per signed-in account, and the sync provider keeps an encrypted connection for every account signed in here. Each served page also states the reader's country from the edge's `countryHeader` (Cloudflare's `cf-ipcountry`) as `__AVN_READER_COUNTRY__`, which starts the WhatsApp country-code box. With `googleAnalyticsId` set, each served page also loads that Google Analytics 4 property's gtag; the bundle sets the aeven.io property, and no other composition loads one. Its events carry the fixed page title `Æven`, because the page title names the open conversation. The bundle mounts the console logger at info level, so Host plugin warnings and errors reach the service log. With `AVN_SYNCTHING` naming a Syncthing executable, the Host is a file sync device of every account whose key it holds, because the relay holds it or the user unlocked a passkey-protected account here: it keeps each account's [Aeven folder](../../sync/aeven-folder-sync/README.md), so `/api/workspace-file` serves the files Aeven made on the account's desktops while they are offline. With `AVN_HOSTED_SANDBOX=1` that folder is the account's managed folder, `sandbox/accounts/<account>` in the Host home, where the account's chats here work in `chats/`, so the files they make reach every desktop of the account; a session filed in a folder workspace works in `.aeven-projects/<workspace id>/`, which file sync leaves out of the account folder; there the Host is a device of the workspace itself through [workspace file sync](../../workspace/workspace-file-sync/README.md) and [workspace Git sync](../../workspace/workspace-git-sync/README.md), which fetch every workspace of the account unasked and run every Git command and every copy into or out of it in the account's jail; otherwise it is `aeven-folders/<account>`; `AVN_SYNCTHING_LISTEN` sets its listen addresses.

Boot it with `avn hosted`, which composes base, web, and this bundle on port 3085 unless `AVN_HOSTED_PORT` names another. `AVN_HOME` decides where the deployment keeps its state, `AVN_HOSTED_HOST` the address the server binds, and `AVN_HOSTED_TRUSTED_HOSTS` the public names a browser may reach it by; TLS, the public name, and request limits belong to the proxy in front.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

`avn hosted` is the only supported launch. A deployment sets `AVN_API_URL` and `AEVEN_SYNC_URL` to the API and relay it serves, and `AEVEN_SOCKET_URL` to the API's account socket (default `wss://aeven.io/socket`); image and video generation reach the gateway at `http://localhost:9000` unless `AEVEN_GATEWAY_URL` names another address, since a picture sent back through the public name stalled in Cloudflare. It names its public hosts in `AVN_HOSTED_TRUSTED_HOSTS`, and points its proxy at the bound address with WebSocket upgrade for `/sync` and the client socket. Sessions, workspaces, memory, personalization, automations, connectors, mail, and sync key by the signed-in account; settings written through the browser are refused, because the settings document belongs to the Host. `AVN_HOSTED_PREVIEW_BROWSER` names the Chromium executable that draws the Created page's card pictures of web pages, Markdown, and text files; unset, those cards have no picture. Where AppArmor restricts unprivileged user namespaces, as on Ubuntu 23.10 and later, that executable needs an AppArmor profile granting `userns`, or Chromium exits with `No usable sandbox`.

## Understand the implementation

The bundle is one `cordis.patch.yml` applied over the web layer. A patch replaces the targeted row's whole `config`, so every row here restates every key it owns, and the preset tool rows are disabled in the same file so no preset re-enables them. `src/limits.ts` admits model streams per account and in total, queueing a request behind that account's own queue and refusing one that would exceed either bound.

## Further Exploration

- [Agent Note: Hosted Aeven Web for many accounts](../../../.agents/notes/implemented/feature/2026-11-05-hosted-web-host.md)
- [Web app bundle](../web-app/README.md)

## Model Experience

None, as the bundle adds no prompt section and no tool of its own: it removes the tools that would reach the Host's machine, so a hosted session's model sees the conversation, web, memory, and attachment tools only.

#### KV Cache effect

None of its own; requests keep whatever caching the remaining tools and the system prompt already produce.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No quotas or rate limits for public sign-up** — request admission bounds concurrent streams per account and in total; it does not gate account creation, spend, or request frequency.
- **Account data is not encrypted at rest** — each account's sessions, memory, and sync database live in its own directory under the deployment's home, readable by whoever operates the Host.
- **Code runs only in the account's jail** — without `AVN_HOSTED_SANDBOX=1` a hosted session cannot run a command; with it, commands run in a disk-limited account folder and reach public HTTPS sites, and GitHub through its credential routes, through the jail's egress proxy, which bounds each account's connections and bytes, the files they list as outputs are shown at the call, uploads are mounted read-only, the model can read files and images in that folder, and the Files sidebar shows it read-only, while file writes, file search, and the Host's browser stay off.
- **Card pictures run account pages on the Host** — with `AVN_HOSTED_PREVIEW_BROWSER` set, the [preview plugin](../../host/artifact-previews/README.md) opens each account's web pages in one headless Chromium outside the jail, so a page's scripts can send requests from this machine's network, including to its loopback services. Only that plugin starts the browser; drawing in the account's jail is deferred.
- **Images are served per session** — the deployment refuses fingerprint-only reads, so hosted images carry no cache-forever URL.
- **Memory sync and session work share the Host's event loop** — memory cores run on eight worker threads and embeddings on one, but memory sync, session persistence, and every agent loop run on the Host's single thread, so heavy work for one account there still costs the others latency. The runtime plugin logs a warning when that thread was held for `eventLoopLagWarnMs` (250 ms by default) within an `eventLoopLagIntervalMs` window (10 s).


### Dev Note

No invariant companion is published: the bundle owns no independent runtime relationship, only row configuration that its own composition and tests observe.
