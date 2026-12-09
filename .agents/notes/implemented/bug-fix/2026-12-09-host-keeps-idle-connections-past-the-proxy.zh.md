# Agent Note：Host 保持空闲连接的时间长于前面的代理

Status: implemented

[English](2026-12-09-host-keeps-idle-connections-past-the-proxy.md) | 中文

## 问题

pink 上的 Aeven Web 成批收到 nginx 的 `502`，日志为 `recv() failed (104: Connection reset by peer) while reading response header from upstream`。nginx 最多保持 64 个到托管 Host 的空闲连接，并在 `keepalive_timeout 65s` 后关闭。Node 在自己的 `keepAliveTimeout`（5 秒）再加一秒缓冲后关闭空闲连接。nginx 在 Node 正在关闭的连接上发送的请求会收到重置，而 nginx 不会重试 `POST`。数秒的事件循环停顿让这种情况变得常见：循环恢复时，许多空闲连接的关闭计时器一起触发，同时 nginx 发出停顿期间排队的请求。

## 决定

`@aeven/webserver` 接受 `keepAliveTimeoutMs`（默认 5000，即 Node 自身的值），并设置到其 HTTP 服务器上。托管 bundle 设为 120000，长于 nginx 的 65 秒，因此总是 nginx 先关闭空闲连接，绝不会在 Host 正在关闭的连接上发送请求。

## 考虑过的替代方案

**把 nginx 的上游 `keepalive_timeout` 缩短到 5 秒以下。** 这会把设置从仓库移到服务器的 nginx 文件里，而且只要 Host 的计时器相对 nginx 的提前触发，仍会出现竞争。

**用 `proxy_next_upstream non_idempotent` 让 nginx 重试。** 这会重发 Host 可能已经处理过的 `POST`。

## 影响

- 来自 nginx 的空闲连接最多占用 Host 一个套接字两分钟；nginx 每个 worker 最多保持 64 个。
- 关闭行为不变：webserver 停止时关闭所有连接。
- 事件循环停顿仍会延迟响应，但不再通过已关闭的连接变成 `502`。
