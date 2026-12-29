# Agent Note: Host 记录只在 Host 锁被持有时有效

Status: implemented

[English](2026-12-29-a-host-record-counts-only-while-the-host-lock-is-held.md) | 中文

## 问题

2026-12-29，一位用户重启 Mac 后桌面应用无法启动：“Aeven could not start”，`the existing Aeven Host (pid 716) did not become ready; stop that Host before starting another`。机器重启会在不执行销毁流程的情况下结束 Host，因此 `runtime/host.json` 保留下来。`liveHostLease` 仅凭 `isHostProcessAlive(pid)` 判断该记录。重启后进程 id 716 属于一个系统程序，于是 `planDesktopBackend` 把该记录当作一个不应答的 Host，等待 30 秒后拒绝启动。此后每次启动都以同样方式失败，直到手动删除该文件。`claimOrAttachHost` 有同样的缺陷：它持有内核锁，却仍等待记录中指明的进程。

## 决策

Host 从启动到停止一直持有内核锁 `runtime/host.lock`，进程结束时内核释放该锁。因此 `liveHostLease` 只在记录的进程 id 正被使用且锁被持有时返回该记录；它通过取得并释放锁来检验。`claimOrAttachHost` 一旦持有锁就写入自己的记录，无论发现什么记录。

`planDesktopBackend` 不再因为桌面启动的 Host（`lifetime` 不是 `foreground`）持有锁却不应答，或被要求为新版本停止却未停止，而拒绝启动：`waitMs` 用尽时，它以 SIGKILL 结束该进程，等待 `endWaitMs`（5 秒）让其消失，然后启动自己的 Host。用户无法按进程 id 停止 Host，因此拒绝启动会让他们没有窗口。`foreground` Host 属于终端，仍会拒绝启动。

## 考虑过的替代方案

- **把 `startedAt` 与机器启动时间比较。** 它覆盖重启，但不覆盖机器持续运行时被重新分配的 id，并且依赖会被用户或时间服务器更改的系统时钟。
- **把进程的启动时间或命令行与记录比较。** 每个平台需要不同的系统调用，而且仍只是推断锁已直接表明的事实。
- **在壳退出时删除记录。** 壳不拥有该记录，而机器重启根本不执行销毁流程。

## 后果

以这种方式结束的 Host 不执行销毁流程，因此它仍在运行的回合会丢失，其记录保留到下一个 Host 替换它为止。检验锁的读取方会瞬间持有它；恰在此刻启动的 Host 在其轮询间隔后重试。无法打开锁文件的读取方会得到错误；`planDesktopBackend` 将其视为没有 Host 并启动一个，后者随后在同一文件上以自己的消息失败。`host-lease.spec.ts` 和 `attached-host.spec.ts` 各有一个 spec，写入带有存活的外部进程 id 且锁空闲的记录；两者在之前的代码上都失败。
