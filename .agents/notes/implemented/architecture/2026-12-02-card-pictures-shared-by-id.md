# Agent Note: Card pictures have one id on every device and are shared

Status: implemented

English | [中文](2026-12-02-card-pictures-shared-by-id.zh.md)

## Problem

The Created page on Aeven Web was slow and incomplete beside the desktop app. Measured on 2026-12-02 for one account: the web Host listed 301 files from 101 conversations where the desktop listed 861 from 240, because a file was listed only when it or a stored copy was on that Host. The `artifacts/list` call took 4 to 8 seconds on both, since every call scanned about 1500 Sessions and checked every file, and the scan held the event loop, so card pictures already drawn waited 1 to 8 seconds behind it. A Markdown card took 1.3 seconds to draw, because the screenshot waited for network idle and for scripts to settle on a page that loads and runs nothing. Each Host drew every picture itself under a key made of its own filesystem token, 13 of 72 web cards had no picture, a drawing that threw was recorded as "no picture" for that version for good, and a page importing from `node_modules`, which file sync leaves out, drew blank on the web Host.

## Decision

A card picture has an id every device of the account computes alike: a SHA-256 over the renderer version, kind and picture settings, and for a file its Session id, logged path, modification time in seconds and size, which file sync carries unchanged, or for a stored copy its content address. `@aeven/host-artifact-previews` keeps pictures under that id in `<cacheDir>/shared/<account>/` and shares the folder through `fileSync` where it runs, so a picture is drawn once per account. "No picture" markers stay outside the shared folder, and a drawing that throws is retried after a restart instead of being recorded. A `by-file` pointer names the picture last stored for each Session and path, which answers for a file that is absent or draws blank here.

The plugin provides `artifactThumbs`. `@aeven/host-artifacts` puts each file's picture id in `Artifact.thumb`, lists a file another device may hold whether or not that device is reachable, and asking for an id queues the drawing in the background, so pictures reach the other devices without a reader opening each card. The client addresses a picture by its id, which the route answers from the stored pictures before it looks at the Session or the file, with an immutable cache header, and it no longer asks for the renderers' revision before the list. An Office or iWork file uses the picture of the PDF exported beside it.

`list` answers a first-page call from the last complete answer kept in memory, scans again behind it in batches that yield the event loop, and announces each changed Session with `artifacts/change`. Markdown and text pages are shot as soon as they are laid out, which measured 0.15 seconds, and lose their YAML front matter. A search the address names shows the page's own name and title matches until the Host answers, and asks without the typing pause. A search in progress dims the cards and shows its loader over them, not in the search field.

Where a deployment names them, poppler's `pdftocairo` draws PDF pages, measured at 0.5 seconds against 1.4 for pdf.js, and LibreOffice turns an Office file with no PDF beside it into one. The hosted Host runs both in a bubblewrap jail with no network that sees `/usr`, the fonts and its scratch directory; the desktop bundle uses `pdftocairo` when it is on the PATH.

## Alternatives considered

**Pictures in the Aeven folder.** The folder already syncs, but it is the user's own folder of deliverables, and the pictures are derived data that belongs in the profile.

**A content hash as the id.** It is exact but costs a read of every file on every list. Modification time and size are already in the stat the list makes, and file sync preserves both.

**Rendering Markdown cards in the client.** It removes the browser for text, but changes how the cards look and needs a second transport for the text of files that are not on the Host. Shooting the page without waits removes most of the cost with no visible change.

**Recording a failed drawing for good.** It bounds the cost of a file that always fails, but one timeout then hides a picture until the file changes. A per-run memory bounds the cost to one attempt per Host start.

## Consequences

- Every picture is drawn once more after this change, because the ids are new; the earlier cache files under `cacheDir` are no longer read.
- Every account a Host stores is scanned in the background every 30 minutes on the hosted Host and the desktop, so a device's pictures and present files reach the others without anyone opening the page there; the scans run one account at a time, read only changed logs, and draw behind readers' own requests.
- A home-relative path in a log is made absolute against the home of the device that wrote the Session, not the reading device's, which had given the hosted Host paths under its own home that matched no file.
- Each device records the files it holds in the shared folder, each as its list showed it, and the others list exactly those, even where their copy of a log lags, so a file deleted on the device that held it leaves every list once that device scans again. Until a device has recorded its files, the others list every file the logs name outside their own home and Aeven folders.
- A Markdown or text file not on a Host is drawn from the text its Session's log records, so Aeven Web shows those cards with every desktop offline; a PDF or Office file not on the Host and without a stored copy shows its kind's glyph.
- A page's missing npm packages load from jsDelivr at the lockfile's version, and WebGL draws on the GPU where there is one.
- A video's card is one of its frames, taken by ffmpeg, and a Motion film's card is a screenshot of its stored film, so the cards no longer load whole clips and films; a card plays the clip or film only when no picture is drawn. A film fetch is shared by every card showing it and no single card cancels it.
- Two devices with the same home folder path treat each other's files outside the Aeven folder as their own and leave them out when absent, as before.
- The first list call after a Host start still scans every Session.
- An Office or iWork file with neither a sibling PDF nor an embedded thumbnail has a picture only on a Host whose deployment names LibreOffice, which the desktop bundle does not.
