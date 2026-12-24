# Agent Note：页面加载通过普通请求读取首批数据

状态：已实现

[English](2026-12-24-first-data-by-plain-request.md) | 中文

## 问题

托管 Web 客户端在已登录、所有文件均已缓存的情况下，加载遮罩仍保持 1.1 到 1.5 秒。遮罩等待 Workspace 列表、Session 列表以及所打开对话的首页。Workspace 列表与首页只能作为 Remote WebSocket 上各流的起始帧到达；从较远的网络打开该 WebSocket 需要 0.55 到 0.85 秒，交付这些帧还要 0.4 秒。Session 列表每次加载读取两次，一次在启动时，一次在连接报告已连接时；每次应答都为全部 1,626 行携带 `tokenUsage` 与 `subagentTiming`，而只有 subagent 的行绘制它们：731 KB，压缩后 135 KB。

## 决定

[`@aeven/api-workspace-controller`](../../../../packages/api/workspace-controller/README.zh.md) 通过一元 `list` 提供其完整投影，[`@aeven/api-session-controller`](../../../../packages/api/session-controller/README.zh.md) 通过一元 `opening` 提供对话的打开窗口。Client 启动时在打开流的同时发送这两个请求。先到达的应答被显示；此后 [`RemoteJournalStream`](../../../../packages/api/gateway/README.zh.md) 只在 follow 快照的游标与已显示窗口不同时才发布该快照。`opening` 激活已存储 Session 的方式与 follow generation 完全相同，因此日志只读取一次。选中对话要等待两份列表，因此 Workspace 导航一启动就请求页面地址所指名对话的首页（`sessions.expectOpen`），该对话的首次打开直接取用其应答；否则这次读取要到 Session 列表到达之后才开始，约晚 0.5 秒。

完整的 Session 列表携带其各行的摘要，重连之后的读取会指明自己持有的摘要；若 Host 将要发送的各行具有该摘要，它就应答不含任何行的 `unchanged`。列表请求指明非 subagent 的 Session 的行所绘制的键。

## 考虑过的替代方案

**以 Host 的列表通知计数**作为 revision 可以免去 Host 为第二次读取构建各行，但重命名是作为投影值而非这些通知到达 Client 的，因此两次读取之间更改的标题可能丢失；各行的摘要不会漏掉任何字段。**更早打开 WebSocket** 被否决：其打开时间是页面无法消除的网络往返，而页面的 HTTP 连接已经打开。**去掉第二次列表读取**会丢失首次读取与事件投递就绪之间发生的变更。

## 影响

较早版本的 Host 没有这两个方法；此时 Client 像以前一样从流打开，这样的 Host 也会忽略列表的两个新字段并发送完整的行。一次页面加载多发送两个小请求。Host 仍为第二次列表读取构建各行；节省的只是它们的传输以及页面对它们的处理。
