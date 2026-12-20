---
description: "账户同步的 Service Definition（`ctx.sync`）：按账户的加密文档、流、设备与租约。"
kind: "package-reference"
---

# @aeven/sync

[English](README.md) | 中文

## 概述

`ctx.sync` Service Definition。Consumer 按逻辑名在账户的保管库中打开文档并编辑其 Yjs 状态，追加和读取流，在另一台设备发送流批次时收到它们（`watchStream`，包括在没有中转服务器的局域网上），统计与本机直接相连的设备数（`linked`），列出和移除设备，保存留在本机的按账户值（`localValue`、`setLocalValue`），并获取和释放独占工作的租约（`acquireLease`、`releaseLease`）；`synchronize` 在独占工作转移之前发布发件箱并取得中转服务器积压的帧，`receive` 只取得调用时其他设备已发送的内容。`sync/status` 与 `sync/document` 在账户状态或某个文档变化时通知监听方，`sync/projects` 在中转服务器要求账户的 Host 读取其共享项目时通知监听方。`tests/memory.ts` 是供 Consumer 测试使用的内存设备网络。见[账户同步分组](../README.zh.md)。

`joinProject` 为设备上登录的成员账户同步共享项目的文档并返回项目的作用域，每个接受 `owner` 的方法都接受该作用域；`leaveProject` 为一个成员停止同步，并在设备上没有成员再同步它时删除设备上的副本。`projectMembers` 列出设备上同步某个项目的成员。作用域的变化由 `sync/project-status`、`sync/project-document` 和 `sync/project-reset` 通告，从不使用账户事件，因此账户 Consumer 不会把项目误当成账户；`projectOf` 给出这些事件所带作用域对应的项目。设备上最后一个成员离开后，提供者先等待 `sync/project-left` 的监听器（它们仍可读取该作用域），再删除设备上的副本。没有共享项目的提供者拒绝这两个方法。

`AccountRecords` 使账户的某一类本地存储记录在其各设备上保持一致，供按键存储记录的 Consumer 使用。Consumer 指定文档名、读取本地记录、存储另一台设备写入的内容，并在每次本地写入或移除后调用 `changed(owner, key)`。最后写入的条目生效，移除会留下墓碑，在账户文档能够打开之前所做的写入会在文档打开后以其发生时间发布，重启后也是如此，持有不同记录的设备最终都拥有全部记录：文档缺少的记录在账户的历史到达之后才发布，因此另一台设备较新的记录或移除保持有效。它在本地更改后以及存储另一台设备的更改后，发出带有账户和 Consumer 的 `kind` 的 `sync/changed`，由 [Remote 装配](../../api/remotes/README.zh.md#forwarded-host-events)转发给该账户已打开的页面。拥有自己文档的 Consumer 自行发出同一事件，在 `opensDocuments(status)` 成立时（包括用户关闭同步期间）打开文档，并用这些辅助工具遵守相同规则：`caughtUp(status)` 说明文档所缺的内容是账户中确实没有，还是仍在到达途中，Consumer 在据此行动之前查询它；`WaitingKeys` 记住文档无法打开期间更改的内容及其时间；`laterThan(previous, at)` 给出的写入时间总是晚于它所替换的写入，即使后者来自时钟偏快的设备，其中 `at` 是事后发布的更改的发生时间；`keepLaterWrites(event, timeOf)` 在映射的观察者中最先调用，在设备彼此断开期间写入的两个条目中恢复较晚的那个；`keepLaterEntries(map, timeOf)` 在文档打开时、读取映射之前调用一次，对文档关闭期间到达的条目执行同样的恢复。

`caughtUp(status)` 说明账户历史是否已到齐，`devicePresent` 和 `deviceGone` 说明另一台设备是否在线，`laterThan` 为一次写入给出比它所替换的写入更晚的时间。提供方说明其服务器时钟的读数（`stateServerTime`），`accountNow()` 即按该时钟的时间：Consumer 用它标记其他设备会比较的内容，而自己的等待仍按本机时钟计量。对于各字段独立合并的映射，`writeField` 将字段连同其时间一起存储，`keepLaterFields` 恢复本设备较晚写入的内容。`verify-account-sync` 拒绝自行写出前两条规则的 Consumer。

`sync/progress` 收集对话发布计数，包括尚未进入传输队列的已发现历史记录。这些计数与排队的中转帧分开。状态还报告下载追赶进度和失败的传输；`sync/devices` 报告设备列表的更改。

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="model-experience"></a>
## 模型体验

无，因为账户同步在设备之间移动已存储的数据，不向模型请求添加任何内容。导入的对话和记忆只通过原本拥有它们的包到达模型。

#### KV Cache 影响

无。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **与分组共享** — 账户同步的限制统一列在[分组 README](../README.zh.md#known-limitations-and-deferred-work)中。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时 invariant：** 不发布 runtime invariant companion，因为该 Service Definition 只声明 seam，每个 provider 拥有监听者可能比较的所有值。
