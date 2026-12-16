# Agent Note：后台 job 在每台设备上显示

Status: implemented

[English](2026-12-15-background-jobs-show-on-every-device.md) | 中文

## 问题

一个对话的回合可以在桌面端或 Aeven Cloud 上运行，而每个 Host 把后台 job 保存在自己的进程里。会话头部的 job 列表和侧栏的 job 计数只读取客户端所连 Host 的注册表，账户同步也不携带任何 job 状态。Mac 上的回合启动的 job 从不在 chat.aeven.io 显示，Aeven Cloud 启动的 job 也从不在桌面应用里显示；用户要求转入后台的 job 在桌面端和网页上都显示。

## 决定

`ctx.sessionHandoff` 新增 `publishJobs`、`jobsOf`、`requestJob`、`session-handoff/jobs` 与 `session-handoff/job-request`，默认实现不共享任何内容。`@aeven/session-sync` 通过单独的同步文档 `sessions/jobs` 提供它们：每台设备每个会话一个条目，每台设备一个随 runner 租约续期的 `seen` 时间戳，以及发给某台设备、由它读取时移除的请求。job 控制器在每一轮聚合过的生命周期提交之后发布每个会话自己的 job，以 `<id>@<设备>` 形式的 id 把其他设备的 job 合并进 `job.list` 与会话控制流的 `jobs` 帧，通过续期的观看跟随共享 job 的输出（运行设备因此把有界的输出尾部加入共享），并把针对共享 id 的停止或清除发给运行设备，由它当作人的请求执行。

## 考虑过的替代方案

**把 job 放进实时状态。** 其他设备把实时状态视为正在运行该会话的设备并把输入转发过去；job 比它的回合活得更久，残留的共享会把会话一直留在那台设备上。

**把 job 事件写进会话日志。** 日志会复制到所有设备，但 job 是 Host 控制状态而非模型可见的输入，经日志流式传输输出会让对话的每个副本都变大。

**持续共享输出。** 那会上传没人看的输出；观看机制只让有人打开的 job 产生中继流量。

## 后果

共享 job 的输出是其最新的 `shareOutputBytes`，最多每 `shareOutputMs` 刷新一次，因此跟随者把更早的输出看作缺口。设备未撤回共享就停止时，它的 job 会一直显示到 runner 租约过期。某台设备上的模型仍然只读取它自己 Host 的 job。
