# Agent Note: desktop-only models on the web follow desktop presence

Status: implemented

English | [中文](2026-12-02-desktop-only-models-follow-desktop-presence.zh.md)

## Problem

[Desktop models reach the hosted web](2026-12-02-desktop-models-reach-the-hosted-web.md) lets a chat at chat.aeven.io run Claude Code on a desktop of the account. Three gaps remained:

- The hosted Subscriptions settings always showed the Claude card as a launcher for the Available in Aeven Desktop dialog, even while a desktop served Claude Code to the web.
- A prompt typed on the web while that desktop was off waited silently in the account inbox, and ran whenever the desktop came back, possibly hours later.
- When the desktop fell asleep or lost its connection mid-turn, nothing was written: its last live state, a running turn, kept reading as current on the web.

GitHub Copilot, which the hosted bundle does not serve, had the same launcher card and no way to run from the web.

## Decision

- The web application bundle adds `copilot-oauth` to `session-sync` `publishedRoutes`, so a desktop's Copilot models reach the hosted model picker as Claude Code's do.
- In a browser window, the Subscriptions settings read the session remote's `modelCatalog` (`readDesktopsServing`) together with the provider status. A Claude or Copilot card whose route a present desktop publishes shows that desktop (`onDesktop`) and opens a body naming it; otherwise it stays the launcher.
- `session-sync` arms a timer (`watchLapse`) for every live state another device publishes, firing `session-handoff/live` once that device's runner lease lapses. `SessionHandoff.lapsedLiveOf` returns a state its device stopped confirming without clearing it.
- The session controller remembers the Sessions it showed running on another device since start. When such a Session stops running and `lapsedLiveOf` still says a turn runs, it emits `api-session/input-failed` with reason `desktop-away` and the desktop's name.
- `prompt` refuses an input typed here with `session/desktop-away` when the conversation's model route is not served here, a desktop publishes it, and none of those desktops is present. Forwarded input is not refused, so the inbox rules still apply to it.
- The composer's failure dialog shows both: `<desktop> is offline` with a body for a refused send (the draft stays) or for a reply that stopped.

## Consequences

- The web dialog after a lapse appears only on Hosts that saw the turn running since they started, so restarting a Host does not announce old lapses.
- A turn the desktop resumes after waking reads as running again on the web, and no further dialog appears for it.
- A prompt refused with `session/desktop-away` is never queued, so it cannot run unexpectedly when the desktop returns.

## Alternatives considered

**Keep queueing the prompt and only show a dialog.** The prompt would still run when the desktop returned, after its user had likely moved on or picked another model.
