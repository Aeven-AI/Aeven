# Agent Note：桌面端的包事务在 worker 线程中运行

Status: implemented

[English](2026-12-06-desktop-package-transactions-run-in-a-worker-thread.md) | 中文

## Problem

`DesktopProjectManager` 把每个包事务都放在 Electron 主线程上运行。更新启动与后台版本准备会对 1.25 GB 的 seed 计算哈希、解包 1.1 GB 的存储归档、复制 80 MB 的 tarball、用 `rmSync` 删除整棵 profile 目录树，并用同步的目录遍历与 SQLite 调用收集存储。2026-12-06 在所有者的 Mac 上测得：每次激活都要删除的 rollback profile 有 34,301 个条目（1.4 GB），存储遍历 25,326 个对象耗时 214 ms，对 360 个 tarball 计算哈希耗时 130 ms。这些操作运行期间，窗口、菜单、IPC 处理器、浏览器扩展桥以及 Host 的代理查询都在等待。每个新步骤都必须写成主动让出事件循环的形式，没有这样写的步骤会让启动画面卡住。

## Decision

每个事务都在自己的 worker 线程中运行。`DesktopReleaseTransactions`（`apps/desktop/src/release-transactions.ts`）是主线程的入口：`recover`、`applyRelease` 与 `prepareRelease` 各自以路径、运行时可执行文件和调用内容作为 `workerData` 启动 `release-worker.ts`，worker 运行未作改动的 `DesktopProjectManager`。后端生命周期钩子需要主线程拥有的 Host 进程，因此 worker 通过消息请求 `healthCheck`、`beforeActivate` 与 `afterActivate` 并等待答复；`progress` 是单向消息。错误以结构化克隆的形式双向传递。worker 在发出最后一条消息后关闭端口并自行结束，因此它的控制台输出能够送达。

profile 已是 seed 版本的启动不会启动 worker：`DesktopProjectManager.holdsRelease` 在主线程上读取 `applyRelease` 在持锁时比较的同一批小记录，`recover` 只在存在激活日志时才启动 worker。

worker 是线程而不是进程，因此包事务锁中的 `process.pid` 仍然指向 Electron 进程，陈旧锁检查保持不变。

worker 的打包产物（`lib/release-worker.js`）包含全部依赖，并列入 `asarUnpack`。`DesktopReleaseTransactions` 把路径中的 `app.asar` 改写为 `app.asar.unpacked`，因此线程加载的是普通文件，不从归档中解析任何模块。

同一变更还把 `removeOwnedDirectory` 改为异步，把为退出错误保留的 Host stderr 限制在 64 KiB（`hostStderrTail`），让 native host 的行传输只在新到的数据块中查找换行符，并收集无人引用的 tarball integrity 目录（[存储收集](../bug-fix/2026-11-16-desktop-store-collection.zh.md)）。

2026-12-06 用构建出的 worker 在 Electron 45.5.0 中针对已安装的 0.3.81-alpha seed 和空的 home 运行，首次安装耗时 35.3 秒；主线程上 10 ms 的定时器最多只迟到 19.1 ms。

## Alternatives considered

**把每个同步调用改为异步形式**：仍然只有一个线程，但 SHA-256 与 SHA-512、tar 解析和 `node:sqlite` 依旧分片运行在这个线程上，之后的每个步骤也都必须同样小心地编写。

**使用 Electron 的 `utilityProcess`**：能隔离崩溃，但锁记录的进程将不同于实例锁的 owner，钩子仍需要同样的消息协议，而事务没有任何需要独立进程的 Chromium 依赖。

**让快速路径也在 worker 中运行**：只有一条代码路径，但每次启动都要付出一次 worker 启动的代价，只为得知没有内容需要安装。

## Consequences

事务中的停顿不再表现在窗口上。启动画面的进度行和三个钩子是一次更新在主线程上的全部工作。快速路径不取锁，因此 profile 已是当前版本的启动在其他进程持有包事务锁时不再失败。测试通过 `tsx/esm` 从源码运行 worker（`DesktopReleaseWorkerLaunch.execArgv`）；从打包后的应用加载解包的 worker 没有自动化测试覆盖，需在打包构建上验证。
