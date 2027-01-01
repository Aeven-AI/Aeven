# Agent Note: A change made as an app opens is followed

Status: implemented

English | [中文](2027-01-01-a-change-made-as-an-app-opens-is-followed.zh.md)

## Problem

An app shown from its last build follows its source and starts the dev server at the first change. The page's connection read the source twice: once to find the build current, and again as the baseline its watchers compare with. A file saved between the two reads was part of the baseline, so nothing followed it, and the page kept the old build until the next save.

Four specs also failed at random when the whole suite ran, each in a different run:

- `current-build.spec.ts` saved a file and set its time in two steps, which a busy computer reported as two changes. It also met the missed change above.
- `provider-lan.spec.ts` had the relay refuse updates before the two Hosts were linked. An update made before the link then never arrived, and every later one builds on it, so no wait was long enough.
- `session-sync.spec.ts` expected a second search for a requested attachment, although the device may publish the attachment with the changed conversation first.
- `workspace-files` `host.spec.ts` expected the deletion of a folder to be reported within two seconds. On macOS one run never received it; the cause in the platform was not established.

## Decision

`currentBuild` returns the stamp of the source it was found current for, and the page's first wait compares with that stamp. A source that differs has changed already. After a dev server that did not start, the wait still compares with the source as it is then: a start can write source files itself, and comparing with an earlier stamp would start it again and again.

The specs save a file in one step, wait for the link before the relay refuses, turn off the device's own scans where the request alone is under test, and repeat a deletion that was not reported.

## Alternatives considered

- **Longer waits alone.** Rejected: the missed change and the update that waits for an earlier one never arrive.
- **Fewer test workers.** Rejected as the fix: one run passed with five workers, but the missed change is a fault that users meet too.

## Consequences

A save at any moment after the page opens reaches the page. The folder-by-folder watch is unchanged: macOS and Windows use their own recursive watch.
