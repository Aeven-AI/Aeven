# Agent Note: A desktop app starts as a copy of an installed template

Status: implemented

English | [中文](2026-12-07-desktop-apps-copy-an-installed-template.zh.md)

## Problem

On the desktop the web-apps skill had the agent run `npm create vite@latest` and install, or `npx @tanstack/cli@latest create`, for every new app. Measured on 2026-12-07 on an M-series Mac with a full npm cache: `npm install` of a Vite react-ts app took 6.9 s for 28 packages (1.7 s with `--prefer-offline`), and creating a TanStack Start app took 14.5 s. An empty cache or a weak network adds a full download, and `@latest` asks the registry each time, so no app could start offline. Hosted Aeven Web already starts each app from one installed template with `aeven-new-app`.

## Decision

The web-apps skill ships `scripts/new-app.mjs` and two templates, `vite` (create-vite's react-ts) and `tanstack-start` (the TanStack CLI's default app, with `spa` prerendering to `index.html` already set). `node "$SKILL/scripts/new-app.mjs" <template> <folder>` makes the app.

- **Install once per template version.** The first run copies the template to `<Aeven home>/app-templates/<template>/<hash>` and runs `npm ci` from its committed lockfile, in a staging folder renamed into place when complete. The hash covers the template's files, so a template that changes installs anew and older versions are removed.
- **Copy, not link.** Each app is a copy with its own `node_modules`, made by `fs.cpSync` with `COPYFILE_FICLONE`: APFS, Btrfs and XFS clone the files; other file systems copy them. On the desktop the agent may add packages, which a link to the template's `node_modules`, as on hosted, would write into every app.
- **A fresh `package.json`.** A clone keeps its source's birth time, and the Created page lists an app only when its `package.json` was born after the Session began, so the command writes `package.json` and `package-lock.json` as new files, named after the folder.
- **Listed like other scaffolders.** The artifacts collector's scaffolder pattern names `new-app.mjs`.
- **Templates outside the repository's programs and documentation.** `.oxlintrc.json` ignores the templates and the bilingual pairing scope excludes them. Each template keeps its top-level dotfiles with `_` for the dot, as create-vite does, because a packed package loses `.gitignore` and oxlint would read the Vite template's `.oxlintrc.json` as a nested configuration of the repository.

Measured on the same Mac: a new Vite app takes 0.3 s and a TanStack Start app 1.45 s; macOS `cp -c` of the same folder takes 1.1 s.

## Alternatives considered

- **Install the templates when the Host starts.** Every desktop would download about 250 MB of packages whether or not its owner makes an app; the first app instead pays one install, which is what each app paid before.
- **A shell command on PATH, as on hosted.** `avn-shell-env` contributes only `AVN_*` variables, and Claude Code chats run their own `Bash`; a script in the skill's folder reaches both through `$SKILL`.
- **Shell out to `cp -c` or `cp --reflink`.** It saves about 0.3 s on macOS and needs a separate path per platform; Node's copy is one path everywhere.

## Consequences

- The templates' packages change only when someone regenerates a template and its lockfile in this repository, so apps stay on those versions until then.
- NTFS clones nothing, so a new app there copies about 90 MB (Vite) or 150 MB (TanStack Start) of files; that path is not measured.
- An app made with `new-app.mjs` while the npm registry is unreachable fails only when the template version is not yet installed and npm's cache lacks its packages.
