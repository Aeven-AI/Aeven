# Agent Note: A page's first reads leave with the document

Status: implemented

English | [中文](2026-12-24-first-reads-leave-with-the-document.zh.md)

## Problem

A signed-in load of the hosted Web client paints its cover at about 0.2 s, but its first Host requests started only at 0.27 to 0.33 s, once the application code had loaded, the sign-in gate had run and the plugin graph had activated. The cover waits for the answers to three of those requests: the Session list, the Workspace list, and the first page of the conversation the address names. Each takes 0.2 to 0.4 s to answer, so the time before they start is added to every load.

## Decision

The page's HTML carries an inline script, compiled from [`early-requests.ts`](../../../../packages/client/ui-auth-aeven/src/client/early-requests.ts), that sends those reads as the document arrives. It uses the bearer the browser already holds and repeats the requests the account's last visit began with, which the Client notes as it makes them. [`@aeven/client-ui-auth-aeven`](../../../../packages/client/ui-auth-aeven/README.md) offers the answers to the connection only for the account the page restored and the bearer it holds, and [`@aeven/client-connection`](../../../../packages/client/connection/README.md) lets a call with the same endpoint and payload take the answer in place of sending. The list of endpoints lives in [`@aeven/client-web`](../../../../packages/client/web/README.md); the page build writes it into the script and the boot hands it to the authority.

Only requests are kept between visits. Every value the page draws is the Host's answer of the current load.

## Alternatives considered

**Building the requests in the inline script** from the address and fixed payloads would work on a browser's first visit too, but the script would repeat the Client's request encoding and Session address parsing, and a change to either would silently turn every early request into a wasted one. Repeating what the running Client noted cannot drift: a new build sends at most one unused request and then notes its own. **Keeping the answers of the last visit** and drawing them first was rejected: a page must not show values the Host has not confirmed in this load. **A preload link** cannot carry the `Authorization` header or a POST body.

## Consequences

The first load of a browser, the first load after a sign-out, and a load under a bearer due for renewal send nothing early and start as before. A load whose address names another conversation than the last one sends the two lists early and the opening read as before. An early request whose answer nobody takes costs the Host one read. A Host that refuses or fails an early request sees the same request again from the Client, which handles the refusal as it always has.
