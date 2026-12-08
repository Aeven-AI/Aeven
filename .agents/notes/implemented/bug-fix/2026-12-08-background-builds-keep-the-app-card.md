# Agent Note: Background Builds Keep the App Card

Status: implemented

English | [中文](2026-12-08-background-builds-keep-the-app-card.zh.md)

## Problem

A Turn that changed a web app's sources and rebuilt it showed the app card (name, Details, Preview) only when `bash` ran the build in the foreground. `tool-bash` reads its output watch and app-build watch after a foreground command and records the built app's page as `producedFiles`; a command started with `run_in_background: true`, or one handed to a job after `detachAfterMs`, returned a job id and recorded nothing. The bash system prompt asks for builds in the background, so a model that follows it, such as the one a user switched to mid-conversation on 2026-12-08, lost the card on every change after the switch.

## Decision

A background or detached `bash` command takes the same watch before it starts, and its job reads it when the process exits. The files go on the job's outcome as `JobOutcome.producedFiles`, which `avn-jobs-local` hands out once with the first read after settlement, beside `result`. `avn-tool-jobs` passes them on with the read that delivers the output: the `job_output` result records them as `producedFiles` metadata, which the client `deliverables` Definition, the `turnDeliverables` projection, and the Created list already read; an inline completion notice records them on its `tool-jobs` source, and `noticeOutputs` in `@aeven/session-turn-outline` reads them there for the Turn the notice enters. The `turnDeliverables` state records the newest started Turn for that, so its `stateVersion` is 3.

## Alternatives considered

**Ask models to build in the foreground**: contradicts the prompt's rule for unbounded commands, and a build past `detachAfterMs` would still lose the card.

**Make every notice for a job with files point at `job_output`**: adds a model step to every background build.

## Consequences

Job files carry paths only. A foreground command's files are stored as attachments that the result content or its entries cite, and a job settles after its call's result is logged, so no logged content cites a copy for it; a reader who cannot open the Host's folders gets no download for a document a background command wrote.

Turns logged before this change keep their results without files, so their card does not come back.
