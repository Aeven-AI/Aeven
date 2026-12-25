# Agent Note：读不了的产出文件被拒绝，而不是终止进程

Status: implemented

[English](2026-12-25-an-unreadable-produced-file-is-refused-not-fatal.md) | 中文

## Problem

托管 Host 在二十分钟内自行退出了数次，每次都中断所有正在运行的 turn。日志末尾是 `Unhandled 'error' event` 和 `ReadStream` 上的 `EACCES: permission denied, open '/etc/usermin/miniserv.pem'`。

`packages/attachment/attachment-local/src/files.ts` 中的 `saveProducedFileObjects` 把 `createReadStream(path)` 交给 `publishStream`，后者先准备暂存文件，然后才读取这个流。自行打开路径的流在打开失败时发出 `error`；此时还没有读取方，Node 把它作为未捕获异常抛出。`stat` 对进程无权读取的文件也会成功，所以大小检查拦不住。artifacts Host 对会话展示的每个文件调用它，并在每次重启后重试，因此退出反复发生。

## Decision

`saveProducedFileObjects` 在它的 `try` 内用 `open(path, 'r')` 打开文件，从该句柄读取流，之后关闭句柄。打开失败现在以 `ATTACHMENT_WRITE_FAILED` 拒绝，artifacts Host 本来就把它当作不保留副本的文件。

## Alternatives considered

- **给流挂一个 `error` 监听器。** 否决：失败仍需经由第二条路径到达调用方，而迭代本身已经报告读取错误。
- **先用 `access(path, R_OK)` 检查权限。** 否决：文件可能在检查与打开之间变化；打开本身就是检查。

## Consequences

Host 进程无权读取的文件不保留副本，会话继续。[受限读取同样约束 artifacts Host](2026-12-25-confined-reads-bind-the-artifacts-host.zh.md) 让限制读取的 Host 上的 artifacts Host 根本不再解析这类路径。
