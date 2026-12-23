---
description: "A conversation's workspace served as a private site on its own web origin for the Files pane's page preview: one site name per conversation, opened by a grant from the signed-in app and read through a service worker that states a credential, or a cookie where there are no service workers."
kind: "package-reference"
---

# @aeven/host-app-preview

English | [中文](README.zh.md)

## Summary

The Files pane shows an HTML file as a rendered page. `avn-host-app-preview` serves that page from a web origin of its own, such as `https://olivier-white-3f9a1c2e.aeven.app/cv/cv.html`, so it runs as an ordinary web page with storage, history, and same-origin requests. Each conversation gets one site whose root is the conversation's workspace root. Only the conversation's owner reads it, and only through the signed-in app: the address alone opens nothing, until the owner publishes the site. Everyone then reads a copy of the published page's folder at the same address, and the owner keeps reading the workspace. With an Aeven API it also gives each app site its own cloud database, which the model manages through the `app_database` tool.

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

Compose this plugin in a Host that many accounts reach over HTTP and that has a wildcard host name pointing at it. It injects `webServer`, `connection`, `workspaceFiles`, and `fs`, and reads `identityUsers` when the Host authenticates.

### Minimal configuration

```yaml
- id: app-preview
  name: '@aeven/host-app-preview'
  config:
    origin: https://{name}.aeven.app
    frameAncestors: [https://chat.aeven.io]
    registryFile: !!js avnHomePath('app-preview', 'sites.json')
    publishDir: !!js avnHomePath('app-preview', 'published')
```

Only [`avn-hosted-app`](../../bundle/hosted-app/README.md) mounts this row. It takes `origin` from `AVN_HOSTED_PREVIEW_ORIGIN` and leaves the row disabled while that variable is unset. The proxy in front of the Host must send every host of the pattern to the Host with the `Host` header unchanged.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `origin` | required | Address of a site with `{name}` where the site's name goes. The name must be the first label of the host, or end it after a prefix that ends in `--`, such as `https://p--{name}.aeven.app`. No site name holds `--`, so a prefixed host never reads as another site's public host on the same domain. |
| `frameAncestors` | `[]` | Origins that may frame a site, besides the site itself; empty lets any page frame it. |
| `registryFile` | required | File that keeps each conversation's site name. |
| `grantTtlMs` | `60000` | How long a grant can be exchanged for a credential. |
| `credentialTtlMs` | `43200000` | How long a credential opens its site. |
| `maxFileBytes` | `64 MiB` | Largest file a site serves; a larger one is refused with `413`. |
| `publishDir` | required | Directory of the published copies, one folder per site; `<name>/current` links to the copy being served. |
| `maxPublishBytes` | `256 MiB` | Largest folder that can be published. |
| `maxPublishFiles` | `5000` | Most files a published copy holds. |
| `leftOutFolders` | `['node_modules']` | Folders a publish leaves out, apart from the files the site's pages, scripts and stylesheets reference. |
| `copiesDir` | absent | Directory of each account's kept copies of page folders and of its sites' records, one folder per account, shared through `fileSync` with the account's other devices. Absent, no copy is kept or read and each Host keeps its own sites. |
| `keepCopies` | `false` | Whether this Host keeps a copy of a page's folder when the page is opened or listed here, and publishes the folders it holds for the account's other devices; needs `copiesDir`. The desktop bundle sets it; a hosted Host only reads copies. |
| `forwardAckMs` | `15000` | How long a Host that does not hold a page's folder waits for the device that holds it to start a publish it asked for. A page published as files is then published from its copy; a project's publish fails. |
| `receiveMs` | `5000` | Longest a publish waits for what the account's other devices have already sent, such as that one of them just changed the page, before it goes on with what is here. |
| `forwardTimeoutMs` | `600000` | How long a Host waits for a publish another device started for it to end. |
| `forwardPollMs` | `500` | How often a Host waiting on another device's publish reads its answer. |
| `requestPollMs` | `2000` | How often a Host that keeps copies looks for publish requests of the folders it holds, besides when file sync reports the copies folder changed. |
| `uploadConcurrency` | `8` | Files of a publish sent to the Aeven API at once. |
| `databaseTimeoutMs` | `90000` | Budget for one `app_database` call to the Aeven API; it covers the longest migration the API lets an app database's owner run. |
| `devServers` | `false` | Whether a site whose folder holds a Vite or Expo project previews through the project's `dev` script and publishes what its `build` script writes. [`avn-web-app`](../../bundle/web-app/README.md) turns it on; the hosted row leaves it off. |
| `devServerStartTimeoutMs` | `120000` | How long a dev server may take to print the address it answers at. |
| `installTimeoutMs` | `300000` | How long installing a phone app's packages may take when it opens on a device and its folder holds none. |
| `devServerIdleMs` | `15000` | How long a dev server keeps running with no preview connected and no request; an app opened again within it waits for no start. The [web bundle](../../bundle/web-app/README.md) keeps it ten minutes. |
| `maxIdleDevServers` | `2` | Most dev servers kept running with no preview connected. |
| `devServerGraceMs` | `3000` | Time between SIGTERM and SIGKILL when a dev server or build is stopped. |
| `devServerOutputBytes` | `16384` | Most bytes of a dev server's or build's output kept for the log entry of its failure. |
| `openInApplications` | `false` | Whether `POST /api/app-preview/open-in` opens a page's preview address in a browser of this Host's desktop, for the Files pane's Open with menu. [`avn-web-app`](../../bundle/web-app/README.md) turns it on. |
| `routeScanFiles` | `2000` | Most files read for the addresses the path pill lists: an app's source files, or a plain site's pages. |
| `phoneOpenTimeoutMs` | `300000` | How long a phone app may take to open on a simulator or emulator; the first one on a device also installs Expo Go there. |
| `phoneBuildsDir` | unset | Absolute directory of phone apps' builds, one folder with the native projects per app. Unset, this Host builds none. Needs `devServers`; [`avn-web-app`](../../bundle/web-app/README.md) sets it. |
| `phoneBuildTimeoutMs` | `2700000` | How long one build of a phone app may take; the first one on a computer downloads Android's or Apple's libraries. |
| `phoneDownloadMs` | `900000` | How long a phone can download a finished Android build from this computer. |
| `androidArchitectures` | `['arm64-v8a']` | Processor types an Android build for a phone runs on, as Android names them; each adds to its time and size. A build for Google Play runs on all of them. |
| `serveBuilds` | `false` | Whether a site whose folder holds a Vite or Expo project serves what the project's build last wrote, on a Host that runs no dev server; exclusive with `devServers`, and both on fail at load. The [hosted bundle](../../bundle/hosted-app/README.md) turns it on. |
| `phoneFileCommand` | `[]` | Program and arguments that make the Android file of the phone app in the current folder, in the jail of the account that asks; the file's place is added as the last argument. Empty, a Host with `serveBuilds` makes none. Needs `serveBuilds` and `phoneFilesDir`, and fails at load without them. |
| `phoneFilesDir` | unset | Absolute directory that holds those files while they can be downloaded. |
| `maxPhoneFileBytes` | `209715200` | Most bytes of such a file. |
| `versionsDir` | absent | Directory of each site folder's earlier versions, which Earlier versions lists and restores. Absent, no version is kept. Both bundles set `avnHomePath('app-preview', 'versions')`. |
| `maxVersions` | `30` | Versions kept per site; the oldest go first. |

<a id="understand-the-implementation"></a>
## Understand the implementation

### Opening a site

1. The app posts `{ sessionId, path }` to `POST /api/app-preview`. The Host looks the file up as the caller through the workspace file service, so a conversation of another account answers `404`, and answers `{ origin, url, grant, published? }`. A `path` written from the filesystem root that lies inside the conversation's workspace is read as its workspace-relative path, so a folder has one site however a caller names its page. The grant is single-use and lives `grantTtlMs`.
2. The app frames `url`, the page's own address. A browser whose service worker holds a valid credential of the site loads the page at once, and steps 2 and 3 do not run. A navigation without a valid credential receives the entry document under a `404` status, unless the published copy answers it. On a Host that serves published copies itself, `url` for a published site is the entry address `/__aeven/enter?to=<page path>`, which always answers the entry document, so the owner reads the workspace and not the copy. Framed, the entry document asks the app for a grant over `postMessage`; opened by the app in a tab of its own, it takes the grant from the `#__aeven_grant=` address fragment.
3. The entry document posts the grant to `/__aeven/grant` on the site, receives a credential, registers the service worker at `/__aeven/sw.js`, hands it the credential, and loads the address again.
4. The service worker states the credential in the `X-Aeven-Preview` request header on every request of the site's origin. The Host serves the workspace file the path names, resolved as the owner under the read rules of `/api/workspace-file`. A browser without service workers, such as an iPhone app's web view, asks for a cookie with its grant: `HttpOnly`, `SameSite=Lax`, for this site's host alone. The Host reads it as the header only on a request whose `Sec-Fetch-Site` is `same-origin` or `none`, and takes it off before a dev server sees the request. The frame must stand in a document of the site's own origin, since such a web view keeps no cookie for a frame of another site.

A request without a valid credential gets the same `404` for an assigned name and for one never assigned. Grants and credentials are held in memory; a Host restart ends them, and the entry document obtains a new credential on the next navigation. A read without a valid credential, one the Host no longer holds or none, gets the entry document whenever its address names a page (the root, a folder, an HTML file, or a last segment without a file extension), whether or not the service worker marked it as a navigation; any other address gets the plain `404`.

### What a site serves

The address path is the workspace-relative path; a folder address serves its `index.html`, and a folder without the trailing slash redirects to it. A path with a `..` segment, a backslash, or a NUL names no file. Responses carry `X-Content-Type-Options: nosniff`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-cache` with an entity tag, and `frame-ancestors` when configured. Cloudflare removes the `ETag` of every HTML answer it passes on, so a page also states its tag as `X-Aeven-Preview-Tag`; the service worker keeps the last 20 pages it loaded and asks with that tag, and an unchanged page of any size opens after one small request. A single byte range is answered with `206`. Only `GET` and `HEAD` are served.

Every HTML response gets one script element for `/__aeven/page.js?v=<version>` ahead of the document's own scripts; the version is a hash of the script's text, and that address answers with `Cache-Control: public, max-age=31536000, immutable`, so a page loaded again does not wait for the script. In the app's frame, that script hides the page's horizontal scrollbar with a zero-specificity `overflow-x: hidden` on the body, which an overflow the page sets itself overrides. It tells the framing app when the document is parsed, and hands a click on a link to another HTML page of the site to the app, which opens that file in the pane. The page a link is compared with is the file the document loaded from: a built app loaded at a route that names no file, such as `/prices`, is the site's `/index.html`, so its router follows a link such as `/#treatments` itself.

### Pages on a device that does not hold their folder

A page made on a desktop opens on Aeven Web, and on the account's other desktops, while that desktop is off. With `keepCopies`, a Host that holds a page's folder stores every file a preview of it loads under `copiesDir/<owner>/`: the folder's files outside `leftOutFolders` and dot entries, and the `leftOutFolders` files its pages, scripts and stylesheets reference, found as a publish finds them, with a build output's rooted references counted from that output, where Expo puts the images and icon fonts of packages (`dist/assets/node_modules`). `pages/<key>.json` lists the files by their place in the folder and `files/<xx>/<sha256>` holds each file's bytes once; no stored name holds part of a file's own path, so a file sync rule that leaves out `node_modules` or `build` does not apply. The copy is taken when the page is opened here, when the Created list finds the page here (`appProjects.keepCopy`), when a turn of its conversation ends (`agent/status` `idle`), and when the Files pane changes a file in its folder (`workspace-files/changed`), within `maxPublishBytes` and `maxPublishFiles`; a folder past them keeps no copy and logs one warning until it is kept again. A file whose filesystem version is unchanged since the folder was last listed keeps its hash without being read again. The list names the device that kept it, the `device` of `sessionHandoff`. `fileSync` shares the account's folder under the id `page-copies-<hash of the owner>`, started when the account's app loads, as a `derived` folder: of two devices' lists of one folder the newer stays, and no conflict copy is kept. A Host serves a site path from the copy only when the workspace file service finds nothing there, so a folder that synced without its `node_modules` serves its own files and takes the package files from the copy. A shared project's conversation has its copy under `copiesDir/project-<id>/`, for every member's devices, and, where the creator keeps it, under the creator's account too, for devices of an earlier version; of a folder's copies the one kept last is read. A copy is read only for its own account, and a project's only for a reader who may reach the conversation. When the last member here leaves a project (`sync/project-left`), its folders of copies and versions stop being shared. On a Host with `apiUrl` that does not hold the folder, the copy's owner also publishes, updates, renames and unpublishes the page's site. A publish there goes to the device that kept the copy when `sessionHandoff` reports that device present: the Host writes `requests/<key>.json` to the account's own copies, naming that device, has file sync send it at once, and answers `202` with `{ forwarded: true, device }`, the device's name; `POST /api/app-preview/progress` then answers `forwarded` with the state `running`, `published` with the site, or `failed` with the error. The device that wrote the copy and still holds the folder publishes it from its files as they are, as the account, and writes its answer to `results/<key>.json`; it looks for requests when file sync reports the copies folder changed and every `requestPollMs`. A device that has not started within `forwardAckMs` loses the request: a page served as files is then published from the copy, unless files another device just changed are still missing here, sending the copy's files to the account directory, and a project fails with `desktop-unreachable`. With the device absent, a page served as files publishes from the copy at once and a project is refused with `409` `{ error: 'desktop-offline', device }`, which the publish dialog shows as the device to open. An unpublish withdraws a request the device has not started and answers `409` `publishing` for one it has.

`sites/<key>.json` in the same folder holds each folder's site as a device recorded it: name, identifier, published copy and the time of the last rename, publish or unpublish. The same records are entries of the synced `app-preview/sites` document of the account or shared project, which carries a publish, rename or unpublish without waiting for files and keeps a removed site removed; the files remain for devices of an earlier version. As soon as account sync serves a scope, whenever its document or stored files change, when an account's app loads, and before a page opens, a Host settles its sites with the stored ones: a folder only another device recorded gets that site here; of two records of one site the later change stands, and of two of the same change the one that knows the account directory holds the name; of two different sites for one folder the published one stands, else the older, and the other is replaced, its name never assigned again. A shared project's conversation settles the project's records, its creator's and the acting member's before a page opens, stages, publishes, is renamed or unpublished, and a record is compared with the one this Host holds for the folder whichever account it is under, so a member's unpublished site never replaces the published one; an adopted site belongs to the conversation's creator. Every device of the account therefore shows one site per folder, under one name, published or not, and `app-preview/published` tells open pages and the Created list when that changes.

An app made on another device arrives with its source and last build, without its packages. With `devServers`, its page shows that build at once while the packages install, and the dev server takes over once they are there; a build installs them first. A project counts as changed since its publish by its source alone, so a device that builds it and one that serves its build agree. A Host with `serveBuilds` whose build is older than the source asks the desktop that keeps the folder to publish, rather than putting the earlier build online. File sync's conflict copies are never served, published, or kept in a version.

### Publishing

`POST /api/app-preview/publish` with `{ sessionId, path }` copies the folder of that page into `publishDir/<name>/<version>/`, leaving out entries whose names start with a dot and anything the folder does not itself contain, then switches the `current` link to the new copy in one rename and removes the older copies. A folder past `maxPublishBytes` or `maxPublishFiles`, or one that holds a file too large for the Host to read, which is `file-too-large`, answers `413` and the copy served before stays. Changes of one site's published copy run one after another, in the order they were asked for. A folder whose code, pages or data hold a credential, such as a Stripe secret key, a private key or a database service key ([`src/credentials.ts`](src/credentials.ts)), answers `422` with `holds-credential` before anything is sent, since everyone could read it; keys made for pages pass. The refusal names the file and the kind of credential, never its value. A publish first takes what the account's other devices have sent, up to `receiveMs`. While files another device just changed in this conversation are missing here, nothing is published here: the publish goes to that device when it is connected and kept the folder's copy, and otherwise answers `504` with `timeout` when that device is connected, and `409` with `desktop-offline` and its name when it is not. Publishing again replaces the copy whole; `POST /api/app-preview/unpublish` removes it and the address is private again. The app's index page carries the reader's published site folders, per conversation, as the `__AVN_PUBLISHED_SITES__` global, so the Files pane labels a page Published from its first render. The pane asks the open route again when its window comes back into focus or view and when the Publish dialog opens, so a publish, update, rename or unpublish another device of the account made shows there.

A publish records a digest of the folder's files: the SHA-256 of each file's place and hash, in place order, over the files a publish lists. A project this Host builds when it publishes is listed by its project folder instead, since only that build writes what is sent. `POST /api/app-preview/stage` with `{ sessionId, path }`, which the publish dialog posts when it opens, starts sending the files ahead for a site the account directory serves and answers `{ staged, changed }`: `changed` is whether the folder's files give another digest than the published copy's, and `null` for a site with no recorded digest or a folder past the caps. The dialog offers Update app when `changed` is `true` or `null`, and Visit app, which opens the published address, while the answer is pending or `false`.

Once the `tools` service exists, the package registers the `publish_app` tool, which replaces the published copy of an app folder the model names through the same publish as the route, a project's build included. It publishes only a site that already has a published copy, from the page that copy was published from, and answers the address visitors read; for a site without one it publishes nothing and says that the person publishes it the first time from the preview, since the first publish gives the app its public address. Every call first asks the person for approval: `Publish the app "<app>": everyone who opens its address sees this version.`. It offers no grant for the rest of the conversation, so the person decides every publish, and a `never` approval policy still asks.

The `phone_app` tool ([`phone-app-tool.ts`](src/phone-app-tool.ts)) does from the conversation what the Install and Launch windows of a phone app do. `install` and `launch` start the same build as their buttons, for `ios` or `android`, and open that window beside the chat through `workspaceFiles.showPhoneApp`; `status` tells how the builds stand and what the store page lacks. An app without an icon is not built. A call that sends the app to Apple asks the person first: `Build the app "<app>" for iPhone and send it to your App Store Connect.`. Entering the App Store Connect key, adding the app there, and submitting it for review stay with the person.

The `app_database` action `call_for_sender` serves a bot that a WhatsApp message woke. It calls one database function that takes the argument `sender`, fills in the number of the person who wrote from `ctx.automations.visitorOf`, and passes the model's `values` as the other arguments; naming `sender` there, or calling it in any other conversation, fails. A function therefore decides itself what a person who writes may read or change, and no text of theirs can name another person.

`POST /api/app-preview/source` with `{ sessionId, path }` answers a zip of the page's folder for the Files pane's Download source, which an app's page offers in place of Download file. The archive holds one folder named as the site's folder, with every file but entries whose names start with a dot, such as `.env`, the folders `leftOutFolders` names, and an app's build outputs. `maxPublishFiles` and `maxPublishBytes` bound it as they bound a publish, and a folder past them answers `413`. Files are read one at a time as the download takes the archive.

A request that states no credential reads the published copy: addresses inside the published folder answer its files with `Cache-Control: public, no-cache` and an entity tag, the site's root redirects to the published page, and every other address answers as an unpublished site does. Published files are served as written, without the page script. A request that states a credential reads the workspace, so the owner sees their edits before publishing them; a stated credential the Host no longer holds is sent to the entry document.

### Earlier versions

With `versionsDir`, each turn keeps every site of its conversation as the turn finds it: the keeping starts with the turn's first step, while the model answers, and every tool call of the turn waits for it, so the version is the folder before the turn's commands change it, whether they run through the file tools or a shell. A version holds the files a source download holds and, on a Host with `serveBuilds`, the build outputs too, `.output` included, since the preview shows that build; `maxPublishFiles` and `maxPublishBytes` bound it, and a folder past them keeps none. A file whose freshness token is unchanged since it was last read is not read again, and a version equal to the newest one is not kept. `versionsDir/<sha256 of the site id>/` holds one empty file per version under `kept/`, named by its time, author and version, each version's file hashes under `versions/`, and each content once under `files/`; the oldest versions past `maxVersions` go with the contents only they listed. Every name follows from its content, so the account's devices add versions to one shared folder without writing a file differently, and each lists the versions of all. An `index.json` of an earlier build, and a conflict copy of one, is still read.

An app's page offers Earlier versions for the whole app in its options menu. `POST /api/app-preview/versions` with `{ sessionId, path }` lists the page folder's versions, newest first, apart from one equal to the folder now; `POST /api/app-preview/versions/changes` with a `version` answers the text files it holds otherwise than the folder now, build outputs left out; `POST /api/app-preview/versions/restore` with a `version` reads the version's files, keeps the folder as it is now, then writes the version's files back and removes the others through `workspaceFiles.restoreFiles`, so a restore can itself be undone and the agent's next turn hears of the source files it changed as it hears of the reader's saves. A version with a file that has yet to arrive from the device that kept it answers `404` and changes nothing. A read-only file policy or a folder outside the workspace answers `403`.

### Projects with a dev server

With `devServers` on, a site whose folder has a `package.json` that depends on `vite` and has a `dev` script, such as a Vite, TanStack Router or TanStack Start project, or on `expo` and `react-native-web` with a `dev` or `start` script that runs `expo start`, is not served as files. The package manager is the one the `packageManager` field names, else the first lockfile found of `pnpm-lock.yaml`, `bun.lock`, `bun.lockb`, `yarn.lock` and `package-lock.json`, else npm. The project is read again on every navigation. A project folder with no `index.html`, such as a TanStack Start app, is opened, staged, published and unpublished by the path of the `index.html` its folder's address stands for; any other missing page answers `404`.

- The request that opens the app, or the first credentialed request while no server runs, starts the `dev` script through the subprocess service with `--port <free port> --strictPort --host 127.0.0.1` appended, and waits until the output prints a loopback address; that address is the one used, so a script that drops the flags still works. A start that fails or passes `devServerStartTimeoutMs` is logged with the end of its output, and the site is served as files.
- Requests of every method are passed through without the `X-Aeven-Preview` headers and with `Accept-Encoding: identity`; an HTML answer gets the page script. A folder's `index.html` opens at the folder's address `/`, the route the app starts at.
- The live-reload WebSocket reaches the dev server through the host route's upgrade handler. It carries no credential, since a service worker does not see it, so it is accepted only from the site's own `Origin` and only while a dev server of the site runs.
- The dev server stops `devServerIdleMs` after its last live-reload connection closed and its last request, so opening the app again within that time finds it running. Past `maxIdleDevServers` such servers, the ones only a card picture used stop first, then the least recently used; a server counts 15 seconds after its page's last request, so an app that is still loading is never stopped for another. One whose project's package list, lockfile, tool configuration or `.env` files changed while it waited is started anew. The request that opens an app starts its server, which then starts while the page's frame loads. Unloading the plugin stops every dev server, aborts the work no request waits on (keeping copies, settling sites, serving other devices' publish requests, transfers ahead of a publish), and finishes only once that work has settled, so nothing is written below `copiesDir` after it.
- A publish runs the `build` script and publishes the first of `dist`, `dist/client`, `.output/public` and `build` that holds an `index.html`, with that file as the page. A build that fails or writes no such page answers `422` and is logged; nothing is published. The publish dialog sends no files ahead for such a site.
- A publish, a stage and a share take a `leftOutFolders` file the pages reference from the kept copy when the folder here lacks it, as account file sync leaves `node_modules` out.
- A publish to the directory names, for each built file, where the account's synced copy of the project already holds it: the file of the same path and size under `public/`, which a Vite build copies unchanged, else the file inside the build output. The API adopts a file it finds there with the declared size and hash, so only files missing from the synced folder are uploaded.
- The plugin provides `appProjects` for readers outside the preview. `projectAt(page)` answers the project whose `index.html` a page on this machine's disk is, with its newest build output's `index.html` and that file's modification time; it reads `package.json` again only when that file's modification time or size changes, and it answers with `devServers` off as well. `lend(project)` starts or reuses the project's dev server and answers its loopback origin until the caller releases it; a released server waits `devServerIdleMs` for the next opening of the app, and none stops while a loan is out. With `devServers` off, `lend` answers undefined. `published(sessionId, paths)` answers from the site registry in memory whether the site of a page's folder has a published copy, for a page given as a workspace path, an absolute path, or both. `shareSite(sessionId, path, account, signal)` publishes the folder of a page, built first as a publish builds it, to a site of its own for a shared link, and answers `{ url }`, the page's address there; the site's name and identifier derive from the account, the Session and the folder, so sharing the page again replaces that copy. The page's own site, its record and its published state stay as they are, and no record of the shared site is kept or synced. A page whose folder this Host does not hold is published from the copy another device kept of it; a project there from its kept build output. `keptPage(sessionId, path, account, signal)` answers the size and a reader of such a page itself, when the account may reach its Session, and of the page the build of an app with no page file wrote, with size 0 before its first build. It answers `{ refused }` with `signed-out` when the Aeven API holds no sign-in for the account, `not-found` for a page the account cannot read, `too-large` past `maxPublishBytes` or `maxPublishFiles`, `build-failed`, or `unavailable` without `apiUrl` or when the API refuses otherwise.
- A project whose folder holds no `node_modules`, such as an app another device of the account made, starts no dev server: its site serves the project's last build output as a served build does, and the folder as files when it has none. It is read again on every navigation, so installing the packages brings the dev server back. Opening such a phone app on a device (`POST /api/app-preview/device`, `appProjects.openOnDevice`) installs them first with the project's package manager, within `installTimeoutMs`; the route does so before the device opens. Callers at the same moment share one install, and a failed install is logged and leaves no `node_modules`.
- A phone app, an Expo project, previews as the browser version its dev server also serves. That server answers only requests addressed to `localhost`, so the Host sends it that `Host` and, for the site's own origin, that `Origin`. The opened site then says `phone: { devices }`, and the client draws a phone around the page and tells the page how much room the notch and home bar take. `POST /api/app-preview/device` and `appProjects.openOnDevice(session, app, device, signal)` open the same app on a simulator or emulator through the dev server's own `/_expo/open`, which installs Expo Go on the device. The server keeps running until the conversation closes that device. The pages of its build are published and shared with a script ([`phone-page.ts`](src/phone-page.ts)) that draws the same phone, the switch between light and dark and the turn on a computer, and leaves the app alone in a window the size of a phone. The preview site's pages carry it too, so the app opened in a browser outside Æven shows its phone. For an app with no page file that this Host holds, the opened site's `held` names the folder and the built page, which the client opens in other applications.
- With `phoneBuildsDir`, `POST /api/app-preview/phone-build` tells how the Android build of a phone app stands (`none`, `building`, `ready`, `made` or `failed`) and starts one when the body holds `start: true`; `target` is `android` for a phone or `play` for Google Play. Builds of one app run one after another, and one already running goes on. They need the Android SDK and Java runtime the device service finds. A build runs in a folder of its own under `phoneBuildsDir`: the project's files are copied there without its packages, build outputs and history, and of its `.env` files only the `EXPO_PUBLIC_` lines, whose values the app carries anyway. The packages and the native projects stay there between builds until the manifest, lockfile or `app.json` changes. An app that names an icon and no Android layers gets them in that copy, the whole icon on the colour of its corner, so a phone that cuts icons to its own outline puts no white plate around it. The state lives in memory and reaches no other device. A Host without the app's folder answers 409 `unavailable`, and one without the tools `no-android-tools`.
- The `android` file is signed with the test key of Expo's template, which suits trying an app and no store. This computer serves a copy of it on its network at an unguessable address for `phoneDownloadMs`, so a later build leaves a download whole, and the answer holds that address as a QR code. The `play` file is an app bundle signed with an upload key Java's `keytool` makes once per app; `POST /api/app-preview/phone-file` downloads it. The key is a credential of the person on this device, so an update has to be built on the same device. Its version code is the number of minutes since 1970, which rises without being stored.
- With `phoneFileCommand`, the same route makes the `android` file on a Host that serves several accounts ([`served-phone-builds.ts`](src/served-phone-builds.ts)), and its answers hold `cloud: true`. The command runs in the app's folder in the account's jail, so no code of an app runs outside it and its time is the account's. The Host reads the finished file as the account may reach it, keeps it in `phoneFilesDir`, and serves it at `/__aeven/phone/<128 random bits>/<name>.apk` of the app's preview site for `phoneDownloadMs`, without a sign-in, since a phone has none. A command that ends with status 3 has other packages than the app, and the route answers 409 `unavailable`. `play` files and iPhone builds are made on the person's computer.
- `POST /api/app-preview/phone-store` tells where a phone app stands on its way to iPhones ([`phone-store.ts`](src/phone-store.ts)), takes it further with `start: true`, and takes the person's App Store Connect key with `issuerId`, `keyId` and `privateKey`. The key is stored, as a credential of the person on this device, once Apple accepted it. `start` writes the app's identifier into `app.json`, registers it with Apple, has Xcode archive the app without signing it, and has Xcode sign and upload it with that key. The app's record in App Store Connect is the one step Apple allows no key, so the answer is `record` until the person added it. Every other state is read from Apple, so each device that holds the key tells the same. Builds need a Mac with Xcode and CocoaPods.
- `POST /api/app-preview/phone-listing` reads and changes what an app says of itself in the stores ([`phone-listing.ts`](src/phone-listing.ts)): name and description in `store.config.json`, the format of Expo's store tools, the icon at `assets/icon.png`, and the pictures in `store/screenshots`. These are files of the project and travel with it. The answer names each picture by its path and a stamp that changes with it, and the page loads it as any file of the app. `missing` names what Google Play still asks for. On a Host with `serveBuilds` the files are read and written through the services that keep each account to its own. A picture no store takes and a settings file that is no JSON answer 422 with the reason, and Apple's silence answers 502.

### Projects with a served build

With `serveBuilds` on, a site whose folder holds the same kind of Vite project serves the first of `dist`, `dist/client`, `.output/public` and `build` that holds an `index.html`, as the folder of a plain site, and the Host never runs the project's scripts: the project's own commands build it, such as the agent's `aeven-build` in the account's jail ([app template](../../sandbox/sandbox-jail/README.md)). The output is found again on every navigation, so the first build and a build into another output show. A page request, by `Sec-Fetch-Dest` or `Accept`, for an address that names no file of the output receives its `index.html`, so routes resolved in the browser load; other requests for missing files answer `404`. Before the first build the site answers `404`. A file of the output whose path matches `assets/<name>-<8-character hash>.<extension>`, as a Vite build names its scripts and stylesheets, answers with `Cache-Control: private, max-age=31536000, immutable`, so the browser keeps it across page loads; the same holds for the build a project without `node_modules` shows.

The open answer marks such a site an app and lists the pages a build writes in `builds`, relative to the site's folder; the Files pane reloads the preview when the change stream reports one of them, which is the moment a build finishes. A publish copies the current output without building, and a project without one answers `422`.

### Site names

A name is the readable form of the page's folder name plus eight random hexadecimal characters, one DNS label long. The registry file keeps one name per conversation, so a conversation's pages keep their origin and browser storage across Host restarts. A registry file of another format version is refused at load.

### A deleted conversation

The owner shares any file of a conversation, a page or not, through the site of its folder. `POST /api/app-preview/invites`, `/invite` and `/uninvite` with `{ sessionId, path, email? }` read, add and withdraw the people the account directory lists for that site, and answer them with the link an invited reader opens the file with: `<app>/#!site=<name>&to=<path>`, where `<app>` is `appUrl`, or the origin of the app that asked where `appUrl` is unset. A desktop Host sets `appUrl`, since the app reaches it on loopback and the Aeven API refuses to mail such a link. Inviting keeps a copy of the folder and its site record for the account's other devices, as opening a page does, so the invited reader opens the file on the web app while the desktop is off. `POST /api/app-preview/enter` with `{ site, to }` lets a reader the account directory admits into the site; a Host that has not yet read the site's owner's records reads them first. The Host opens the site only when the holder the directory names is its record's owner or a member of the shared project its conversation is in, and answers `404` otherwise, so a name another account holds by now opens nothing of the account before. Withdrawing an invitation ends the reader's credentials for the site and the grants not yet exchanged for one.

A conversation with a published site is not deleted: the plugin answers `api-session/published-apps` with the sites' public addresses, the session controller refuses the delete with `session/delete-unavailable`, and the owner unpublishes first. `POST /api/app-preview/unpublish-session` with `{ sessionId }` takes down the published copy of every site of that conversation the caller owns, as the unpublish route does for one, and answers the first refusal; the dialog that refuses the delete offers it. Where the site's owner has no live sign-in on this Host, the directory is asked as the caller, such as a member of the site's shared project. When `session-persistence/erased` announces a deleted conversation, each of its unpublished sites goes with it: the device that asked removes the site's database and has the account directory give the site up, which withdraws its invitations and holds its name for good; every device forgets its own record and what it kept of the folder for the account's other devices, and the device that asked removes them from the shared project too. The plugin answers `working-directory/erased-folders` with the folders of those sites that no other conversation has a site for, and the working-directory service removes each one the conversation produced files in. A conversation that a move or a chat share erases under a new id gives its sites to that new conversation on every device: each keeps its name, address, published copy and invited people (except an unpublished site whose folder already has a published site in the new conversation, which is removed instead, and a published site whose folder has one there too, which stays public under its old conversation), the kept copy of its folder takes the new conversation's name, and the new conversation opens the previews and shows the published apps. A published site that reaches an erase from another device stays public.

### App databases

With `apiUrl`, and once the `tools` and `approval` services exist, the package registers the `app_database` tool. A folder the model names maps to the site the conversation's preview uses: inside the conversation's workspace, relative to its root; otherwise from the filesystem root. The site is claimed in the account directory, and the Aeven API's `/api/app-databases/<site id>` routes, called with the conversation owner's token, turn its PostgreSQL database on, run SQL as its owner role in one transaction, from the `sql` argument or from a file inside the app's folder named by `file`, describe its schema, deploy server functions and set their secrets. `adopt` makes a site transferred to the conversation's owner the folder's site: it reads the database reference from the folder's `.env`, asks `/api/app-databases/sites/<reference>` for the owner's site holding that database, and records that site's id, name and published copy for the folder in place of any site the folder had, dropping a record of the same site that the sender's conversation still holds on a Host both accounts use. SQL that drops, truncates or revokes, or deletes without a `where`, asks through `ctx.approval` first, naming the app by its folder, and runs only on `allowed-once`; a `delete` with a `where`, a foreign key's `on delete` action, a policy's `for delete`, a `grant`, and quoted names do not ask. `deploy_function` reads the bundle the web-apps skill's `scripts/bundle-function.mjs` writes to `<app>/.aeven/functions/<name>.mjs` through the workspace file service, so the conversation's file access applies to it; a bundle that holds a credential is refused, since a copy of the app would carry it. `schedule_function` has the API run a function at the times of a cron expression, and `ai_limits` reads or sets how much the app may ask Aeven's models in a day, which its owner pays for. A conversation that does not hold the folder, such as a bot's, names the app by its database key instead: the API answers only for a database of the conversation's owner or of a shared project they are in, and the actions that read the folder are refused. `set_secret` sends a secret's value to the API, which stores it encrypted and never answers it back. The app's pages reach the database with `supabase-js` and the web-apps skill's `database/aeven-db.ts`; the [Agent Note](../../../.agents/notes/implemented/feature/2026-12-07-app-databases-and-aeven-sign-in.md) records the design, and [another](../../../.agents/notes/implemented/feature/2026-12-20-app-owners-pay-for-ai-and-bots-reach-app-data.md) who pays for AI and how bots and timers reach an app.

<a id="further-exploration"></a>
## Further Exploration

- [`@aeven/client-ui-sidebar-files`](../../client/ui-sidebar-files/README.md) frames the site and falls back to the inlined preview.
- [`@aeven/api-workspace-files`](../../api/workspace-files/README.md) owns the read rules the site resolves files under.
- [`@aeven/host-webserver`](../webserver/README.md) provides the host route the site is served through.
- [Agent Note](../../../.agents/notes/implemented/feature/2026-12-03-app-preview-on-its-own-origin.md) records the decision and the alternatives.

<a id="model-experience"></a>
## Model Experience

### The `app_database` tool

#### What the model sees

The tool's name, its description, and the twelve parameters below; the generated tool catalog covers only `tool-*` packages, so it does not list this one. `enable` and `status` answer the three `.env` lines the app reads its database from and the `auth.uid()` of the app's owner, beside the caller's own for a member of a shared project, then whether the app is published and at which address; `schema` and `sql` answer JSON, a statement's result holding at most 200 rows. `deploy_function` answers the function's address, `functions` the functions and secret names, and `function_logs` a function's last 20 calls with their status and console output; `adopt` answers the site's name and address, the new owner's `auth.uid()` and the secrets the transfer cleared; no answer contains a secret's value. A refused call answers why, with PostgreSQL's own message for SQL it could not run.

##### Verbatim parameter descriptions

```markdown
action: What to do: "enable", "status", "schema", "sql", "adopt", "functions", "deploy_function", "delete_function", "function_logs", "schedule_function", "unschedule_function", "set_secret", "delete_secret", or "ai_limits".
app: The app's folder: the folder holding its package.json or index.html. From a conversation or bot without the folder, the app's database key: the 16 characters after AEVEN_DB_KEY= in its .env.
name: For "enable": the app's name, shown to users on the sign-in page. Defaults to the folder name.
sql: For "sql": one or more PostgreSQL statements, run together in one transaction.
file: For "sql", instead of `sql`: a file inside the app's folder holding the statements, such as ".aeven/copy/structure.sql".
function: For the function actions: the function's name, lowercase letters, digits and -, such as "book-slot".
cron: For "schedule_function": the times as five cron fields (minute, hour, day of month, month, day of week), such as "0 9 * * 1-5", at least 5 minutes apart.
timeZone: For "schedule_function": the time zone the times are in, such as "Europe/Amsterdam".
questions: For "ai_limits": the most questions the app may ask AI in a day; 0 turns them off.
pictures: For "ai_limits": the most pictures the app may have made in a day; 0 turns them off.
secret: For "set_secret" and "delete_secret": the environment variable's name, such as "STRIPE_SECRET_KEY".
value: For "set_secret": the secret's value, exactly as the person gave it.
```

#### Token effect

Fixed: one tool entry on Hosts with an Aeven API, independent of any call.

#### KV Cache effect

Append-only: the entry is part of the request's tool list and is stable across turns. Preview sites themselves serve files and builds to the reader's browser and send no provider request.

### The `phone_app` tool

#### What the model sees

The tool's name, its description, and three parameters: `app`, the app's folder; `action`, one of `install`, `launch` and `status`; and `platform`, `ios` or `android`. The answer is one to three sentences: how the build stands or which step only the person can take, whether the window opened beside the chat, and for `launch` what the store page still needs. A started build says that the window follows it and that the model neither waits nor asks again. A folder without an Expo project, and an app without an icon, fail the call with the reason.

#### Token effect

Fixed: one tool entry. A call adds its arguments and one short text result.

#### KV Cache effect

Append-only: the entry is stable across turns and the result joins the conversation after the call.

### The `publish_app` tool

#### What the model sees

The tool's name, its description, and the one parameter below. A published app answers `The app is updated: visitors see its current version at <address>`; an app without a published copy answers that nothing changed and that the person publishes it the first time from the app's preview. A refused publish, such as a project that did not build or a folder past the size caps, fails the call with the reason. The description, `app_database`'s `enable` and `status`, and the web-apps skill tell the model to check its changes in the preview, never on the live site, and to call the tool only when the person asks to publish. A `tools/pre-execute` gate refuses, before it runs, any tool call whose arguments name the host of one of the conversation's published sites and wait to try again (`sleep`, `watch`, `until`, a timer, or `--retry`), with a reason saying the site changes only when the person publishes. The same gate turns every `publish_app` call another gate allowed into an approval the person answers before it runs; a rejection reaches the model as the call's refusal.

##### Verbatim parameter descriptions

```markdown
app: The app's folder: the folder holding its package.json or index.html.
```

#### Token effect

Fixed: one tool entry on every Host with the `tools` service, independent of any call.

#### KV Cache effect

Append-only: the entry is part of the request's tool list and is stable across turns.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A page's script can read the credential its origin holds. The credential opens only the files that script could already request, for `credentialTtlMs`.
- Signing out does not end a credential; it expires on its own or with a Host restart.
- A browser that refuses a framed site of another origin its service worker, or that has none and refuses the cookie, cannot show the site; the entry document tells the app, and the pane shows the inlined preview.
- Kept copies are never pruned: a changed file adds its new bytes under `copiesDir` and the old bytes stay. A page published from its copy is the folder as the device that holds it last kept it, and a project folder that is absent here is not run, served as a build or published from its copy.
- A site holds one published copy, of one folder. Publishing from a page in another folder replaces it.
- A publish looks for credentials only; nothing scans a folder for harmful content, and any account may publish. The [sharing plan](../../../.agents/notes/proposed/feature/2026-11-24-artifacts-sharing-and-apps.md) requires a scan before anything is served publicly and a limit on who may publish.
- The Host serves published files itself. A static file server in front can serve `publishDir/<name>/current` for requests without the credential header, which the plan requires for speed; that proxy rule is not written.
- Published responses still carry `noindex` and the configured `frame-ancestors`.
- Invited readers open every file of the shared file's folder, not only that file, because a site serves one folder.
- A project's scripts run as the Host's user with the Host's environment, which is why only a Host whose workspaces belong to that user turns `devServers` on. A Host of many accounts turns on `serveBuilds` instead, which shows a build and never reloads per edit.
- A TanStack Start app publishes only when its build writes a static `index.html`, as its SPA mode does with `spa.prerender.outputPath: '/index.html'`; a build that renders only on the server, and any other build without a static `index.html`, cannot be published: the public address serves static files.
- Names are unique per registry file, so two Hosts behind one address pattern would need one shared registry.

<a id="dev-note"></a>
### Dev Note

| Companion | Status |
|---|---|
| — | No runtime invariant companion is published; grants, credentials, and names are each one map owned by this plugin, with no second observation to diverge from. |
