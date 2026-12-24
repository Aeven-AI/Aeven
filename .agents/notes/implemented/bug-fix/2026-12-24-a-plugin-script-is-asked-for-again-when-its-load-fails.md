# Agent Note: A plugin script is asked for again when its load fails

Status: implemented

English | [中文](2026-12-24-a-plugin-script-is-asked-for-again-when-its-load-fails.zh.md)

## Problem

On 2026-12-24 a reader on a roaming phone connection got "Failed to load plugins" on the hosted Web client, several loads in a row: `bundle script /plugins/??…&rev=905b3980b2cd failed to load`. The batch on the CDN was byte for byte the origin's, and other readers loaded it. `defaultLoadBundle` in `@aeven/client-modules` added one script element for each combo URL and rejected at its first `error` event, so one dropped request failed the whole boot. The report itself was cut off at the left of a narrow window, because its card was wider than the window and centered.

## Decision

`defaultLoadBundle` asks for a combo script again 0.3, 1 and 3 seconds after a failed load and rejects only after the fourth failure, with the same message. An `error` event means the script never arrived, so no bundle is evaluated twice. The boot page's failure card takes the window's width up to 512px and breaks long words.

## Alternatives considered

- **Leave the retry to the reader's reload.** A reload starts the whole boot again and loses the batches that did arrive when the browser did not keep them.
- **Retry without an end.** A batch the server really lacks would then never be reported.
- **Retry in the boot code instead of the loader.** Lazy imports after boot use the same hook and would stay without it.

## Consequences

A batch that is really missing is reported 4.3 seconds later than before. A transport that passes its own `loadBundle` keeps its own behavior.
