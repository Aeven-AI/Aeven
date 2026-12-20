# Agent Note: A stopped Host leaves

Status: implemented

English | [中文](2026-12-20-a-stopped-host-leaves.zh.md)

## Problem

A Host whose preview browser had been open for some fifteen seconds disposed every plugin on a stop signal and then stayed up without end. An installed Chrome starts Google's updater after that time. The updater outlives Chrome and inherits its output pipes, which the Host was still reading, and an open pipe keeps a Node process running. The five-second limit did not apply, because it was lifted as soon as disposal finished. Disposal also did not wait for the browser to close, and Puppeteer's own signal handlers killed it at once, or ended the Host without any disposal on `SIGINT`. A browser still starting when the Host stopped held disposal up until it had started, and ending it then is not enough by itself: Puppeteer's `launch` may never settle when its browser ends meanwhile, and `newPage` waits 30 seconds for a tab that cannot come, with a timer that keeps the process running.

A program that ignores its stop request is killed after the grace period of the plugin that started it. Several of these periods were five seconds, as long as the limit of the whole Host, so one slow program ended the Host by force. The WhatsApp daemon was always slow: it waited up to five seconds for open requests, and an MCP client keeps an event stream open for as long as it is connected.

A plugin can also finish its disposal while work it started still waits. Session sync waited up to 30 seconds for another device to publish an attachment, and the timer of that wait kept the disposed process running.

## Decision

[`PreviewBrowser`](../../../../packages/host/artifact-previews/README.md) and the Motion audit release the browser's pipes once it has ended and turn off Puppeteer's signal handlers; disposal waits for the browser to close and ends one that is still starting. Both stop waiting for the browser's work once it is ended (`untilEnded`) and open tabs through Puppeteer's `waitForTarget`, which takes an abort signal (`openTab`), both exported by `@aeven/motion-hyperframes/browser`. A screenshot that goes on for a moment after the stop starts no folder server, which nothing would close. The updater itself is left alone: it belongs to the installed Chrome. After a signal, the [CLI's shutdown limit](../../../../apps/cli/reference/README.md) stays in force until the process is gone. It does not keep the process up itself, and when it is reached it names the kinds of handles still open before the forced exit.

The grace period of every program the shipped profiles start is at most three seconds, which leaves two for the rest of the disposal; `apps/cli/tests/process-shutdown.spec.ts` compares them with the limit. The WhatsApp and Telegram daemons give open requests one second and then close the connections. The WhatsApp change is a local modification of the vendored `internal/daemon/server.go`, and an update from upstream has to keep it.

The waits of a session mirror end with the mirror. Once the application is disposed after a signal and timers are all that keeps the process running, it ends after one second: no plugin is left that a timer could serve. This bounds every timer a plugin or a dependency forgets, and a line on stderr says so.

## Alternatives considered

**Exiting as soon as disposal ends** was rejected: native addons finish their cleanup during a natural exit. **Only releasing these pipes** was rejected: any plugin or dependency can leave a handle open, and a supervisor then waits for its own, much longer limit. **Raising the five-second limit** was rejected: every restart with one slow program would take longer.

## Consequences

A normal stop is unchanged. A run that completes without a signal still waits for its open handles, so its output is written in full.
