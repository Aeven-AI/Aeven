# Agent Note: Header listings answer from memory

Status: implemented

English | [中文](2026-12-24-header-listings-answer-from-memory.zh.md)

## Problem

The hosted Web client's Session list arrived about 470 ms after it was asked for, of which about 200 ms was the network round trip and 8 to 20 ms the transfer. The Host spent the rest building the answer. Recordings of the live Host showed where: every listing of [`@aeven/session-persistence-jsonl`](../../../../packages/session/session-persistence-jsonl/README.md) read every session directory of every account, a directory read and up to two `stat` calls each, to learn whether a header it already held had changed. In a quiet 166 s that took 2.1 s of processor time, five times what building the rows took.

## Decision

`list()` and `listWithInheritedCuts()` return headers only, and a header changes only when its log or replica marker is replaced. After one complete listing those two answer from the headers in memory and read again only what can have changed: a project directory whose modification time moved, a session directory this backend wrote in, and a session directory that held no readable log. `listSnapshots()` reports each log's revision, which changes with every append, so it still reads every directory.

This backend's own writes are marked where they happen, so they never depend on a timestamp. A project directory's time is trusted only once it is three seconds old.

## Alternatives considered

**Keeping the built rows of the Session list in memory** was the first plan. It needs every source of a row's fields to announce its changes, and one missed source shows an outdated row; the directory reads were the larger cost and have one owner. **Watching the directories** adds a watch per directory on a store of thousands, which the hosted Host's earlier folder watches showed to be costly. **A setting that declares the Host the store's only writer** would skip even the project directory times, but a deployment that set it wrongly would miss sessions without any sign.

## Consequences

A header another process rewrites inside an existing session directory, such as a replica marker, is seen at the next complete listing instead of the next header listing. Sessions another process adds or removes are seen at once, through the project directory's time.
