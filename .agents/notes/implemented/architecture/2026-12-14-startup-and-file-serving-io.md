# Agent Note: Startup, file serving, and streaming render do less work

Status: implemented

English | [中文](2026-12-14-startup-and-file-serving-io.zh.md)

## Problem

Desktop launch ran its Host advertise, browser-extension install, update residue checks, and seed-store shard work one step at a time and with synchronous file calls. Hosts read whole preview files and stored copies into memory before answering. Chat and Trajectory rebuilt every assistant row on each streamed token, and memory sync, artifact search, profile boot, and tool schemas repeated the same reads and serializations per call.

## Decision

Independent launch steps run together and file calls on those paths are asynchronous; the login-shell PATH is applied once, before the first release install or Host spawn. Preview files and stored copies stream from disk: preview files answer `Range` with `206` or `416`, and every response keeps its `Content-Length`, which iOS needs to play video. Assistant row visibility updates incrementally, and a Trajectory update that only advances the streamed reply keeps the last snapshot. Its request comparison names every request field through a type that fails to compile when a field is missing. Profile boot caches manifests and search paths per walk, tool schemas are frozen and their JSON cached, memory sync reuses prepared statements and skips unchanged rows, and artifact search looks up Sessions in batches.

## Alternatives considered

**Apply the login-shell PATH only when a Host spawns.** That overlaps the probe with the release install, but the install's build scripts then run without tools such as Homebrew's.

## Consequences

Specs pin `Content-Length` on stored copies, the read mark on a turn that arrives after the first render, and the Range answers of preview files. Code that mutates a tool's `parameters` after `defineTool` now throws.
