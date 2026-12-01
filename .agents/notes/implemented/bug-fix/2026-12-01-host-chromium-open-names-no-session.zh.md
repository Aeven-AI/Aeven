# Agent Note：打开 Host 的 Chromium 时不指定会话

Status: implemented

[English](2026-12-01-host-chromium-open-names-no-session.md) | 中文

## 问题

2026-12-01，在桌面应用侧栏浏览器的地址栏中按下“在 Chrome 中打开”没有任何反应。控制台记录了 `opening Chromium failed RemoteError: session "…" is replicated from another device; fork it to continue`。`packages/web/browser-chromium/src/index.ts` 中的 `browserChromium.open` 以 `Agent` 作为第一个参数，因此 Typert 网关会在调用运行之前加载会话。会话同步会把本设备未在继续的每个对话标记为副本（报告问题的机器上 750 个本地会话中有 701 个），而会话持久化拒绝加载副本。该方法从未读取 agent，因为所有会话共享同一个浏览器配置文件目录。

## 决策

`browserChromium.open(url, signal)` 不接受会话。Client 的 `openChromium`、面板的 `openInChrome`、`ChromeAccess.launch` 以及桌面链接处理器的系统浏览器路径都只用地址调用它。没有当前会话时打开的链接现在也会先尝试 Host 的 Chromium，再尝试系统浏览器，与从会话中打开的链接一致。

## 考虑过的替代方案

在打开之前认领会话，会让浏览器按钮把同步的对话从正在运行它的设备上接管过来。失败时回退到系统浏览器，会打开一个智能体的 DevTools 工具无法驱动的浏览器，而 Host 的 Chromium 正是为避免这种情况而存在的。

## 后果

“在 Chrome 中打开”、侧栏的“浏览器”启动项以及 Aeven 的 Chrome 标签页启动在每个对话中都能工作，无论是同步的还是本地的。`@aeven/browser-chromium` 不再依赖 `@aeven/agent`。

## 验证

`packages/web/browser-chromium/tests/open.spec.ts` 只用一个地址针对模拟的 DevTools 端点驱动 `open`，`host-chromium.client.spec.ts` 断言启动项调用 `open('')`。在桌面应用中，对一个副本对话的 YouTube 标签页按下“在 Chrome 中打开”，该页面在端口 9333 上 Host 的 Chrome 中打开。
