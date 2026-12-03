# Agent Note: Hosted apps build in the account jail from a shared template

Status: proposed

English | [中文](2026-12-03-hosted-apps-build-in-the-jail.zh.md)

## Problem

On the desktop, a conversation can make a Vite app and the Files pane shows it running through a dev server ([app preview on its own origin](../../implemented/feature/2026-12-03-app-preview-on-its-own-origin.md)). Hosted Aeven Web cannot: `app-preview` is disabled there, and dev servers would be long-lived processes of every account on the one machine that also runs the API and the database. Research done for this note on 2026-12-03 found that Lovable, v0 and Replit run each preview in a rented microVM at about $0.06–0.12 per preview hour; on 2026-12-03 the user ruled out any spend while Æven is a developer preview.

The account jail ([`avn-sandbox-jail`](../../../../packages/sandbox/sandbox-jail/README.md)) already runs Node for every hosted account under per-account CPU, memory, process and disk limits, and its egress proxy lets `npm install` reach the registry. An install per app costs 200–400 MB and about 30,000 files of the account's 5 GiB and 200,000-file quota, and a minute or more of CPU.

## Proposal

A hosted conversation builds its app with `vite build` in its own account jail, from a project whose packages come from one read-only template on the machine, and the Files pane shows the build output from the app's preview site. Hosted apps are new React apps built with Vite, with TanStack Router when they need routes, and building light matters more than package choice there. An existing app with packages of its own is built on the desktop, which keeps its dev servers and installs whatever the project needs; on a hosted Host the agent says so instead of installing them.

### The template

The runtime image holds one pinned app template at `/opt/aeven-sandbox/app-template/<version>/`: a `project/` folder with the starting source, a `node_modules/` folder installed once from a lockfile kept in the repository beside the jail's other host scripts, and a `vendor/` folder. A new `host/install-app-template.sh` installs a version as root, outside every jail, and moves `current` to it; older versions stay until no account folder links to them. The first version holds Vite 8, TypeScript 7, React, Tailwind CSS with `@tailwindcss/vite`, TanStack Router, TanStack Query, the packages shadcn/ui components import (Radix UI, `class-variance-authority`, `clsx`, `tailwind-merge`, `tw-animate-css`), `lucide-react`, Zod, React Hook Form, `date-fns`, Recharts, Sonner and Motion.

`vendor/` holds each runtime package of the template prebuilt once by Rolldown as minified production ESM, one file per import specifier with shared chunks, plus the import map that names them. `https://vendor.aeven.app/<version>/` serves that folder from pink's nginx as immutable files with `Access-Control-Allow-Origin: *`, because pages load them as cross-origin modules, so a browser downloads React or Radix UI once for every preview and published app it opens. `lucide-react`, Tailwind CSS and `tw-animate-css` stay inside each app's bundle, because an app uses a few of Lucide's 1,600 icons and Tailwind's output depends on the app's own class names.

The project's `vite.config.ts` uses one plugin from the template, `aeven-app/vite`, which leaves the prebuilt packages out of the bundle, writes the import map into `index.html`, enables Rolldown's lazy barrel optimization so unused re-exports such as Lucide's other icons are never compiled, keeps Vite's `cacheDir` inside the project at `.vite` because the jail mounts the image read-only, and maps `@/` to `src/`. Routes are code-based TanStack Router routes declared with `createRoute`, so no route generator runs during a build; the path pill's route list reads their `path` fields.

### Making and building an app

A command `aeven-new-app <folder>` on the jail's `PATH` copies `project/` into the folder and makes `node_modules` a link to the versioned template's `node_modules`, so moving `current` never changes an existing app. A package outside the template cannot be added. npm would replace the link with a private copy of every package, even with its cache offline, so the image puts a guard in front of `npm` and `pnpm` on the jail's `PATH` that refuses an install, update or removal in a folder whose `node_modules` links into the template, with a message that points to Æven Desktop, and passes every other call to the real one.

The agent runs `aeven-build` through its bash tool after each change, as any other command, so a failed build is that command's output in the same turn, and the account's cgroup bounds the build like every jailed command. `aeven-build` starts Vite's build directly with Node, without npm, and does not type-check; `npm run check` runs TypeScript 7 when the agent wants type errors. The aeven preset's app-building guidance, a skill, tells the model on a hosted Host to start apps with `aeven-new-app`, to keep to the template's packages, to declare routes with `createRoute`, and to build after each change.

### Build cost

Measured on 2026-12-03 in a 2-core Linux arm64 VM with Node 24 and Vite 8.4, building the template's starting app with two routes, a chart, a form, icons and toasts. Peak memory is the build's cgroup `memory.peak`, or the process's maximum resident size, whichever was measured.

| Build | Wall time | CPU time | Peak memory |
|---|---|---|---|
| Default Vite and TanStack setup: everything bundled, router plugin | 0.8 s | 1.15 s | 565 MB |
| Everything bundled, no router plugin, lazy barrels | 0.6 s | 0.85 s | 400 MB |
| Prebuilt packages external, no router plugin, lazy barrels (this proposal) | 0.3 s | 0.3 s | 180 MB |
| Floor: a one-line React page | 0.2 s | 0.24 s | 155 MB |

The template's packages take 296 MB and 25,740 files when installed per app; shared, they take that once on the machine. Each step's saving was measured separately: the TanStack Router plugin cost 0.3 s of CPU and 70 MB with or without automatic code splitting, bundling Lucide without lazy barrels cost 0.33 s and 125 MB, the React plugin and Node's compile cache changed nothing measurable, and `npm run` adds 0.07 s and a 65 MB process.

### The hosted preview

`app-preview` gains a `serveBuilds` setting for Hosts without dev servers. With it, a folder whose `package.json` has a `build` script is an app: its site serves the first build output that holds an `index.html`, and a page request that names no file there receives that `index.html`, so client-side routes load. The route list in the path pill works as on the desktop. The open answer lists the pages a build writes, and the Files pane reloads the preview frame when the workspace change stream reports one of them, which is the moment a build finishes. Publishing such an app copies that build output, not the source folder.

The hosted bundle enables `app-preview` with `serveBuilds` and the preview origin `https://{name}.aeven.app`, the address a published site already answers on through pink's nginx. That nginx site sends the preview worker, page-script and entry paths, and every request carrying the `x-aeven-preview` credential header, to the Host, and serves the published copy otherwise. Cloudflare's free certificate already covers `*.aeven.app`, so the setup costs nothing.

## Alternatives considered

**Rented microVMs (E2B, Modal, Vercel Sandbox).** These give each app a real machine with live reload and any package, and that research recommends them once spend is possible. They cost money per preview hour, which the user ruled out; the preview seam stays the same, so a later microVM provider replaces the build step without changing the pane.

**A Host-queued build after each agent turn.** A build the Host starts at turn end hides a pipeline from the agent, which would learn of a failed build only in its next turn, and adds a second path into the jail beside the bash tool. The agent's own command already runs in the jail under the same limits, and agent work belongs in skills, not in Host pipelines.

**`npm install` per app through the egress proxy.** This works today, but each app costs hundreds of megabytes and tens of thousands of files of the account's quota and a minute of CPU, and `npm_config_ignore_scripts` breaks packages that need their install scripts. The shared template costs disk once for every account.

**Dev servers in the jail.** A dev server is a long-lived process of 150–300 MB per open preview, and the jail's network namespace is empty, so the Host would need a socket relay into each jail for HTTP and live reload. On one 4-vCPU machine shared by every account, idle dev servers would compete with the API and with other accounts' commands.

**In-browser runtimes (WebContainers, esbuild-wasm).** WebContainers need a commercial licence for a product like Æven and work best in Chromium, while the agent runs on the server and would have to drive a browser it does not own. An esbuild-wasm bundler with packages from a CDN is not Vite, so apps would differ between desktop and web.

**A long-lived build worker.** A process that keeps Vite loaded would skip the 0.24 s each build spends starting Node and Vite. Per account it holds about 150 MB while idle; shared by all accounts it would run each project's configuration, which the agent can edit, outside that account's jail.

## Acceptance criteria

- On a hosted Host, a conversation asked for a small TanStack Router app runs `aeven-new-app` and `aeven-build` in its jail with no network request for packages, and the Files pane shows the built app with its routes in the path pill.
- After a change and a rebuild in a later turn, the pane shows the new build when the build finishes, without a manual reload.
- A build error appears in the agent's bash output in the turn that ran the build.
- `npm install <package>`, `npm ci` and `pnpm add` in such an app fail with the guard's message, and the app keeps its link to the template.
- Publishing the app serves the build output at `https://<name>.aeven.app`, and a visitor without the preview credential sees the published copy, not the live preview.
- The desktop composition still previews the same app through its dev server.
- On pink, one build of the template's starting app takes at most 0.5 s of CPU and 250 MB of memory, and a page of it loads the prebuilt packages from `vendor.aeven.app`.

## Risks

**Template packages only.** An app cannot use a package outside the template until a new template version adds it, so the first set has to cover common apps. Requests for missing packages show which to add.

**Frontend only.** A built app has no server of its own; an app that needs a backend waits for the backend direction in [artifact sharing and apps](2026-11-24-artifacts-sharing-and-apps.md).

**No live reload.** The preview changes once per build, not per keystroke; for an agent editing several files per turn, this is the moment the user looks anyway.

**Shared kernel.** Builds run untrusted generated code in the jail, which shares pink's kernel with the API and the database, as every jailed command already does. No install scripts run in the jail, which removes the largest source of arbitrary code in an app's dependency tree.

**CPU contention.** A build uses about 0.3 s of CPU, so pink's four cores finish about a dozen builds a second. The account cgroup caps one account at two cores and the jail's combined group keeps the Host's share, so many builds at once slow each other instead of the Host.

**Edge caching.** Cloudflare's cache key does not include the credential header, so a cached preview response could reach a visitor. Preview responses carry `Cache-Control: no-store`, and no cache rule may cover `*.aeven.app` HTML.

**The owner's own visit.** The preview worker stays registered on the owner's browser for `<name>.aeven.app`, so the owner opening their published address sees the live preview, not the published copy.

**Production React in previews.** The prebuilt packages are production builds, so a React error in a preview shows React's short error code, not the development message.

**The `vendor` name.** `vendor.aeven.app` sits among the site names, so `vendor` is a reserved name that no site can take or be renamed to.
