# Agent Note: Answers are kept until what they read changes

Status: implemented

English | [中文](2026-12-20-answers-are-kept-until-what-they-read-changes.zh.md)

## Problem

Opening an app on the desktop almost always started its dev server from nothing. The server stopped 15 seconds after its last reader left, and at once after a card picture was drawn from it. Each open also settled every site of the account and looked up the same project files several times.

File sync had the same cost elsewhere: a wait for another device's files asked Syncthing for every file ten times a second, and one change of an account's devices wrote every folder's configuration on its own. The search indexes compared every row with every other, one change by another process reloaded a whole store, and a lookup of an absent chat probed every project folder.

## Decision

A result stays in use while nothing it was computed from changed, and the code that changes the input is what ends it.

- A dev server without a reader stays for `devServerIdleMs`, 10 minutes in the desktop and web bundle, with at most `maxIdleDevServers` such servers, default 2. Servers only a card picture used stop first, then the least recently used. An idle server whose project's settings files changed is started anew, and opening an app starts its server before the page asks for it.
- An open settles the account's sites only when the site registry, the stored site files or the synchronized document changed since the last time.
- File sync keeps the answer that a file is missing until Syncthing reports an event about that folder, and for at most one second. Every file is read again before a wait ends. Configuration that did not change is not written again, and what changed is written in one request.
- An index finds a Session's documents by a table of its own, and a store reads only the records another process wrote.

## Alternatives considered

- **Keep every dev server until the app quits:** each Expo server holds some 700 MB.
- **Run a project's script without its package manager:** it saves at most 150 ms and changes how the script runs.
- **Trust silence from Syncthing without a limit:** one lost event would leave a wait standing until its timeout.

## Consequences

Two idle dev servers can hold about 1.5 GB for ten minutes. The hosted composition runs none. The artifact index moves to version 5 in place and keeps its documents; an earlier build rebuilds it.
