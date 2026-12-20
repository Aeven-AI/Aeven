# Agent Note: A stopped Host leaves

Status: implemented

English | [中文](2026-12-20-a-stopped-host-leaves.zh.md)

## Problem

A Host whose preview browser had been open for some fifteen seconds disposed every plugin on a stop signal and then stayed up without end. An installed Chrome starts Google's updater after that time. The updater outlives Chrome and inherits its output pipes, which the Host was still reading, and an open pipe keeps a Node process running. The five-second limit did not apply, because it was lifted as soon as disposal finished. Disposal also did not wait for the browser to close, and Puppeteer's own signal handlers killed it at once, or ended the Host without any disposal on `SIGINT`.

## Decision

[`PreviewBrowser`](../../../../packages/host/artifact-previews/README.md) and the Motion audit release the browser's pipes once it has ended and turn off Puppeteer's signal handlers; disposal waits for the browser to close. The updater itself is left alone: it belongs to the installed Chrome. After a signal, the [CLI's shutdown limit](../../../../apps/cli/reference/README.md) stays in force until the process is gone. It does not keep the process up itself, and when it is reached it names the kinds of handles still open before the forced exit.

## Alternatives considered

**Exiting as soon as disposal ends** was rejected: native addons finish their cleanup during a natural exit. **Only releasing these pipes** was rejected: any plugin or dependency can leave a handle open, and a supervisor then waits for its own, much longer limit.

## Consequences

A normal stop is unchanged. A run that completes without a signal still waits for its open handles, so its output is written in full.
