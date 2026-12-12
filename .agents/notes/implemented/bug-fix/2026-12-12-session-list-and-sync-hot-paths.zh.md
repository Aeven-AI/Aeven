# Agent Note: 会话列表与同步的热点路径只做与变更成比例的工作

Status: implemented

[English](2026-12-12-session-list-and-sync-hot-paths.md) | 中文

## Problem

两次源码审查及隔离的 Node.js 测量发现，在只有一个对话变化时，一些路径所做的工作与整个账户的规模成比例，旁边还有三个缺陷：

- **列表刷新。** `mergeOrderedBaseline` 为每个新对话、对每个后续基线行搜索一次合并列表，最坏情况为三次方：1,500 个对话中有 500 个新对话时耗时 668 ms。
- **无变化的列表变更。** 重复的运行状态、较旧的活动时间，或删除一个不存在的对话，仍会复制列表、为每一行核对完成提醒并发布列表：5,000 个对话时 200 个此类帧耗时 84–94 ms。
- **离开共享项目。** 重新读取列表后，每个不再列出的对话都会经过 `handleSessionRemoved`，各自再扫描一次列表并核对一次。
- **局域网发送。** 每个本地更新在传输层检查是否有已连接设备之前，都会被准备、Base64 编码并序列化为 JSON：没有设备连接时，128 个 512 KiB 的帧耗时 250 ms。
- **整理已存储会话。** 该过程在按范围筛选之前就按最近活动对所有已存储对话排序，每次比较读取两个索引条目，并通过扫描工作区成员来查找每个对话的工作区。
- **行缓存。** `stableEntry` 忽略 `createdAt`、`shared` 和 `replica`，因此一行会保留这三者的过时值。
- **局域网拨号。** 只要知道 mDNS 报告的地址，设备就总是拨这个地址，因此过时的发现条目占据每次尝试，广播的路由从未被尝试。
- **回忆上下文。** `recallContext` 没有计入消息之间的 `\n\n`，因此其结果可能达到 `queryContextChars` 的三倍。

## Decision

- [`mergeOrderedBaseline`](../../../../packages/api/session-controller/src/client/ordered-baseline.ts) 在一次反向遍历中为每个新行指定最近的后续已有行，在一次正向遍历中按其分组新行，并在第三次遍历中构建结果，保留原有顺序和行对象身份。
- 在[会话管理器](../../../../packages/api/session-controller/src/client/sessions/manager.ts)中，变更不改变任何内容时 `applyMutation` 返回同一数组，因此 `recordMutation` 既不核对也不发布。`reconcileAfter` 只观察变更所指的那一行（`observeRunning`），并丢弃已删除行的提醒状态；`syncCompletedNotifications` 仍是列表读取之后的完整遍历。`handleReachChanged` 释放读取所丢弃对话的状态（`releaseSession`），并在一次遍历中通知它们的子代理（`orphanChildren`），不再为每个对话做一次列表变更。`stableEntry` 也比较 `createdAt`、`shared` 和 `replica`。
- [`AccountVault.setLanSender`](../../../../packages/sync/sync-yjs/src/vault.ts) 接收一个带有 `hasPeers()` 和 `send()` 的 `LanSender`；`hasPeers()` 为 false 时，保险库不准备任何帧，[`LanTransport`](../../../../packages/sync/sync-yjs/src/lan.ts) 就是这个发送者。`LanTransport.dial` 先尝试 mDNS 地址，再依次尝试每个广播的路由，每次尝试一个；一个已验证的连接、新的 mDNS 报告或变化的路由列表会从 mDNS 地址重新开始。
- [`settleStored`](../../../../packages/session/session-sync/src/mirror.ts) 在排序之前按范围筛选，并对每个对话只读取一次最近活动时间。它只在在线时为未注明工作区的已列出条目查找工作区，随后该条目获得工作区，因此之后的遍历不再查找。
- [`recallContext`](../../../../packages/memory/memory-context/src/index.ts) 把每个分隔符计入 `maxChars`。

## Alternatives considered

**每次整理遍历使用一个 `sessionHomes()` 映射。** 该遍历在对话之间等待，而归档在此期间会改变成员关系，因此开始时取得的映射可能对遍历中归档的对话给不出工作区。只查找缺少工作区的条目，在稳定状态下查找更少，且读取的是当前成员关系。

**只在 `LanTransport.send` 内跳过编码。** 这会让帧准备（对超过发布上限的帧重新打开并重新封装）在没有设备连接时继续运行。

**对非 upsert 变更保留完整的提醒遍历。** 它之所以正确，只是因为每个变更只改变一行；观察这一行能以一次查找的代价得到相同结果。

## Consequences

- 无变化的帧不再发布会话列表，因此依赖每帧一次发布的订阅者不再收到它；当前没有订阅者依赖这一点。
- `setLanSender` 的调用方传入一个对象；两个保险库测试传入一个报告已有设备连接的对象。
- 换了网络的设备在过时的 mDNS 地址失败后，下一次拨号即可到达其广播的路由，在此期间中继同步继续传送更新。
- 最近记忆回忆在 [`runtime.ts`](../../../../packages/memory/memory-memos/src/runtime.ts) 中仍在筛选之前以十次查询读取最多 1,000 条轨迹；把该筛选移入查询尚未完成。
- 这些测量是基于合成数据的微基准；桌面、浏览器和多设备上的收益没有测量。
