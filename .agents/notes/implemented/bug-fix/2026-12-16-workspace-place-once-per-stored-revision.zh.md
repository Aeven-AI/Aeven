# Agent Note：空闲对话的位置按存储修订只读取一次

Status: implemented

[English](2026-12-16-workspace-place-once-per-stored-revision.md) | 中文

## 问题

在 pink 上，托管 Host 的事件循环在每 10 秒内被占用 300–1,100 毫秒，持续约三分钟，从每次重启后约 60 秒开始，并每 30 分钟重复一次：这是“已创建”页面对每个账户的后台扫描（`backgroundScanMs: 1800000`）。在 2026-12-16 09:15 重启后的扫描中，Host 使用 108–134% 的 CPU，内存从 1.1 GB 增长到 6.3 GB；一份 240 秒的 CPU 剖析中，有 66 秒用于恢复完整日志（`prepareCore`、`readZstdPrefix`、`Session.fromRestore`），15 秒用于垃圾回收。

这些恢复来自扫描的存在性检查。对于对话所提、但不在日志记录位置的每个文件路径，`@aeven/host-artifacts` 调用 `workspaceFiles.locateFile`，其 `placeOf` 通过 `sessionQuery.observeSession` 读取该对话的完整日志，以获得其头部和折叠后的 `workingDirectory`。这个结果没有被保留，因此每次扫描中，每个这样的路径都会读取一次对话。pink 的 artifacts 缓存列出了 575 个对话中在桌面上记录的 6,600 个路径（`/Users/…`、`C:\…`），平均每个对话约 11.5 个，它们在 pink 上都不存在。

## 决定

`@aeven/api-workspace-files` 中的 `placeOf` 为每个空闲 Session 保留从其日志读取的头部和 `workingDirectory`，以及读取前 `sessionPersistence.snapshot` 报告的存储修订。之后的调用比较一次新的 `snapshot` 修订，相同时复用保留的结果，因此只需读取一次头部；同时到达的调用共享一次读取。只有当读取后 `snapshot` 报告的修订与读取前相同时才保留结果，因此读取期间被追加的日志会被再次读取；读取失败的结果被丢弃，日志已不存在的 Session 会被再次读取并作为不存在回答。每次调用都根据保留的头部检查访问权限，`observedSessionDirectory` 仍在每次调用时运行，因此工作区到达或离开本设备会立即被看到。没有 `sessionPersistence` 时，每次调用照旧读取日志。

## 考虑过的替代方案

**从投影缓存读取 `workingDirectory`。** 已拒绝：该缓存是折叠捷径，可能落后于日志，而头部没有记录最后的序号来证明某行是最新的；而 `placeOf` 决定读写到达哪个文件夹。

**在 `@aeven/host-artifacts` 中每次扫描缓存一次位置。** 已拒绝：每次扫描仍会读取每个受影响的日志，而通过 `placeOf` 的文件浏览和读取仍按调用付出代价。

**推迟或分散重启后的第一次后台扫描。** 暂缓：有了这项改动，第一次扫描对每个受影响的日志只读取一次，而不是每个路径一次；如果测量到的重启仍占用事件循环，再重新考虑分散。

## 后果

对未变化账户的扫描在存在性检查中不再读取日志；重启后的第一次扫描对每个受影响的日志只读取一次。保留的结果在内存中，每个被询问过的空闲 Session 一个小条目，重启后会被遗忘。`tests/stored-place.spec.ts` 在之前的代码上失败；`jsonl.spec.ts` 固定了 `snapshot` 在日志改变前报告列出的修订，复用依赖于此。
