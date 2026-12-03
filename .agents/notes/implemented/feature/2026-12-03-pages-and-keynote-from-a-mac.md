# Agent Note: Pages and Keynote files from a Mac of the account

Status: implemented

English | [中文](2026-12-03-pages-and-keynote-from-a-mac.zh.md)

## Problem

The CV and slides skills deliver Pages and Keynote files only where those apps run. A CV or deck made in Aeven Cloud or on Windows ends with PDF, Word, and HTML, and the exporter prints `Pages file not made` or `Keynote file not made`. No open-source tool writes a valid `.pages` or `.key` file, so only a Mac with the app can make one.

## Decision

The owner chose on 2026-12-03 that the cloud asks a connected Mac. `@aeven/mac-export` carries requests and answers in the account's `mac-export` synced document; the page and the made file travel through the synced Aeven folder, identified by SHA-256 digest, so the Mac exports exactly the content the cloud sent and the cloud hands over exactly the file the Mac made. The model calls `export_on_mac` once after the export; the tool returns when the file is here or with a one-line reason.

- **Consent.** A Mac takes requests by default; Settings → General → Advanced on the Mac has a switch (`mac-export` `allowRequests`) that unlists it and refuses requests. The owner chose on by default.
- **No Mac.** The other files are delivered and the reply says in one line that the Pages or Keynote file needs the user's Mac with Æven running.
- **Scope.** Pages from the CV exporter and Keynote from the slides exporter. A request names a format and a page inside the Aeven folder; the Mac runs only the shipped exporter of that format, one request at a time.

This is a narrow exception to the [bot placement decision](2026-11-10-bot-placement.md), which keeps a run on one Host: a cloud turn here waits for a file made on a device, but no tool call, prompt, or command runs on the device.

## Alternatives considered

- **LibreOffice or another converter in the cloud.** Rejected: none writes Pages or Keynote files.
- **Run the whole turn on the Mac.** Rejected: the conversation would move off Aeven Cloud for one file and stop when the Mac sleeps.
- **A generic remote tool call to the device.** Rejected: it would let a cloud turn run arbitrary work on a device, which the bot placement decision keeps out of scope.

## Consequences

A cloud turn that asks for a Pages or Keynote file waits up to `answerMs` plus `arriveMs` for the Mac. The file arrives in the same folder as the page on every device through file sync. The [package README](../../../../packages/sync/mac-export/README.md#known-limitations-and-deferred-work) lists the remaining limits.

## Verification

With the desktop app running on a Mac with Pages, make a CV in Aeven Cloud: the turn's Created block lists the HTML, PDF, Word, and Pages files, and the Pages file opens on the Mac from the Aeven folder. With the switch off, the reply delivers three files and says why.
