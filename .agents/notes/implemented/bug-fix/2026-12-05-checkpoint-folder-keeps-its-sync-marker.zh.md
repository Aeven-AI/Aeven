# Agent Note：重新发布的检查点保留其传输文件夹，停滞的交接等待提前结束

Status: implemented

[English](2026-12-05-checkpoint-folder-keeps-its-sync-marker.md) | 中文

## 问题

托管会话在仓库工作区中的第一个回合第三次晚了 60 秒才开始。会话日志显示 `turn/start` 在 15:43:09，第一个 `step/start` 在 15:44:09；模型调用本身只用了 1.4 秒。`@aeven/workspace-git-sync` 的 `WorkState.apply` 发现了来自用户桌面端、带有工作内容的更新检查点，桌面端处于连接状态，于是为其传输文件夹等待了 `handoffWaitMs`（60 秒）。

桌面端始终没有发送它。桌面端的 Syncthing 报告该检查点文件夹自 15:42:23 起处于 `error: folder marker missing`，正是桌面端重写该检查点的那一秒。`WorkState.checkpointNow` 替换检查点的方式是删除传输文件夹，再把暂存文件夹重命名到原位置。这同时删除了 `.stfolder`，即 Syncthing 在其共享的每个文件夹中保留的标记，而 Syncthing 会停止扫描和发送标记丢失的文件夹。`share` 对已共享的文件夹直接返回，因此没有任何代码重新写入该标记。一次 Host 运行中的第一个检查点能够传输；同一工作区之后的每个检查点都不能，直到 Host 重启。

此前的两次修复（[回合开始的交接等待](2026-11-06-turn-start-handoff-wait-and-motion-linux-arm64.zh.md)、[离线设备](2026-11-28-handoff-wait-skips-offline-devices.zh.md)）各自消除了检查点无法到达的一个原因。只要已连接的设备什么都不发送，等待本身仍会耗满全部时长。

## 决定

- `checkpointNow` 保留传输文件夹，只替换检查点自己的条目：删除 `checkpoint.json`、`changes.diff`、`commits.bundle` 和 `untracked`，按名称把新条目从暂存文件夹移入，最后写入 `checkpoint.json`。文件传输层保留在该文件夹中的条目不受影响。
- `untilFolder` 接受可选的 `stallMs`，文件夹状态在这段时间内没有变化时返回 false。`WorkState.apply` 传入新的 `handoffStallMs`（默认 10 秒）。进行中的传输会不断改变文件夹状态，因此仍可等待至多 `handoffWaitMs`；等待另一台设备并未发送的检查点时，等待在 `handoffStallMs` 后结束。

## 考虑过的替代方案

- **重命名后重新写入标记。** 否决：标记的名称属于 Syncthing 提供方，而 `@aeven/workspace-git-sync` 只通过 `ctx.fileSync` 访问传输层。
- **缩短 `handoffWaitMs`。** 与 2026-11-28 一样否决：它会截断已连接设备上需要更长时间的传输。
- **不等待就开始回合，检查点到达时再应用。** 否决：应用检查点会贮藏并移动工作树，而运行中回合的工具正在读写它。

## 结果

同一次 Host 运行中再次写入的检查点能够到达账户的其他设备，因此接续工作的回合只等待传输所需的时间。已连接的设备因其他原因什么都不发送时，第一个回合在 `handoffStallMs` 而不是 `handoffWaitMs` 之后开始，Host 记录一次未到达，之后的回合不再等待该检查点。被旧版本删除了标记的文件夹会在下次 Host 启动时连同标记重新共享。发布设备仍在扫描大型检查点、而接收方在 `handoffStallMs` 内没有看到状态变化时，该回合在没有它的情况下运行，下一个回合再应用它。
