# Agent Note: A desktop crash names its cause

Status: implemented

English | [中文](2027-01-01-a-desktop-crash-names-its-cause.zh.md)

## Problem

When the desktop app's Host process crashed, its response pipe usually closed before its exit was reported. The first failure settles everything that waits, so the error read "avn desktop host response pipe ended" and the exit code and the Host's own error output were lost. The exit could also arrive before the last of that output, and a Host stopped by a signal was reported only as stopped.

## Decision

A closed response pipe ends the request pipe too. The Host reads that pipe with a blocking read, which keeps a process that is exiting from ending until the pipe closes. The failure then waits up to three seconds for the exit, which then reports first. The exit waits up to one second for the error output to end. The message names the exit code or the signal, followed by the error output. A Host that closes the pipe and keeps running is still reported as a closed pipe.

## Alternatives considered

- **Keep the first failure and log the exit separately.** Rejected: the window shows the first failure, and the log is not where a user looks.
- **Wait for the exit without a limit.** Rejected: a Host that keeps running, or a child process of it that holds the error output open, would leave every request waiting.

## Consequences

A crash is reported up to one second later when a process the Host started still holds its error output. A broken request pipe still reports at once, as before.
