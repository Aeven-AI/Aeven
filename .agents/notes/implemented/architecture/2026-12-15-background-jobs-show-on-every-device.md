# Agent Note: Background jobs show on every device

Status: implemented

English | [中文](2026-12-15-background-jobs-show-on-every-device.zh.md)

## Problem

A conversation's turns can run on a desktop or in Aeven Cloud, and each Host kept its background jobs in its own process. The session-header job list and the sidebar job counts read only the registry of the Host the client is connected to, and account sync carried no job state. A job started by a turn on the Mac never showed on chat.aeven.io, and a job started in Aeven Cloud never showed in the desktop app; the person asked for a job that moves to the background to show on the desktop and on the web.

## Decision

`ctx.sessionHandoff` gains `publishJobs`, `jobsOf`, `requestJob`, `session-handoff/jobs`, and `session-handoff/job-request`, with defaults that share nothing. `@aeven/session-sync` provides them through a separate synced `sessions/jobs` document: one entry per device and session, one `seen` stamp per device renewed with the runner lease, and requests addressed to one device that it removes when it reads them. The job controller publishes each session's own jobs after every coalesced lifecycle commit, merges the other devices' jobs into `job.list` and the session control stream's `jobs` frames under `<id>@<device>` ids, follows a shared job's output through a renewed watch that makes the running device add a bounded output tail to its share, and sends a stop or clear on a shared id to the running device, which applies it as a human's request.

## Alternatives considered

**Put jobs in the live state.** Other devices read a live state as the device running the session and forward input there; a job outlives its turn, so a lingering share would hold the session on that device.

**Write job events into the session log.** The log replicates everywhere, but jobs are Host control state, not model-visible input, and streaming output through it would grow every copy of the conversation.

**Share output continuously.** It would upload output nobody looks at; a watch keeps relay traffic to jobs someone has open.

## Consequences

A shared job's output is its newest `shareOutputBytes`, refreshed at most once per `shareOutputMs`, so a follower sees older output as a gap. A device that stops without withdrawing its share leaves its jobs visible until the runner lease lapses. The model on one device still reads only its own Host's jobs.
