# Agent Note：受限读取同样约束 artifacts Host

Status: implemented

[English](2026-12-25-confined-reads-bind-the-artifacts-host.md) | 中文

## Problem

在托管 Host 上，artifacts Host 试图为 `/etc/usermin/miniserv.pem` 保存副本，而它是服务器自身的文件。会话日志按路径命名文件，artifacts Host 的定位器先于其他规则，通过 `ctx.fs` 按原样解析路径。`ctx.fs` 自身不限制读取；托管 profile 限制了文件工具、shell 和 `workspace-files`（`confineReads: true`），而定位器绕过了这三者。命名了绝对路径的会话因此可以让服务有权读取的 Host 文件作为副本存入其账户，并被搜索索引和页面标题读取器读取。

## Decision

`WorkspaceFilesService` 以 `confinesReads` 公布其设置。为 true 时，artifacts Host 的定位器只是 `workspaceFiles.locateFile`，它读取会话的工作区、账户的其他工作区和账户的 Aeven 文件夹，其余一律拒绝。不限制读取的 Host 保持原有顺序，从按原样解析路径开始。

## Alternatives considered

- **在 artifacts Host 自己的 Config 上加 `confineReads` 字段。** 否决：一个决定有两个开关就可能不一致，而不一致就是泄露。
- **只限制保存副本这一步。** 否决：搜索文本、页面标题和文件缺失检查使用同一个定位器，读取同一个文件。

## Consequences

读取账户的其他工作区不变：`locateFile` 允许。在托管 Host 上，这些位置之外的文件被列为不在本设备上，不保留副本；受限命令的 `/tmp` 是命令私有的，所以会话产出的文件不会在那里。本次改动没有审计其他解析会话所命名路径的 Host 包。
