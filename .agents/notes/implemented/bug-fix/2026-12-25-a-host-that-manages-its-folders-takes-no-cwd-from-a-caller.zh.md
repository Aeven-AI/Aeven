# Agent Note：自行管理文件夹的 Host 不接受调用方指定的 cwd

Status: implemented

[English](2026-12-25-a-host-that-manages-its-folders-takes-no-cwd-from-a-caller.md) | 中文

## Problem

`session.create` 接受 `cwd`。没有指定工作区时，`SessionCommandController.create` 原样传递它，目录不存在就被创建，并成为会话记录的目录。在托管 Aeven 上，`working-directory` 以 `folders: false` 运行，未归档会话记录的目录就是它的工作区根。因此已登录的调用方可以指定 Host 的任意目录：`workspace-files` 把读取限制在该根之内并提供其下的内容，而按工作区根路径选择账户的 `sandbox-jail` 会把另一个账户的文件夹开放给该会话的命令。没有任何客户端界面发送 `cwd`；该 Remote 却接受任何调用方给出的值。通过阅读代码发现；没有在线上 Host 上尝试。

## Decision

`WorkingDirectoryService` 以 `folders` 公布其设置。服务为 `false` 时，`create` 在创建任何东西之前以 `gateway/bad-request` 拒绝带 `cwd` 的请求。`workspace-controller` 出于同样的原因，已经在这样的 Host 上拒绝调用方指定的文件夹。

## Alternatives considered

- **在 `session-controller` 上再加一个 `folders` 字段。** 否决：一个决定有两个开关就可能不一致。
- **当工作区根所属账户不是会话自己的账户时，在 `sandbox-jail` 中也拒绝。** 本次未做：单独共享的聊天可能在其所有者的文件夹中运行成员的命令，这一点尚未追查。追查之后它仍是值得加上的第二道检查。

## Consequences

在托管 Aeven 上，会话创建于工作区或 Host 为其账户管理的文件夹，绝不创建于调用方指定的目录。有文件夹的 Host（如桌面端）不变。此前以这种方式创建的会话保留其记录的目录；线上 Host 上是否存在这样的会话没有检查。
