# Agent Note: Turns dropped from several offline claims are all asked again

Status: implemented

English | [中文](2026-11-28-offline-turns-across-several-claims-are-asked-again.zh.md)

## Problem

A randomized simulation of three devices, some offline or restarting, lost messages in 17 of 80 longer scenarios. Each lost message had been answered on a device without a connection. A device that goes offline and back, or restarts, makes several claims, but its record kept only the latest claim's start, and a fold forgot the record once the history held another claim even while the stored log still ran past it. When the log was then rewritten from an earlier position, the dropped turns looked like someone else's and none was asked again.

## Decision

The session record keeps the earliest start of the claims the history has not accepted, and keeps the record while the stored log runs past the accepted head. A rewrite uses that start.

## Alternatives considered

- **Ask again every prompt any rewrite drops.** Rejected: a stored log changed on disk after publication is rewritten too, and its turns are already in the history.
- **Keep every claim this device made.** Rejected: only the earliest unaccepted start decides what a rewrite asks again.

## Consequences

A conversation answered across several disconnections asks all of its dropped messages again. `tests/simulation.spec.ts` in `@aeven/session-sync` runs seeded scenarios of several devices and asserts that every message ends in the history once or is reported, and that the devices agree; four of its seeds lose messages without this change. It drives typed messages only, not edits, Stops, renames, or commands.
