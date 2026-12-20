# Agent Note：隐藏的设置不读取任何内容

Status: implemented

[English](2026-12-20-hidden-settings-read-nothing.md) | 中文

## 问题

在第二台设备上打开的会话跟随 agent 工作的速度很慢。设置面板打开过一次后，它与每个分区都保持挂载，以便再次打开时立即显示数据，而每个分区在无人看到时仍继续响应变更通知。设备发送或接收时，`sync/status` 每秒通知数次，“账户 → 安全”中的各行会为每次通知读取状态。每当 agent 或 subagent 挂载其 skill 提供方时都会通知 `skills/change`，Skills、Connectors 与 All connectors 页面会为此读取 86 KB 的账户列表。除会话自身的事件外，一部手机每分钟最多读取 185 次状态和 12 次列表。

同时还发现两个故障。后台工作结束后的待办提醒从未运行：[`tool-todo`](../../../../packages/todo/tool-todo/README.zh.md) 在仅等待 `jobs` 的作用域上读取 `agents`，这会抛出异常，因此计划落后于工作。在云端制作的 Android 应用保留 `app.json` 中的第一个链接 scheme，而登录返回到以 `aeven-` 开头的那一个，因此登录后的用户停留在浏览器中。

## 决策

shell 向每个 `settings.section` 传递 `shown` prop，仅对已打开面板中当前打开的分区为 true，Account 再将其传给 `account.security`。各分区通过 `useChangesWhileShown` 订阅：分区隐藏期间到达的通知在它显示时一并响应一次，其间已读取的数据保留在屏幕上。正在运行的通行密钥步骤让其视图继续读取，因为无论读者去了哪里，步骤结束都会把应用带到前台。“账户 → 安全”中的各行与“同步”页面一样，每秒最多读取两次。

`tool-todo` 与 `tool-jobs` 一样，用 `ctx.get` 读取可选的 agent 注册表。`make-android-app.mjs` 依次采用以 `aeven-` 开头的 scheme、第一个可用的 scheme、应用的标识符。

## 考虑过的替代方案

**随面板卸载各分区**被拒绝：打开设置时会显示加载状态，并丢失滚动位置、搜索文本与展开的行。

**在 Host 上减少 `sync/status` 与 `skills/change` 的通知**未被选为修复方式：打开的页面需要这些通知，而隐藏的页面仍会为剩余的每次通知读取。

**在已安装的应用中使用两个链接 scheme**暂时被拒绝：事先构建的应用只为一个 scheme 留有位置，且没有任何内容通过应用自己的 scheme 打开已安装的应用。

## 影响

Models 与 Plugins 页面在隐藏时继续读取：它们的 store 也为其他界面提供数据，而它们所跟随的设置、凭据或提供方变更很少发生。通行密钥弹窗始终存在，最多每两秒读取一次状态。
