# Agent Note: desktop-only models reach the hosted web through the desktop

Status: implemented

English | [中文](2026-12-02-desktop-models-reach-the-hosted-web.zh.md)

## Problem

Claude Code runs only on a computer the person signed in on, so the hosted bundle disables `llm-claude-code`. A person at chat.aeven.io whose desktop is on still could not use their Claude subscription there: the hosted model picker lists only routes the hosted Host serves.

## Decision

Account sync already runs a web chat's whole turn, including the model request, on the desktop the chat is moved to. The change makes those desktop routes selectable from the web instead of proxying model requests:

- `avn-session-sync` publishes the models of the routes its `publishedRoutes` names in a `models` map of the account's `devices` document, at start and on `llm/adapters-updated`. The web application bundle names `claude-code` and `copilot-oauth`; an always-on device publishes none. `HandoffDesktop.models` lists each desktop's routes.
- The session controller's `modelCatalog` adds each route a present desktop publishes and the Host does not serve, as a group named after the route and the desktop, with `desktop` set.
- Selecting such a model moves the conversation to that desktop (`moveTo`) and forwards the selection, which the desktop installs. A prompt in a live conversation on such a model moves it there before it is routed.

When no desktop that serves the model is on, the hosted Host refuses a prompt typed there with `session/desktop-away`, and a forwarded input it cannot run (`session/model-unavailable`) waits in the account inbox until the desktop takes it ([desktop presence on the web](2026-12-02-desktop-only-models-follow-desktop-presence.md)).

## Consequences

- A desktop-only model appears on the web only while its desktop is present, and the conversation it is selected in stays on that desktop.
- A default model saved on the desktop that only the desktop serves leaves a new conversation on another device without that model until the person selects one it serves or the desktop takes the conversation.

## Alternatives considered

**A remote LLM route on the hosted Host that forwards each request to the desktop.** It needs a new streaming RPC over the relay, split mirror-tool results, approval bridging across Hosts, and per-account routing inside one shared route, all of which session handoff already provides. It would only pay off if hosted-side tools had to run in the same turn as Claude inference.
