# Agent Note：删除会话会抹除与其相关的一切记录

Status: implemented

[English](2026-12-03-delete-session-erases-everything.md) | 中文

## 问题

会话可以归档，但从来无法删除。归档只隐藏该行并保留日志，因此用户想要删除的对话仍留在每台设备上、搜索中、记忆里以及它生成的文件中。

## 决策

所有者于 2026-12-03 要求在侧边栏 Session 菜单中加入删除会话操作，位于仍为最后一行的归档上方，经对话框确认后删除该会话中的一切。被问及范围时，所有者选择在账户的所有设备上一并删除在其中学到的记忆、它的上传与生成文件，以及它写入 chats 文件夹的文件。

`session.delete`（session-controller）先停止正在运行的轮次与该会话的 live 子代理，然后对其下的每个子代理对话以及该会话调用 `sessionPersistence.erase`。`erase` 读取日志、删除它，并携带 header、事件与来源发出 `session-persistence/erased`。每个保存会话记录的插件都在该事件上删除自己的记录，因此不存在一份会过时的集中存储清单：

- **列表：** 投影缓存忘记该记录，工作区注册表忘记该会话及其同步的归档标记，每个 controller 转发 `api-session/removed`。
- **其他设备：** session-sync 在账户的 sessions 索引中写入墓碑（`erased` map）；每台设备以来源 `synced` 抹除自己的副本，被墓碑标记的 id 不会再被导入、归档到工作区或发布。
- **记忆：** 记忆 provider 忘记所有来源为该会话的记录。
- **反馈、溢出、预览：** message-feedback、spill-local 与 artifact-previews 删除该会话的记录。
- **文件：** attachment-local 在没有任何剩余的已存储或 live 日志引用时，删除日志中出现的每个附件；working-directory 删除日志记录在账户 chats 文件夹内创建的文件，绝不删除文件夹之外的内容。

fork 是独立的会话，会被保留。移动会话时以指向移动后副本的 `replacedBy` 抹除源会话，从而保留该副本所用的记录（[笔记](../bug-fix/2026-12-03-moved-session-erased-on-every-device.zh.md)）。

## 考虑过的替代方案

- **由一个 controller 方法调用每个存储。** 已拒绝：每新增一个逐会话存储都必须加到那里，而另一台设备上的同步抹除又需要同一份清单。
- **复用 `session/disposed` 或 `api-session/removed`。** 已拒绝：两者都表示会话不再 live，而每次空闲释放都会发生。

## 影响

对话框说明删除是永久的并作用于所有设备。附件引用证明扫描会在每次抹除时读取 Host 上的每个已存储日志，在拥有许多账户的 Host 上较慢。流在中继上的副本仍以加密形式保留，墓碑永不清理，命令未声明的输出文件会留在 chats 文件夹中；session-sync、attachment-local 与 working-directory 的 README 列出了这些限制。

## 验证

删除一个带有子代理、一次上传以及 chats 文件夹中一个生成文件的会话：该行从本设备与账户另一台设备的侧边栏中消失，搜索找不到任何内容，记忆列表中没有它的记录，文件从 chats 文件夹中消失，重启任一设备后会话也不会回来。
