# Agent Note：页面的首批读取随 document 一同发出

状态：已实现

[English](2026-12-24-first-reads-leave-with-the-document.md) | 中文

## 问题

托管 Web 客户端在已登录的加载中约 0.2 秒绘制出遮罩，但它的第一批 Host 请求要到 0.27 至 0.33 秒才发出，此时应用代码已加载、登录关卡已运行、插件图已激活。遮罩等待其中三个请求的回答：Session 列表、Workspace 列表，以及地址所指对话的首页。每个请求需要 0.2 至 0.4 秒才得到回答，因此它们发出之前的时间会加到每一次加载上。

## 决定

页面的 HTML 携带一段由 [`early-requests.ts`](../../../../packages/client/ui-auth-aeven/src/client/early-requests.ts) 编译而来的内联脚本，在 document 到达时就发送这些读取。它使用浏览器已持有的 bearer，重发该账户上次访问开头的请求；这些请求由 Client 在发出时记下。[`@aeven/client-ui-auth-aeven`](../../../../packages/client/ui-auth-aeven/README.zh.md) 只为页面恢复的账户及其持有的 bearer 向连接提供这些回答，[`@aeven/client-connection`](../../../../packages/client/connection/README.zh.md) 让端点与 payload 相同的调用直接取用回答而不再发送。端点列表位于 [`@aeven/client-web`](../../../../packages/client/web/README.zh.md)；页面构建把它写入脚本，启动流程把它交给认证方。

两次访问之间只保留请求。页面绘制的每个值都是 Host 在本次加载中的回答。

## 考虑过的替代方案

**在内联脚本中构造请求**，即根据地址和固定 payload 生成，在浏览器首次访问时也能生效，但脚本会重复 Client 的请求编码与 Session 地址解析，其中任何一处改动都会悄无声息地让每个提前请求变成浪费。重发运行中的 Client 所记下的请求不会漂移：新构建最多发送一个无人取用的请求，随后记下自己的请求。**保留上次访问的回答**并先行绘制的方案被否决：页面不得显示 Host 未在本次加载中确认的值。**preload link** 无法携带 `Authorization` header，也无法携带 POST body。

## 影响

浏览器的首次加载、登出后的首次加载，以及 bearer 即将续期时的加载，都不会提前发送任何请求，启动方式与以前相同。若地址所指对话与上次不同，加载会提前发送两个列表，开篇读取则照旧发送。回答无人取用的提前请求会让 Host 多做一次读取。被 Host 拒绝或失败的提前请求，Client 会再次发出同一请求，并按一贯方式处理该拒绝。
