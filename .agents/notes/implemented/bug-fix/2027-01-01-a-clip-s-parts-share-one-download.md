# Agent Note: The parts of a clip share one download

Status: implemented

English | [中文](2027-01-01-a-clip-s-parts-share-one-download.zh.md)

## Problem

A video player reads a film in parts. It jumps to the index when that is at the end of the file, and from fragment to fragment in a fragmented film. Aeven Web's service worker passed each such part on from the Host and fetched the whole film separately for its copy, so the parts a player read were sent twice. On chat.aeven.app a fragmented film of 23.5 MB was sent as 50.8 MB at its first play.

## Decision

While a film is not kept yet, every part is read from one download of it (`ClipDownload`, `apps/web/src/clip-download.ts`). It stores each received byte once. A reader that needs a byte nobody has moves the download to that place, unless a request is about to reach it. What was left out is fetched once no reader waits, also when the player has gone, and the whole body becomes the kept copy.

A film that may change is checked with its `ETag` when a player starts it while an older download is still going on, as a kept copy is. Each further request of a download must name the same version, so two versions are never mixed. A failed request ends the answers that wait for it. The next request goes on with the bytes that are here when the address is `immutable`, and starts anew otherwise.

Measured in Chromium with an 80 ms round trip and a 12 MB/s link, for a film of 63.3 MB that is started, moved ahead, moved back and closed:

| Film | Sent before | Sent now | Start before | Start now |
|---|---|---|---|---|
| Index first | 73.6 MB | 63.3 MB | 0.82 s | 0.83 s |
| Index last | 91.5 MB | 63.3 MB | 1.63 s | 1.00 s |
| Fragmented | 89.9 MB | 66.1 MB | 4.23 s | 3.61 s |

## Alternatives considered

**Keep the parts as they come and never complete the copy.** Nothing is sent twice, but a second visit would need the network for the rest of the film.

**Let each part wait for the one download from the start.** Nothing is sent twice, but a film with its index at the end could not start before its last byte arrived.

## Consequences

- A jump ends a request, and what was on its way at that moment is lost and sent again. In a fragmented film this is the remaining 2.8 MB above.
- A file above the entry limit, a compressed answer and an answer without a length are not shared; the Host answers each of their parts.
- `clip-download.spec.ts` counts the bytes a Host stand-in sends for each way of reading. It has no network buffers, so it does not show what a jump loses on a real connection.
