# Agent Note: The iPhone and iPad app checks generated media, and lets a reader report and block

Status: implemented

English | [中文](2027-01-01-phone-app-content-safeguards.zh.md)

## Problem

Apple's review guideline 1.2 asks an app with user-generated content to filter objectionable material, to offer a way to report it, and to let a person block an abusive one. The app had none of the three. The web client, the desktop app and the Android app must not change.

## Decision

**One mark says a turn came from the app.** `clientApp()` of [`client-store`](../../../../packages/client/store/README.md) recognises the app by the user agent its shell states, `AevenNative (iPhone)`, which an iPad states too. Every request that starts or steers a turn carries the answer as `clientApp: 'ios'`, and the Host logs it on the message source, or as the ignorable event `client/app` for an action without a message. `Session.turnClientApp()` derives it from the log, so a queued or steered message, a retry, an edit, a subagent and a turn that runs on a linked desktop keep it. No model request contains it.

**A marked turn's media is checked before and after.** [`media`](../../../../packages/media/media/README.md) asks one reviewer about the request and the result of every provider; [`media-aeven`](../../../../packages/media/media-aeven/README.md) registers the reviewer, which calls the Aeven API, and names the app on its own gateway calls, which the gateway checks itself. A clip is checked by eight frames taken with ffmpeg. The Grok and Codex tools of [`subscription-auth`](../../../../packages/llm/subscription-auth/README.md), which call their vendors without `ctx.media`, ask the same reviewer. Without an answer nothing is returned. An unmarked turn takes the path it took before.

**Report and Block are one plugin.** [`ui-safety`](../../../../packages/client/ui-safety/README.md) is listed in the mobile roster only and acts on iOS only. It publishes its actions to the packages that draw replies, pictures, members and invitations; where nothing is published they draw what they drew before. Blocks belong to the account on the Aeven API, which drops a blocked person's invitations, offers, mentions and notifications; the app leaves their messages out.

## Alternatives considered

**Checking every client's media** was rejected: it adds a request and a wait to every generation on the web and desktop for a rule of one store.

**Marking the connection instead of the turn** was rejected: a queued message, a subagent and a linked desktop run after or away from the connection that asked.

**Hiding a blocked person's messages on the Host** was rejected: the log is shared by all members, and the other clients would show the change.

## Consequences

Only turns started in the app are checked. Pictures the same account makes on the web, on desktop or on Android appear in the app, in the chat, on the Created page and among files, without a check at generation. A bot made in the app has its runs marked by the Host that made it, which keeps that fact in its own `automation_origins` storage domain and not in the synced definition, whose readers include devices on earlier builds; a run on another Host, a bot made elsewhere and a webhook ingress turn carry no mark. A linked desktop with an older build ignores it. External agents that run as their own process, MCP servers a user adds, and scripts that call an image service generate outside `ctx.media` and are not checked. A Grok video job is forgotten as marked when the Host restarts. A clip's sound is not checked.

A block is visible in the iPhone and iPad app only.
