# Agent Note: The Preview Leaves an App's Links to Its Entry Page to Its Router

Status: implemented

English | [中文](2026-12-08-preview-leaves-an-apps-entry-links-to-its-router.zh.md)

## Problem

In the Files pane, a built app stopped navigating after its router moved off the entry page. On Zenwax, Treatments (`/#treatments`) did nothing once the reader had opened Prices (`/prices`). The page script that `app-preview` adds to every framed page compared a link's page with `location.pathname`, which the app's router had changed to `/prices`. `/#treatments` names `/index.html`, so the script took it for another page, cancelled the click before the app's router saw it, and asked the pane to open `index.html`, the file already open.

## Decision

- The page script reads the page shown once, when the document loads: the file its address names, or `/index.html` for an address that names no page file, which a built app's index page answers.
- A link to that page, by its file or its folder's address, stays the page's own: the browser scrolls it, or the app's router follows it. A link to any other HTML page of the site still goes to the pane.

## Alternatives considered

**Ask the pane which file it opened.** The pane knows the file, but the click has to be decided synchronously in the frame; a message round trip would arrive after the router.

**Let every link through while the address names no page file.** A built app's link to a real second page, such as `/about.html`, would then load inside the frame without the pane opening that file.

## Consequences

- `tests/page-script.spec.ts` covers a router that moved before the click and a document loaded at an app route.
- A plain site that changes its address with the History API to another `.html` page compares links with the file it loaded, not the address it moved to.
