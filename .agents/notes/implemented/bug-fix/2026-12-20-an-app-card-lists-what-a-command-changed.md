# Agent Note: An app card lists what a command changed

Status: implemented

English | [中文](2026-12-20-an-app-card-lists-what-a-command-changed.zh.md)

## Problem

A Turn changed four source files of a phone app with a Python here-document and declared only the app's icon and page as `output_files`. Its app card showed the icon and none of the code. Three steps lost the files. The command watch looked for apps only in the folders the command works in, and this one ran from the folder above the app. A command with declared outputs recorded those alone. The reader of older logs knew only redirections and `tee`, and the card dropped what it guessed from a command's text once a file was declared.

A review of [`app-preview`](../../../../packages/host/app-preview/README.md) and the Files pane found 38 more faults, such as a site opened through a name another account holds by now, two publishes of one site that removed each other's copy, and a stopped dev server whose start went on.

## Decision

The changes a Turn makes to an app's own code are always listed on its card. The command watch also takes the outermost app folder below the session workspace on the way to a path the command's text names, at most 64 folders for one command. Declared outputs and the app's changed sources are recorded side by side, the latter with `source: true`. Readers of a log without those records also take the destinations of `cp`, `mv` and `sed -i` and the files a Python or Node here-document writes, outside hidden folders and `node_modules`. Beside declared files the card keeps such a guess only where it is code of an app the Turn worked on.

In `app-preview` one rule covers each group of faults:

- A site opens only for the holder the account directory names, checked against this Host's record, and a withdrawn invitation also ends unused grants.
- Changes of one site's published copies run one after another, and a copy is written only after its credential check.
- A read the reader's closed request cut short, or one a size limit ended, never counts as an absent file.
- A stopped dev server, build download or document ends what it started and leaves what replaced it alone.
- An answer from Apple, Expo or the directory that is not JSON says nothing but its status.
- SQL is read as PostgreSQL reads it before a `delete` without `where` is refused.

## Alternatives considered

**Watching every app in the workspace** was rejected: each command would list folders it has nothing to do with.

**Listing every file a command's text seems to write** was rejected: scratch files and checks outside the app would appear as the Turn's work.

**Asking the model to declare source files** was rejected: what a command changed is known without it.

## Consequences

The fold of `turnDeliverables` has a new state version, so cards of earlier Turns are read again from their logs. A script that builds its paths while it runs is recognized only by the watch, so an older log of one still lists nothing. A background job records the files it made and not the app's changed sources.
