# Agent Note：Host 启动后逐个通告会话，使页面忙碌两秒

状态：已实现

[English](2026-12-01-announced-sessions-publish-once-per-frame.md) | 中文

## 问题

在一个拥有 1,494 个会话的桌面账户上，页面针对刚启动的 Host 开始加载后约 2.3 s 加载遮罩才消退，而针对已在运行的 Host 只需约 0.7 s。对十一次冷启动两侧的 CPU profile 表明，差异出在页面而不是 Host。

页面加载约 0.8 s 后，Host 的第一个 `session-handoff/catalog` 事件使 `api-session-controller` 为目录中的每个条目发出 `api-session/added`：共 1,409 个事件，每个都是一个独立的 WebSocket 任务。`SessionManager.handleSessionAdded` 逐个应用它们，并在微任务中发布会话列表，于是每个事件都会重建一次列表快照并渲染一次侧边栏。页面主线程满负荷忙碌约 1.9 s，而遮罩所等待的 `session/list` 和 `session/page` 应答要到这批事件结束后才得到处理。

另有两项较小的开销随同样的数据增长。不改变任何内容的通告仍会替换列表数组并发布它。Host 的列表为每个会话通过 context 解析四个服务一次，而每次经由 context 代理的查找都会分配一个 `Error`。`sync-yjs` 的 `openDocument` 把每个已存储的更新放在各自的 Yjs 事务中应用。

## 决策

- `SessionManager` 随下一帧而不是在微任务中发布被通告的会话，因此一批事件每帧只重建并渲染一次列表。任何在微任务中发布的变更仍会立即发布，包括列表应答。
- 不改变任何字段的 upsert 返回传入的列表，`recordMutation` 不为它发布任何内容。
- `ApiSessionList.list` 在每次列表中只解析一次身份、会话、投影缓存和交接服务。
- `openDocument` 在一个 Yjs 事务中重放已存储的更新。对被测账户的全部 2,603 个已存储文档，所得状态逐字节相同。
- 当一个已关闭的文档存储的更新超过 `openCompactAfter`（默认 32）时，`settleDocument` 会在打开它之前先在同步 worker 上合并它。一个 241 KB、由 197 个更新组成的 `sessions/index` 文档，每次启动都要占用 Host 线程约 200 ms 来重放，合并后只需 5 ms：大文档的每个已存储更新约需一毫秒来整合，而 `compactAfter`（200）使它一直未被合并。
- `client-modules` 在准备每个 bundle 的源码时只测量一次其脚本字节数，而不是在每次组合时都测量。
- `SessionManager` 对 upsert 只记录它所添加的那一行的首次观察来核对完成提醒，而不再扫描整个列表；列表应答在重放拉取期间到达的变更之前，先对其基线观察一次。
- 桌面 shell 从它的第一条语句起就读取登录 shell 的 PATH，而不是等到 Electron 就绪之后；并在起始屏幕加载的同时规划并启动 Host，而不是在其之后。Host 进程提早约 45 ms 启动。

在被测账户的多次冷启动中，遮罩在页面加载后 1.0 s 而不是 2.3 s 开始消退，Host 在启动后 2.4 s 而不是 2.65 s 报告就绪，遮罩在启动后 3.7 s 而不是 5.5 s 完全消失。

## 考虑过的替代方案

- **让 Host 不再通告某次列表已经提供过的目录条目。** 推迟：Host 无法判断哪些客户端是在目录加载之前取得列表的，而这样的客户端依赖这些事件。
- **把目录作为一个事件发送。** 推迟：这是两个 SDK 都要投影的线路变更；页面侧的改动限制了每一批事件，包括首次同步。

## 影响

窗口隐藏期间被通告的会话，会在窗口下次显示时或有其他内容发布列表时出现在列表中，因为隐藏的窗口不会收到动画帧。存储的更新超过 `openCompactAfter` 的文档，首次打开时会等待同步 worker 完成合并。
