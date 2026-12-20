# Agent Note：停止的 Host 会退出

Status: implemented

[English](2026-12-20-a-stopped-host-leaves.md) | 中文

## 问题

预览浏览器已打开约 15 秒的 Host 在收到停止信号后会 dispose 所有插件，随后一直不退出。已安装的 Chrome 会在这段时间后启动 Google 的更新程序。更新程序在 Chrome 结束后继续运行并继承它的输出管道，而 Host 仍在读取这些管道；打开的管道会使 Node 进程继续运行。5 秒期限没有起作用，因为 dispose 一完成它就被取消了。此外，dispose 不等待浏览器关闭，而 Puppeteer 自带的信号处理器会立即杀死浏览器，收到 `SIGINT` 时还会在未经 dispose 的情况下结束 Host。Host 停止时仍在启动的浏览器会让 dispose 一直等到它启动完毕，而仅仅结束它还不够：浏览器在启动途中结束时，Puppeteer 的 `launch` 可能永远不会完成；`newPage` 则会为一个不可能出现的标签页等待 30 秒，其定时器使进程继续运行。

## 决策

[`PreviewBrowser`](../../../../packages/host/artifact-previews/README.zh.md) 与 Motion 审查在浏览器结束后释放它的管道，并关闭 Puppeteer 的信号处理器；dispose 会等待浏览器关闭，并结束仍在启动的浏览器。浏览器被结束后，两者都不再等待它的工作（`untilEnded`），并通过接受中止信号的 Puppeteer `waitForTarget` 打开标签页（`openTab`）；这两个函数都由 `@aeven/motion-hyperframes/browser` 导出。停止之后仍短暂继续的截图不会再启动文件夹服务器，否则没有任何代码会关闭它。更新程序本身不受影响：它属于已安装的 Chrome。收到信号后，[CLI 的关闭期限](../../../../apps/cli/reference/README.zh.md)在进程真正退出前一直有效。期限本身不会让进程继续运行；到期时，它会先列出仍打开的句柄类型，再强制退出。

## 考虑过的替代方案

**dispose 结束后立即退出**被否决：原生扩展在自然退出期间完成清理。**只释放这些管道**被否决：任何插件或依赖都可能遗留打开的句柄，监督进程随后会等到它自己长得多的期限。

## 影响

正常停止的行为不变。没有收到信号而完成的运行仍会等待其打开的句柄，因此输出会完整写出。
