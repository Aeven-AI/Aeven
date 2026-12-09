# Agent Note: Pages Open Without the Desktop That Made Them

Status: implemented

English | [中文](2026-12-08-pages-open-without-the-desktop-that-made-them.zh.md)

## Problem

On 2026-12-07 the owner opened the apps on chat.aeven.io's Created page with the desktop off. Six of 36 did not open and one hung. The cloud Host answers a preview from its own disk and has no request channel to a desktop, so a page opens there only when a sync carried its files. Three gaps left files behind. A page in a Git work tree with no remote, such as `workspace/3d/water-world`, travels only inside work-state checkpoints the cloud fetches from the desktop while it is online. File sync leaves out `node_modules`, so `vase-reassembly`, whose import map names `./node_modules/three/…`, answered `404` for both modules and stayed on its loading screen. A stored copy as `host-artifacts` keeps for documents is refused for a page, because one file lacks the folder it loads from. The same page also showed as published on the desktop (`lens-amateur-hope`) and unpublished on the web (`adapt-brass-add`): each Host made its own site, with its own identifier and name, for the folder.

## Decision

`host-app-preview` keeps a copy of a page's folder for the account's other devices and serves from it where the folder is absent. A Host with `keepCopies` stores what a preview loads: the folder's files, and the `leftOutFolders` files its pages, scripts and stylesheets reference, listed by the code a publish already uses. Bytes are stored once under their sha256 and a list maps folder places to hashes, so no stored name can match a file sync ignore rule. `fileSync` shares one folder per account. The copy is taken when the page is opened on that Host and when `host-artifacts` finds the page there during a Created scan, which covers pages made before this change. The site server reads the copy only for a path the workspace file service does not find, so a synced folder still serves its own, newer files.

The same shared folder carries each folder's site record. A Host settles its sites with the stored ones when the account's app loads and before a page opens: one identifier, name and published state per folder on every device. The later change wins between records of one site; between two sites for one folder the published one wins, else the older.

## Alternatives considered

**Ask the desktop on demand.** It fails while the desktop is off, which is the reported case.

**Store the files as attachments named by a session event.** Session sync would carry them, but it needs a new `SessionEventMap` member, changes both SDK projections, and claims a conversation another device wrote in order to append to it.

**Sync `node_modules`.** It is tens of thousands of files per project for the few a page loads.

**Keep the site in the Aeven API's directory by conversation and folder.** It needs an API change and a migration of every claimed name; the shared record reaches the same state with the sync the copies already use.

## Consequences

A page's folder is stored a second time on the desktop and on the cloud, within the publish caps. Old bytes are not pruned. A site name a Host made for a folder another device had published is given up. A page whose folder only another device holds publishes from that device.

## Verification

`site.spec.ts` covers a page whose folder never reached the Host, a folder present without its `node_modules`, another account's copy, a changed page, and the site cases: adopted when absent, replaced when unpublished, later change wins, own published site kept. `list.spec.ts` covers the Created scan naming each page here.

## The frame's grant and the Preview button

A preview frame's entry document asks the app for a grant and the app answers with the Host's reply. `FilesPane` dropped that reply when its listener effect ended while the Host had yet to answer, which the Host's answer itself causes for a published page, so the frame waited for good; the entry document also counted every load as an attempt, so two such waits made each later load in that window answer `unsupported`. The app now answers a frame for as long as the frame is on the page, the entry document asks again every two seconds, and only a load that received a grant counts as an attempt. `canPreviewFile` asks the Host whether it serves the page when the file itself is not on this Host, so Preview frames a page served from a kept copy; before, it downloaded a file that does not exist. `files-pane.client.spec.tsx`, `open-with.client.spec.ts` and `entry-document.spec.ts` cover the three.
