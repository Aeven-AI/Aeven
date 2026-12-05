---
description: "Web GUI 的浏览器-Host 线层：Remote RPC、带重连的事件流投递、精确 Fetch 路由、/api HTTP 桥与浏览器信任栅栏。"
kind: "package-reference"
---

# @aeven/client-connection

[English](README.md) | 中文

## 概述

本包承载浏览器到 Host 的 Remote 调用、精确 Fetch 响应与 connection generation。Client 插件挂载 `ctx.connection`，其中包含当前页面的 loopback 状态、通用 RPC carrier、当前 generation 及其 Host 信息、可观察的恢复状态、立即重连命令，以及单一 generation source 的注册点。source 报告 ready 后 generation 才可见；source 结束、失败、被撤回或显式 stop 都会清空它，再由 `ConnectionController` 执行重试策略。

## 目录

- [使用本包](#use-this-package)
- [浏览器认证与请求信任](#browser-authentication-and-request-trust)
- [Connection generation](#connection-generation)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

浏览器通过 HTTP POST 执行 Remote 一元调用；API Gateway 自己拥有 `/api/remote.mux` WebSocket 及其逻辑流。进程内组合通过 `connection.rpc.open` 提供等价的 Remote 流，不打开 WebSocket。Host half 拥有唯一 `/api` route、Fetch bridge、浏览器认证、Host/Origin 校验与精确 `GET`/`HEAD` 路由注册表。Typert Gateway 认领生成的 Remote endpoint，功能包注册 Session 日志下载等非 JSON 响应，未认领的请求返回 404。Loopback hostname 判定只供浏览器侧当前页面状态使用，留在包内。

-----

<a id="browser-authentication-and-request-trust"></a>
## 浏览器认证与请求信任

没有强制执行身份认证的 authority 时，每个 Host RPC 方法和 WebSocket stream 都要求同一个浏览器会话，不存在按方法区分的 loopback 层。每个进程生成一个随机启动令牌。`avn-web-app` 打印并打开带 `?token=...` 的普通根 URL；`frontend-static` 把根路径和 index 请求交给 `ctx.connection.authorizeIndex`，后者只在 `GET /` 接受该令牌，写入绑定 authority 的签名 cookie，再重定向到干净的 `/`。缺失、过期、畸形或 authority 不匹配的 cookie 会在 RPC 分发前得到 401。静态资源保持公开。HTTP 载体不在根路径交换之外接受 query token，也不接受 Authorization header token。

cookie 签名密钥是 `ctx.credentials` 中由 `client-connection/browser-session` 拥有的 grant 记录。本地提供方把它持久化到 `$AVN_HOME/.credentials.yaml`；`BrowserAuth` 在 Connection 激活期间加载或创建该记录，并把密钥留在内存中，因此请求认证同步执行。删除或替换该记录会在下一次 Connection 激活时生效。cookie 携带绝对签发与过期区间，`cookieMaxAgeDays` 默认设为 30 天，并在确定性名称与签名 payload 中同时绑定规范化 hostname 和 port。它是 host-only、`Path=/`、`HttpOnly`、`SameSite=Strict`；随附服务器使用 loopback HTTP，因此刻意不设置 `Secure`。

当 identity authority 强制执行身份认证时，启动 cookie 不授予 API 访问权。`/api` 下每个获准的 bearer 请求（包括 `HEAD /api/credential`）都会续签独立的 `avn-account-<authority hash>` cookie，使用同一个持久化密钥签名。其 payload 记录 `version`、`authority`、`userId`、`issuedAt` 和 `expiresAt`；它限定在 `Path=/api`，并在签发 12 小时后过期，因此常规流量会持续续签，而退出登录的账号会在该窗口内停止读取资源字节。身份解析优先；显式 Authorization header 无效时仍返回 401。该 cookie 只放行已注册精确 Fetch 路由上的 `GET` 和 `HEAD`——浏览器自行加载的字节路由，例如 `/api/file` 与 `/api/attachment-image`——并通过 `identityUsers.runAs` 分发该读取，保留附件及其他账号数据的所有权检查。RPC 通道、流以及所有其他方法仍需页面自身的 bearer，因此该 cookie 绝不会成为通往工具型 API 的第二把钥匙。浏览器原生资源读取共享该 origin 最新的账号 cookie，因此最后一个获准的 bearer 请求决定这些读取所属的账号；bearer RPC 和 WebSocket 请求保留页面自身的身份。参见 [Host 账号 cookie](../../../.agents/notes/implemented/bug-fix/2026-10-15-host-account-cookies-for-native-resources.zh.md)。

每个获准的 RPC 请求都会把调用方的 bearer 以会话凭据的形式发布在 authority 的 `credentialRef` 下，只保存在内存中。在支持账户存储的凭据提供方上，请求还会在 authority 的 `unattendedCredential`（Aeven refresh cookie，经验证属于同一用户）的值变化时，把它保存到该账户自己的凭据文件中。没有账户存储的 Host 不保存任何内容，因为其凭据文件由所有调用方共享。

认证之前，每个请求仍经过 `src/api-request-trust.ts`。其 `Host` 必须是 loopback，或与 `trustedHosts` 条目匹配：带端口的 `host:port` 精确匹配，不带端口的条目匹配任意端口，两侧均经 WHATWG 归一化。若附带 `Origin`，它必须等于该 Host；`sec-fetch-site: cross-site` 一律拒绝。畸形配置 authority 会让插件加载失败。这些检查防御 DNS rebinding 与跨站浏览器请求，绝不建立身份。Host/Origin 校验失败返回 403；Host 可信但未认证的请求返回 401。`avn web --host 0.0.0.0` 仍不受支持。决策记录：[浏览器请求信任](../../../.agents/notes/implemented/architecture/2026-07-28-api-browser-trust-boundary.zh.md)与[浏览器令牌认证](../../../.agents/notes/implemented/architecture/2026-08-24-browser-token-authentication.zh.md)。

<a id="connection-generation"></a>
## Connection generation

API Gateway Client 把内部 `$events` logical stream 注册为唯一 generation source，与有无 `$on` 订阅无关。Host 在 API Remotes source factory 同步挂好所有增量 listener 后，先发送唯一 `{ type: 'ready', clientId, host: { home } }` 项，再发送事件。`ConnectionController` 仅在收到该 ready 项后发布 generation 并调用 `onConnected`，因此 baseline 不会跑在增量 listener 前面。

`$events` 结束、返回 Remote stream error、收到非 ready 首项或畸形事件项，都会使当前 generation 失效。浏览器报告网络可用时，Controller 发布 `connecting`，并在 500ms、1s、2s、4s、8s 与 10s 上限内采用 50%–100% 抖动重试。它记录每次尝试、要求 Gateway 替换物理 WebSocket，再重开 `$events`；10s 档失败后发布 `disconnected`，并继续在该档重试，因此重启中的 Host 恢复应答后页面会自行恢复。`ctx.connection.reconnect()` 会中断活动工作、重置序列，并立即开始 retry 1。浏览器 `offline` 会中断活动工作、发布 `disconnected` 并暂停自动尝试；下一次 `online` 转换会重置序列并从 500ms 档开始。页面重新可见（`visibilitychange`、`pageshow`）时若正处于退避等待，会立即重试且不发布新状态，因为手机会挂起后台页面的 socket，较晚才察觉断开。从往返缓存恢复页面的 `pageshow`（`persisted`）会像 `ctx.connection.reconnect()` 一样立即重连，因为浏览器在缓存页面时已关闭它的所有 socket。连接期间，页面重新可见、`pageshow`、`online` 以及 Network Information 的 `change` 事件都会探测承载连接：Gateway 打开一个任何 Host 都不提供的端点的流，若承载连接在 `probeTimeoutMs`（8 秒）内没有返回任何帧，就立即替换，因为操作系统在挂起期间杀掉的套接字不会触发 close 事件。ready 项会发布 `connected`。在 `generationReadyAbortMs`（15 秒）内没有收到 ready 项的 generation 会被放弃，Controller 随即重试，因为 Host 在启动或停止期间接受的套接字可能一直保持打开却从不应答；否则在 Host 重启期间加载的页面会永远停留在预加载画面。Gateway mux 每次收到请求只做一次物理连接尝试，不再运行另一套重试调度。[连接恢复决策](../../../.agents/notes/implemented/feature/2026-08-28-web-connection-recovery-control.zh.md)规定重试节奏和手动恢复行为；[在最终档继续重试](../../../.agents/notes/implemented/feature/2026-11-10-connection-retries-past-the-final-tier.zh.md)取代了其中的终态。

<a id="model-experience"></a>
## 模型体验

无。协议消费层只在浏览器与主机之间搬运已经组合好的消息；这里没有任何内容进入模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **`/api` 桥把每个请求体整体缓冲在内存里**：`maxRequestBodyBytes`（默认 300 MiB，按默认 200 MiB 图片总量上限经 base64 膨胀加信封余量得出）因此同时是单请求的驻留内存上界；要降低它而不缩小图片限额，需要流式请求体路径。
- **浏览器 cookie 不带 `Secure`**：随附载体是 loopback HTTP；若部署经明文网络暴露同一 authority，bearer cookie 可能在传输中泄露。
- **没有 logout 操作**：清除浏览器 cookie 会结束单个浏览器会话；删除 owner 凭据记录并重启 `avn` 会撤销全部会话。


<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。授权请求会异步读取 credential 权威记录，commit-event 生命周期由 credentials 伴生入口负责；流、重连、rpcId 与路由释放关系由行为测试及 webserver 不变式覆盖。
