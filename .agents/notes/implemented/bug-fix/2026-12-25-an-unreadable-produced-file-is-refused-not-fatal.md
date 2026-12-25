# Agent Note: An unreadable produced file is refused, not fatal

Status: implemented

English | [中文](2026-12-25-an-unreadable-produced-file-is-refused-not-fatal.zh.md)

## Problem

The hosted Host exited by itself several times within twenty minutes, each time stopping every running turn. Its log ended with `Unhandled 'error' event` and `EACCES: permission denied, open '/etc/usermin/miniserv.pem'` on a `ReadStream`.

`saveProducedFileObjects` in `packages/attachment/attachment-local/src/files.ts` passed `createReadStream(path)` to `publishStream`, which prepares its staging file before it reads the stream. A stream that opens the path itself emits `error` when the open fails; with no reader attached yet, Node throws it as an uncaught exception. `stat` succeeds on a file the process may not read, so the size check did not stop it. The artifacts Host calls this for each file a conversation shows, and tries a file again after every restart, so the exit repeated.

## Decision

`saveProducedFileObjects` opens the file with `open(path, 'r')` inside its `try` and streams from that handle, closing it afterwards. A failed open now rejects with `ATTACHMENT_WRITE_FAILED`, which the artifacts Host already treats as a file that keeps no copy.

## Alternatives considered

- **Attach an `error` listener to the stream.** Rejected: the failure would still need to reach the caller by a second path beside the iteration that already reports read errors.
- **Check access with `access(path, R_OK)` first.** Rejected: the file can change between the check and the open; opening is the check.

## Consequences

A file the Host process may not read keeps no stored copy and the conversation continues. [Confined reads bind the artifacts Host](2026-12-25-confined-reads-bind-the-artifacts-host.md) stops the artifacts Host from resolving such a path at all on a Host that confines reads.
