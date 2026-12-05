# Agent Note: A TanStack Start app opens, lists and publishes by its folder's page

Status: implemented

English | [中文](2026-12-05-tanstack-start-apps-open-by-folder-page.zh.md)

## Problem

A TanStack Start project has no `index.html`: its document is a React component the server renders. The Created card, its picture, the Files pane, the `sidebar_files` tool and a publish all address an app by a page file, and each refused a path with no file behind it. The preview's dev server already ran such a project, but nothing could ask it to.

Measured on 2026-12-05 with the `start-basic` example (Vite 8.4, `@tanstack/react-start` 1.170): `vite dev --port <port> --strictPort --host 127.0.0.1` answers `/` with the rendered document and `/index.html` with `404`. A default build writes `.output/` with Nitro, or `dist/client` and `dist/server` without it, and no HTML file. With `spa: { enabled: true, prerender: { outputPath: '/index.html' } }` the build writes `dist/client/index.html`, or `.output/public/index.html` with Nitro, both of which `BUILD_OUTPUTS` already names.

## Decision

An app with no page file keeps the address every other app has: `<folder>/index.html`. That path stands for the folder's address, which the preview already opens as `/`.

- **`app-preview`** accepts a missing `index.html` whose folder is a project it runs, in the open, open-in, stage, publish and unpublish routes. Any other missing page still answers `404`.
- **`artifacts`** lists a candidate app page with no file while `appProjects.projectAt` recognizes its folder and the `package.json` was written after the Session began; the card's version is that of `package.json`. The scaffolder pattern also names a package's `create` command run directly, such as `npx @tanstack/cli@latest create`.
- **`artifact-previews`** draws such a page as the app, with `package.json` in the page's place in the picture id.
- **`workspace-files`** lets `sidebar_files` open a missing `index.html` whose folder holds a `package.json`; the pane's preview request decides whether that folder is an app.
- **`ui-sidebar-files`** keeps the page view and hides the source toggle when the file read fails and the preview site answers as an app.
- **The web-apps skill** names the scaffold command, the path to open, and the SPA setting a publish needs.

## Alternatives considered

- **Address the app by its `package.json` or its folder.** Every consumer keys on an HTML page: the kind table, the card link, the picture renderer, the pane's viewer and the site registry's folder. A second address form would touch each of them and the stored site records.
- **Write an `index.html` into the project.** Vite treats a root `index.html` as an entry, which changes what the project builds.
- **Run a published Start app's server.** The API serves published sites as static files; a per-site Node runtime is a hosting product of its own.

## Consequences

A Start app that renders only on the server previews and lists but cannot be published until it builds a static `index.html`. `sidebar_files` opens a tab for the missing `index.html` of any folder with a `package.json`; where that folder is no project the preview runs, the tab shows the file as not found. The project picture path has no unit spec, because it needs a browser and a dev server.
