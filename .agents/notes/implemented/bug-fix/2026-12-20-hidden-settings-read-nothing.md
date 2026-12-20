# Agent Note: Hidden settings read nothing

Status: implemented

English | [中文](2026-12-20-hidden-settings-read-nothing.zh.md)

## Problem

A conversation open on a second device followed the agent's work slowly. The settings panel and every section stay mounted once the panel was opened, so that opening it again shows the data at once, and each section kept answering change reports while nobody saw it. `sync/status` is reported several times a second while a device sends or receives, and the rows in Account → Security read the status for each report. `skills/change` is reported whenever an agent or subagent mounts its skill providers, and the Skills, Connectors, and All connectors pages read the 86 KB account list for it. One phone made up to 185 status reads and 12 list reads a minute beside the conversation's own events.

Two faults were found beside it. The to-do reminder for settled background work never ran: [`tool-todo`](../../../../packages/todo/tool-todo/README.md) read `agents` on a scope that waits for `jobs` alone, which throws, so plans stayed behind the work. An Android app made in the cloud kept the first link scheme of `app.json`, while sign-in returns to the one that starts with `aeven-`, so a person who signed in stayed in the browser.

## Decision

The shell passes each `settings.section` a `shown` prop, true only for the open section of an open panel, and Account hands it on to `account.security`. Sections subscribe through `useChangesWhileShown`: reports that arrive while a section is hidden are answered together, once, when it shows. The data it read stays on screen meanwhile. A passkey step that runs keeps its view reading, because its end brings the app forward wherever the reader went. The rows in Account → Security read at most twice a second, as the Sync page does.

`tool-todo` reads the optional agent registry with `ctx.get`, as `tool-jobs` does. `make-android-app.mjs` takes the scheme that starts with `aeven-`, then the first usable one, then the app's identifier.

## Alternatives considered

**Unmounting the sections with the panel** was rejected: opening settings would show loading states and lose the scroll position, search text, and expanded rows.

**Reporting `sync/status` and `skills/change` less often at the Host** was rejected as the fix: open pages need the reports, and a hidden page would still read for each one left.

**Two link schemes in an installed app** was rejected for now: the app built before holds a place for one, and nothing opens an installed app by its own scheme.

## Consequences

The Models and Plugins pages keep reading while hidden: their stores serve other surfaces too, and what they follow, a changed setting, credential, or provider, is rare. The passkey popup is always present and reads the status at most every two seconds.
