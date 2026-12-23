# Agent Note: 云端终端能够关闭，遗留的传输文件夹不再阻止账户同步

Status: implemented

[English](2026-12-22-cloud-terminals-close-and-transfer-cleanup-never-blocks-sync.md) | 中文

## Problem

2026-12-22 的托管日志反复出现两种失败。

`Browser terminal cleanup failed: terminal cleanup failed; surviving pids: …` 对同一个已关闭的终端大约每分钟出现一次，直到 Host 重启；自 2026-12-10 起有五个终端如此，其中一个在 14 小时内失败 814 次，每个终端都保留着自己的进程。云端终端的 shell 通过 `aeven-sandbox-exec` 运行，其 Host 侧进程以沙箱用户启动其余一切。Host 无权向该用户的进程发送信号，而这种拒绝（`EPERM`）与进程退出一样被忽略。`LocalTerminalHandle` 先停止后代再停止 shell，只要有后代存活就失败，因此从未到达启动器，而沙箱中的命令正是随启动器结束而终止。

`ENOTEMPTY … .aeven-projects/.transfer/incoming` 在 2026-12-20 与 2026-12-22 的两次启动中出现，都是同一个账户。文件同步仍持有上一次运行的传输文件夹，并在 Host 删除它们时重新写入标记。这次拒绝成为该账户的准备状态，因此它的仓库在下次重启之前既不提供也不获取。

## Decision

信号因 `EPERM` 被拒绝的后代不会让拆卸在停止 shell 之前中止。接下来停止启动器，随后的清扫在仍有成员存活时依旧失败。Host 有权发送信号却仍然存活的后代，与之前一样在停止 shell 之前使清理失败。

删除传输文件夹时，如果文件夹同时又被写入，最多重新开始五次。清除上一次运行的遗留内容失败时会记录警告，账户或共享项目照常同步：这些文件夹从不续传，只占用空间。

## Alternatives considered

- **对每个终端都先停止 shell。** 否决：普通 shell 的后代随后会重新设定父进程，下一次扫描可能再也找不到它们。
- **授予 Host 向沙箱用户发送信号的权限。** 否决：启动器有意放弃所有 capability，并且本来就会结束它的命令。
- **删除之前先从文件同步中撤下传输文件夹。** 否决：这需要文件同步已就绪，账户的启动就要等待它。

## Consequences

关闭云端终端需要其后代的宽限期，如果启动器没有在第一个信号时离开，还需要启动器的宽限期。`terminal.spec.ts` 覆盖后代拒绝信号的启动器，以及比启动器更长寿的后代；`managed.spec.ts` 覆盖重新被写入的文件夹和无法删除的文件夹。在 Linux 上使用真实启动器与第二个用户时，之前的拆卸失败，而本次的拆卸成功；测试中 shell 外没有命名空间隔离。
