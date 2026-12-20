# Agent Note: The executor stops within the shutdown window

Status: implemented

English | [中文](2026-12-20-executor-stops-within-the-shutdown-window.zh.md)

## Problem

Every restart of the hosted Host ended with `shutdown: the application did not finish disposing within 5000 ms; exiting; still stopping: ExecutorSubprocessRuntime`, after which systemd killed the helper and its idle launchers. Disposal of [`@aeven/subprocess-executor`](../../../../packages/subprocess/subprocess-executor/README.md) ended the helper only by closing its channel. Node delays that close while a message is arriving and then waits for the next one, and the helper hands launchers over in several messages, so on a real stop the close often never took effect. The helper kept running and refilled its pool, and because only the helper's reports or its end settle a command, the runtime waited for commands whose processes had already ended. A second fault hid behind the first: a helper that wrote to a Host that had just left crashed on an unhandled `write EPIPE`.

## Decision

`Executor.close` sends the helper `SIGTERM`, on which the helper kills its idle launchers and exits, and kills it when it is still there after one second. The channel is closed as well, but nothing depends on it. The Host holds a reference to the closing helper, and to the poll for a command's process group, so it stays up until every command is settled. A send the helper cannot deliver ends the helper the way the disconnection would.

## Alternatives considered

**Raising the shutdown limit** was rejected: the wait had no end, so any limit would be reached. **Settling running commands without waiting for the helper** was rejected: the helper would still outlive the Host with its launchers.

## Consequences

Disposal takes as long as the commands take to end: milliseconds with commands that obey `SIGTERM`, and their grace period with one that does not. A command started within the last moments before disposal may be killed with the idle launchers instead of receiving its grace period.
