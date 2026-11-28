# Agent Note：一轮不等待未连接设备的工作

状态：implemented

[English](2026-11-28-handoff-wait-skips-offline-devices.md) | 中文

## 问题

托管会话在仓库 workspace 中的第一轮晚了 60 秒才开始。会话日志显示 `turn/start` 在 12:48:54，第一个 `step/start` 在 12:49:54，Host 在 12:49:54 记录了 `the work from another device did not arrive in time`。`@aeven/workspace-git-sync` 的 `WorkState.apply` 发现用户桌面端有一个更新的带工作的检查点，并为它的传输文件夹等待了 `handoffWaitMs`（60 秒）。桌面应用当时已关闭：Host 的 Syncthing 报告与该对等设备没有连接，所以文件夹不可能到达。自 2026-11-23 起，托管日志中这条警告出现了五次。等待超时的记录只存在内存里，所以每次 Host 重启后，该 workspace 的第一轮都会再等一次。

## 决定

`ctx.fileSync` 新增 `connected(peer)`，回答本设备当前是否与某个对等设备保持传输连接。Syncthing 提供方读取 `/rest/system/connections`，进程未运行时回答 false。`WorkState.apply` 在共享接收文件夹之前为检查点的对等设备读取它，因为与已连接的对等设备共享文件夹会重启 Syncthing 与它的连接。对等设备未连接时，该轮只检查一次文件夹是否已持有检查点，然后不等待直接运行。文件夹保持共享，所以设备连接后检查点会在后台到达。该检查点不会被记为已错过，所以设备连接后的第一轮仍像以前一样最多等待 `handoffWaitMs`。

`@aeven/workspace-file-sync` 有两处同样的等待：文件夹的首次下载未完成时，`bash`、`grep` 和 `glob` 每次调用都等待 `gateWaitMs`（60 秒），读取尚未到达的文件则等待 `readWaitMs`（30 秒）。`ctx.fileSync` 新增 `reachable(folder)`，回答文件夹同步到的任一设备（包括文件云）是否已连接；没有设备连接时两处等待都跳过。目录树工具的调用仍会带上文件正在到达的说明。

## 考虑过的替代方案

- **缩短托管 Host 的 `handoffWaitMs`。** 否决：这样每个此类轮次仍会延迟较短的时间，并且会截断已连接设备上需要更久的传输。
- **跨重启保存已错过的记录。** 否决：它消除了重启后的重复等待，但对离线设备的第一次 60 秒等待仍然存在。
- **从 `@aeven/session-sync` 读取设备在线状态。** 否决：在线状态是对每 60 秒写入一次的时间戳取 150 秒窗口，未正常退出的设备会在几分钟内仍算在线，而传输连接才是传输所依赖的事实。

## 影响

workspace 的最新检查点来自离线设备时，该轮立即开始，并在本设备持有的工作树上工作；该设备连接且文件夹到达后的第一轮会应用检查点。Host 启动后 Syncthing 尚未连接到在线设备的几秒内，一轮也会不等待直接运行，下一轮再应用检查点。`tests/handoff.spec.ts` 覆盖离线、已连接和重新连接三种情况，`workspace-file-sync/tests/waits.spec.ts` 覆盖两处文件等待，`file-sync-syncthing/tests/rest.spec.ts` 覆盖连接列表。
