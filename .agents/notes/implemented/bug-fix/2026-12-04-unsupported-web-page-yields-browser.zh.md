# Agent Note：浏览器无法运行扩展的网页在自带 Chromium 的 Host 上让出 Agent 的浏览器

Status: implemented

[English](./2026-12-04-unsupported-web-page-yields-browser.md) | 中文

## 问题

2026-12-04，所有者在本地 Host 上的会话里要求打开 LinkedIn，而同一 Host 还在一个没有 Chromium 客户端提示的浏览器中提供 `localhost:3080`。`preview_status` 返回了桌面应用的回答，即侧栏浏览器会在导航时打开，但 `preview_navigate` 以“The user's browser cannot run the Aeven extension”失败，Agent 退而使用 Host 在 9333 端口的 Chromium。网关把每个转发的 `browser/automation` 请求发给该账户的所有 Client；第一个结果使其完成，第一个拒绝使其失败。网页立即拒绝，早于桌面应用的面板打开该地址，而它的状态和空标签页列表也同样迅速地回答，因此哪个 Client 先回答，就决定了 Agent 看到什么。

## 决策

- **网页只在其回答不成立时让出。** 当网页的浏览器无法安装扩展、没有已连接的扩展、且页面带有 `__AVN_HOST_CHROMIUM__` 时，`installPageExtension` 用 `next()` 把 `status`、`tabs` 列表和所有需要扩展的请求向下传递。该全局变量只由加载 `browser-chromium` 的 Host 写入，其 Chromium 或桌面应用仍能为 Agent 服务，因此“此会话没有可用的浏览器”在那里不成立。
- **Aeven Web 保留其回答。** 托管 bundle 禁用了 `browser-chromium`，因此其页面不带该全局变量，仍以不支持的说明和 `offer_desktop` 指示拒绝；当网页的浏览器是唯一的浏览器时，这一说明属实。
- **侧栏启动项从不让出。** 读者是在这个网页上按下它的，因此它仍调用 `ExtensionPrompt.require` 并显示不支持该浏览器的模态框。

## 曾考虑的替代方案

- **让网关优先采用较晚的结果而非较早的拒绝。** 它能修复所有 Client 组合，包括 Aeven Web 上的两个网页，但会改变所有转发 waterfall 的完成方式；留待单独的变更。
- **推迟网页的拒绝。** 时间窗口会与面板的加载时间竞争，并引入一个没有所有者的可调参数。

## 后果

在桌面应用旁边，本地 Host 上的 Safari 或 Firefox 网页不再覆盖侧栏浏览器；当它是该 Host 上唯一的 Client 时，Agent 收到 Host 的兜底回答，`preview_status` 会指向 Host 的 Chromium。在 Aeven Web 上，另一个不受支持浏览器中的网页仍会覆盖能运行扩展的网页，而没有扩展的 Chromium 网页在桌面应用旁边仍会回答 `status` 和标签页列表；这两点在网关的完成方式改变之前保持不变。
