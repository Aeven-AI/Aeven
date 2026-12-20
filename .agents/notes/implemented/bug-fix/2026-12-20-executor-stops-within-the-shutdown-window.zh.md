# Agent Note：执行器在关闭时限内停止

Status: implemented

[English](2026-12-20-executor-stops-within-the-shutdown-window.md) | 中文

## 问题

托管 Host 的每次重启都以 `shutdown: the application did not finish disposing within 5000 ms; exiting; still stopping: ExecutorSubprocessRuntime` 结束，随后 systemd 杀死辅助进程及其空闲启动器。[`@aeven/subprocess-executor`](../../../../packages/subprocess/subprocess-executor/README.zh.md) 的销毁只通过关闭通道来结束辅助进程。有消息正在到达时，Node 会推迟关闭并等待下一条消息，而辅助进程用多条消息交出启动器，因此实际停止时关闭往往从未生效。辅助进程继续运行并补充启动器池；又因为只有辅助进程的报告或其结束才能让命令得到结果，运行时一直等待进程早已结束的命令。第一个故障背后还有第二个：辅助进程向刚刚离开的 Host 写入时，会因未处理的 `write EPIPE` 而崩溃。

## 决定

`Executor.close` 向辅助进程发送 `SIGTERM`，辅助进程随即杀掉空闲启动器并退出；一秒后仍在运行则将其杀死。通道也会关闭，但没有任何环节依赖它。Host 会保持对正在关闭的辅助进程以及命令进程组轮询的引用，因此会一直运行到每条命令都得到结果。辅助进程无法送达消息时，会像断开连接时一样结束。

## 考虑过的替代方案

**提高关闭时限**被否决：等待没有终点，任何时限都会达到。**不等待辅助进程就为运行中的命令给出结果**被否决：辅助进程仍会带着启动器比 Host 存活更久。

## 影响

销毁耗时等于命令结束所需的时间：服从 `SIGTERM` 的命令只需数毫秒，不服从的命令则需其宽限期。在销毁前最后一刻启动的命令可能会与空闲启动器一起被杀死，而得不到宽限期。
