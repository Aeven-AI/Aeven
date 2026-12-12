# Agent Note: Copies and transfers of apps

Status: implemented

English | [中文](2026-12-12-copies-and-transfers-of-apps.zh.md)

## Problem

A copy of a project removed the database lines from each app's `.env` but carried the app's `dist/`, whose build holds the sender's database address and key, so the copy's preview read and wrote the sender's database until someone rebuilt it. The bundle left out `node_modules`, so on a hosted Host the received app had no link to the shared app template, and `aeven-build` refused it. The bundle also carried the sender's `.aeven-workspace` marker and Syncthing's files. A transfer of a workspace linked to a shared project was offered in the menu, then refused by the Aeven API for a member, and for the owner moved the apps away from the members and put the shared folder in the Trash.

## Decision

A copy leaves out the `dist` folder beside every `.env` that loses its database lines; a transfer does the same for an app on another account's database and keeps the build of an app it moves. The web-apps skill's copy steps run `aeven-build` once the new `.env` is written. The bundle never carries `.aeven-workspace`, and the default `excludes` name `.stfolder`, `.stversions` and `.stignore`.

`aeven-build` links a folder with a `package.json` and no `node_modules` to the newest installed template version whose `project/package.json` declares exactly the same `dependencies` and `devDependencies`, so the build uses the packages and import map the app was made with. Any other app is refused with a message that names Æven Desktop.

A transfer of a workspace linked to a shared project is refused with `not-allowed`, and the workspace menu hides Transfer there; Send a copy stays.

## Alternatives considered

**Leave every build folder out of every copy.** An app without a database has no address in its build, and its copy would show nothing until rebuilt.

**Link the template version `current` names.** An app made from an older version declares other packages, and a build against newer ones can fail or change the page.

**Let the owner transfer a shared project.** The members would lose the folder and the apps they work on without being asked.

## Consequences

- A received copy shows no preview until its first build.
- An app whose packages match no installed template version still builds only in Æven Desktop.
