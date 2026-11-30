# Agent Note: Itemize relay traffic per account when it exceeds a threshold

Status: implemented

English | [中文](2026-11-28-relay-traffic-report.zh.md)

## Problem

On 28 November the hosted Host's relay connection for one account received 26.8 GB in an hour and 21.2 GB in the next, and about 1 GB in the first minute after each restart. Finding what it was took a debugger attached to the running Host, because nothing recorded which requests the bytes answered. The account's relay history is 3.8 GB, so the traffic was repeated reads, but neither the relay nor the Host logged which.

## Decision

`RelayConnection` counts the messages and bytes the relay sends, by label: the request type an answer belongs to, `stream.get <stream id>` for stream reads, and `frame` for pushed frames. `takeTraffic()` returns the counts and resets them. `@aeven/sync-yjs` reads them for each account's connection every `trafficReportMs` (default 10 minutes) and when the connection closes, and warns with the total and the five largest labels when the interval exceeds `trafficReportBytes` (default 100 MiB). `0` for `trafficReportMs` turns it off.

## Alternatives considered

- **Log every large answer.** Rejected: a catch-up after a long offline period reads many pages legitimately, and per-answer lines would bury the pattern a total shows.
- **Count on the relay.** Rejected for this change: the relay serves every account and has no notion of which conversation an opaque stream id is; the Host can match a stream id to its own conversations.

## Consequences

A Host that pulls more than the threshold in an interval names the requests and streams that took it, which is the evidence the next investigation needs; below the threshold nothing is logged. Counting adds one map update per relay message. `tests/relay-store.spec.ts` checks the labels and the reset against the fake relay.
