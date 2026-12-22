---
description: "Pages and Keynote files made on a Mac of the account for a conversation on another device, such as Aeven Cloud, and the export_on_mac tool."
kind: "package-reference"
---

# @aeven/mac-export

English | [中文](README.zh.md)

## Summary

The `ctx.macExport` service lets a device without Pages or Keynote, such as Aeven Cloud, have a Mac of the account make the Pages file of a CV page or the Keynote file of a deck page. The `@aeven/mac-export/tool` plugin gives the model the `export_on_mac` tool over it; the CV and slides skills call it when their exporter prints `Pages file not made` or `Keynote file not made`.

The account's `mac-export` synced document holds three maps. A Mac whose Host sets `exporter` lists itself in `exporters` with the formats whose app Spotlight finds, while this Mac's `mac-export` settings section allows requests (`allowRequests`, default true; Settings → Appearance → Advanced shows the switch on a Mac only). `make(owner, format, source, signal)` on another device picks a present desktop listed for the format, scans the page into file sync, and writes a request with the page's path inside the account's Aeven folder and its SHA-256 digest to `requests`. The asked Mac waits until that content arrives, runs the shipped skill's `scripts/export.mjs` on it with the Host's own runtime, and writes `done` with the made file's path and digest, or `failed` with the reason, to `results`. The requesting device waits until the file with that digest arrives beside the page, reports it as created when no file of that name was there before, and removes both entries whatever the outcome.

A Mac takes only requests addressed to it, one at a time, only for HTML pages inside the Aeven folder, and runs only the fixed exporter of the requested format; a request names no command or argument. A withdrawn request stops its export.

| Config | Default | Meaning |
|---|---|---|
| `exporter` | `false` | This device makes files for the account's other devices; takes effect on macOS only |
| `scripts` | the shipped `cv` and `slides` skills' `scripts/export.mjs` | The exporter script of `pages` and of `keynote` |
| `exportMs` | `300000` | Most milliseconds one export may take on the Mac, waiting for the page included |
| `answerMs` | `360000` | Most milliseconds a requesting device waits for the Mac's answer |
| `arriveMs` | `120000` | Most milliseconds a requesting device waits for the made file after the answer |

The desktop composition mounts the service with `exporter: true`; the hosted composition mounts it, and enables the tool in the aeven preset, when file sync runs (`AVN_SYNCTHING`).

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

### `export_on_mac` tool, where the aeven preset enables it

#### What the model sees

One tool with two required parameters: `file`, the CV or deck page as an absolute path or relative to the working directory, and `format`, `pages` or `keynote`. Each result is one line, with `<Mac>` the Mac's device name and `<App>` Pages or Keynote; a made file also joins the turn's created or edited files through `producedFiles`, as a declared bash output does.

##### Verbatim text for this field

```markdown
Make the Pages file of a CV page or the Keynote file of a deck page on the user's Mac, for when this environment cannot make it: the exporter printed "Pages file not made" or "Keynote file not made". The user's Mac with the Æven desktop app makes it from the page and it appears beside the page. Call it once per page, after the export made the other files, and hand over what it reports.
```

##### Verbatim results, in the order made, no Mac, failed, no answer, not arrived

```markdown
<Mac> made <path>. Hand it over with the other files.
No Mac of the user with <App> and the Æven desktop app is online, so no <App> file was made. Hand over the other files and say in one line that the <App> file needs their Mac with Æven running.
<Mac> made no <App> file: <reason>. Hand over the other files and tell the user why in one line.
<Mac> did not answer in time, so no <App> file was made. Hand over the other files and say the <App> file can be made later from their Mac.
<Mac> made the <App> file, but it has not arrived here yet; file sync brings it to the user's devices. Hand over the other files and say the <App> file follows in the same folder.
```

#### Token effect

About 120 tokens of tool definition on every request where the tool is enabled; one result line per call.

#### KV Cache effect

Prefix-stable: the definition does not change within a session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The turn waits for the Mac.** A request holds the tool call until the Mac answers and the file arrives, up to `answerMs` plus `arriveMs`; a Mac that is locked can make the Pages file but Keynote's export may wait for the user.
- **A request the requesting device abandons by crashing stays in the document.** The Mac's age check (`answerMs`) leaves it unanswered, but nothing removes it.
- **The app check runs once per Host start.** Installing Pages or Keynote while the desktop app runs takes effect at its next start.
- **No real-composition test yet.** The specs drive the service with a shared Yjs document and fake sync, folder, and file-sync services; a Loader-booted desktop and hosted pair is deferred.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The design and its exception to the no-hybrid bot decision are in the [Mac export Agent Note](../../../.agents/notes/implemented/feature/2026-12-03-pages-and-keynote-from-a-mac.md).

</details>

**Runtime invariant:** No runtime invariant companion is published because each request and its answer are written by one device each and removed by the requester; no two observations of the same value can diverge.
