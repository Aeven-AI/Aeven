# Agent Note：到达一个对话只读取一个对话

Status: implemented

[English](2026-12-28-one-arriving-conversation-reads-one-conversation.md) | 中文

## 问题

2026-12-28，托管 Host 存有约 2,000 个对话；剖析显示，在一台桌面端与它同步且无人访问时，其主线程会出现最高 56% 的突发占用。每个从桌面端到达的对话都会把全部已存储对话列出两次：`host-artifacts` 运行一次完整的搜索索引更新，`workspace` 遇到其 header 索引中没有的 Session id 时读取全部 header。一次列出要对每个对话执行一次 `readdir` 和一次 `stat`。每次重启后，`session-sync` 还会把账户的每个已存储对话解析成事件并再次序列化每个事件，以判断其中是否引用了另一台设备请求的附件；重启两分钟后，这一遍占主线程工作量的一半。

## 决定

- `host-artifacts`：实时列表变化和 `session-persistence/stored` 会指明它们的 Session。一次完整更新完成之后，索引用 `sessionPersistence.snapshot(id)` 读取并索引该 Session；存储中已没有它时则将其移除。`list` 和 `search` 仍会启动完整更新，未经通知就离开存储的 Session 由它发现。
- `workspace`：`readSessionHeader` 未命中时用 `sessionPersistence.snapshot(id)` 只读取那一个 header。
- `session-sync`：后端声明 `supportsRawArtifacts` 时，`citedByAccount` 搜索 `readRaw` 给出的对话存储文本，否则搜索解析出的事件。附件 id 在存储文本中的写法与在序列化事件中完全相同。

## 考虑过的替代方案

- 把一次列出保存在内存中并复用一段时间：每个读取者都会晚这段时间才看到已存储的对话，而过期后的第一个读取者仍要承担整次列出。
- 跨重启保存 `citedByAccount` 对未引用任何附件的对话的记录：这是第二个需要与日志保持一致的文件，而读取存储文本已让这一遍变得便宜。

## 影响

在第一次完整搜索索引更新完成之前发生变化的已存储 Session，由下一次完整更新索引，而不是立即索引。对话的存储文本可能包含之后的读取会隐藏的事件；只被这类事件引用的附件仍会发布给拥有该日志的账户。`list.spec.ts`“makes a conversation that ran elsewhere searchable without listing every stored conversation again”、`workspace.spec.ts`“reads a session it has not seen where it is stored, without listing every stored session”和 `session-sync.spec.ts`“searches the stored text of a conversation for a requested attachment where the backend keeps one”在此前的代码上失败。
