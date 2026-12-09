# Agent Note: A site's owner manages it from any device through the kept copy

Status: implemented

English | [中文](2026-12-09-sites-managed-from-kept-copies.zh.md)

## Problem

A page made in a desktop conversation opens on Aeven Web from the copy the desktop kept (`copiesDir`), and its publish dialog showed the desktop's site as published. Unpublish, rename and invitations answered `404`: the open route looked the page up as the caller and found the kept copy, while those routes looked it up without the caller, which reaches only folders the hosted Host holds. Update and the stage route's change check failed the same way, because a publish read the folder from the workspace file service only.

## Decision

Every route that checks the caller may open a page passes the caller's id to `opens`, as the open route does, so the kept copy counts on each. Unpublish settles the account's sites (`syncSites`) before it reads the record, so a Host that has not opened the page since a restart unpublishes the desktop's site instead of answering that nothing is published.

A publish reads a `PublishSource`: the folder this Host holds, or the kept copy's files. Listed files carry a reader of their bytes in place of an `FsTarget`, so `sendFolder`, `stage` and `publishLive` send either source. When the workspace file service does not hold the folder, `publishKept` and `stageKept` read `PageCopies.files` and publish to the account directory under the site the desktop recorded. A kept copy is not in the owner's synced Aeven folder, so the directory takes none of its files there and every missing file is uploaded. A folder whose kept `package.json` names a dev project is refused with `422`, because its publish needs a build the copy lacks.

## Alternatives considered

**Forward the routes to the desktop.** The desktop may be off, and the kept copy already holds the files the publish sends.

**Write the kept copy into a folder and publish that folder.** It duplicates the bytes the copy already stores by hash, and the folder would need cleanup.

## Consequences

- A page published from its copy is the folder as the desktop last kept it; a change the desktop has not kept yet is not in it.
- A kept file whose bytes have yet to arrive makes the publish fail, and a later one succeeds once file sync delivers them.
- [A publish forwarded to the holding desktop](2026-12-09-publish-forwarded-to-the-holding-desktop.md) replaces the `422` for projects and keeps the copy current.
