# Agent Note: a device's record of the files it holds is written in one order

Status: implemented

English | [中文](2026-12-28-present-records-are-written-in-one-order.zh.md)

## Problem

On 2026-12-28 the hosted Host's main thread stood at 98% for as long as one desktop of a shared project ran beside it. `artifact-previews` wrote each device's `present/<device>.json` with the files in the order the scan listed them, and a shared project's files are listed in the order of the member the scan ran as. The same files in another order rewrote the record. File sync carried it to the other device, whose `artifact-previews/present` listener scanned every member of the project again and rewrote its own record in turn. The two devices answered each other every 30 seconds without end; stopping the desktop brought the Host to 1% within 40 seconds.

## Decision

`publishPresent` sorts a record's files by Session id, then path, by UTF-16 code units, before it compares the record with the one last written. One set of files gives one record on every device and for every member, so a scan that finds nothing new writes nothing and no other device scans.

## Alternatives considered

- Comparing records as sets at the reader: every reader would parse each arriving record, and the writer would still rewrite its file and have file sync carry it.
- A pause between scans that another device's record starts: the exchange would continue at a slower pace.

## Consequences

A device's first scan after this change rewrites its record once in the new order, and each other device scans once for it. `route.spec.ts` "leaves its record alone when a later scan lists the same files in another order" fails on the unsorted writer.
