# Agent Note：Web 上的仅桌面端模型跟随桌面端在线状态

Status: implemented

[English](2026-12-02-desktop-only-models-follow-desktop-presence.md) | 中文

## 问题

[仅桌面端可用的模型通过桌面端到达托管 Web](2026-12-02-desktop-models-reach-the-hosted-web.zh.md) 让 chat.aeven.io 上的对话可以在账户的桌面端上运行 Claude Code。仍有三处缺口：

- 托管版的订阅设置始终把 Claude 卡片显示为打开「可在 Aeven 桌面版中使用」弹窗的入口，即使有桌面端正向 Web 提供 Claude Code。
- 桌面端关闭时在 Web 上输入的提示词会在账户收件箱中静默等待，并在桌面端回来时运行，可能已过去数小时。
- 桌面端在回合中途休眠或断开连接时不会写入任何内容：它最后的实时状态（正在运行的回合）在 Web 上一直显示为当前状态。

托管 bundle 不提供的 GitHub Copilot 也有同样的入口卡片，且无法从 Web 运行。

## 决定

- Web 应用 bundle 把 `copilot-oauth` 加入 `session-sync` 的 `publishedRoutes`，桌面端的 Copilot 模型因此像 Claude Code 一样进入托管模型选择器。
- 在浏览器窗口中，订阅设置与提供方状态一起读取会话远程接口的 `modelCatalog`（`readDesktopsServing`）。其路由由在线桌面端发布的 Claude 或 Copilot 卡片会显示该桌面端（`onDesktop`），展开后注明它；否则仍是入口卡片。
- `session-sync` 为其他设备发布的每个实时状态设置计时器（`watchLapse`），在该设备的运行者租约过期时触发 `session-handoff/live`。`SessionHandoff.lapsedLiveOf` 返回其设备停止确认却未清除的状态。
- 会话控制器记住自启动以来它显示为在其他设备上运行的会话。当这样的会话不再运行而 `lapsedLiveOf` 仍表示回合在运行时，它发出原因为 `desktop-away`、带有桌面端名称的 `api-session/input-failed`。
- 当对话的模型路由不由本机提供、有桌面端发布它且这些桌面端均不在线时，`prompt` 以 `session/desktop-away` 拒绝在此输入的内容。转发的输入不会被拒绝，因此收件箱规则仍适用于它。
- 输入框的失败对话框显示这两种情况：`<桌面端> 已离线`，正文分别针对被拒绝的发送（草稿保留）或已停止的回复。

## 后果

- 租约过期后的 Web 对话框只出现在自启动以来看到该回合运行的 Host 上，因此重启 Host 不会通告旧的过期。
- 桌面端唤醒后继续的回合在 Web 上重新显示为运行中，且不会再为它弹出对话框。
- 以 `session/desktop-away` 拒绝的提示词从不排队，因此不会在桌面端回来时意外运行。

## 考虑过的替代方案

**继续让提示词排队，只显示对话框。** 提示词仍会在桌面端回来时运行，而此时用户很可能已离开或选择了其他模型。
