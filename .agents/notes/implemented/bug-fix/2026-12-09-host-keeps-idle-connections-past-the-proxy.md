# Agent Note: The Host keeps idle connections open longer than the proxy in front

Status: implemented

English | [中文](2026-12-09-host-keeps-idle-connections-past-the-proxy.zh.md)

## Problem

Aeven Web on pink answered bursts of `502` from nginx, logged as `recv() failed (104: Connection reset by peer) while reading response header from upstream`. nginx keeps up to 64 idle connections to the hosted Host and closes one after `keepalive_timeout 65s`. Node closed an idle connection after its own `keepAliveTimeout` of 5 s, plus a one-second buffer. A request nginx sent on a connection that Node was closing got a reset, and nginx does not retry a `POST`. Event-loop stalls of several seconds made this common: the close timers of many idle connections ran together when the loop resumed, while nginx sent the requests it had queued during the stall.

## Decision

`@aeven/webserver` takes `keepAliveTimeoutMs` (default 5000, Node's own) and sets it on its HTTP server. The hosted bundle sets 120000, longer than nginx's 65 s, so nginx always closes an idle connection first and never sends a request on one the Host is closing.

## Alternatives considered

**Shorten nginx's upstream `keepalive_timeout` below 5 s.** It moves the setting out of the repository into the box's nginx files and still races whenever the Host's timer fires early relative to nginx's.

**Let nginx retry with `proxy_next_upstream non_idempotent`.** It would resend a `POST` that the Host may already have acted on.

## Consequences

- An idle connection from nginx costs the Host one socket for up to two minutes; nginx holds at most 64 per worker.
- Shutdown is unchanged: the webserver closes every connection when it stops.
- Event-loop stalls still delay responses; they no longer turn into `502` through closed connections.
