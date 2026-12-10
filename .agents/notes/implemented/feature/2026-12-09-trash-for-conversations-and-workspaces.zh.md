# Agent Note：删除的对话与 workspace 进入保留 14 天的回收站

Status: implemented

[English](2026-12-09-trash-for-conversations-and-workspaces.md) | 中文

## 问题

删除对话会立即在账户的所有设备上抹除它，因此误删只能从服务器备份中撤销。删除 workspace 会移除其登记，且无法找回。

## 决策

删除会把对话或 workspace 移到回收站，与 Google Drive 一样；回收站保留它 `trashDays`（默认 14 天），之后才永久删除。

- workspace 注册表拥有回收站。回收站中的会话以 `trashedSessions`（会话 id 到移入时间）存放在领域全局状态中；回收站中的 workspace 在自己的记录上记下 `trashedAt`。与归档集合一样，回收站不改动 workspace 账本，因此恢复的条目回到原位。
- 回收站通过 workspaces 文档在账户的各设备之间传递：会话用 `trashed` 映射，workspace 用 `trashedWorkspaces` 映射，最近一次移入或恢复胜出。workspace 标记使用独立映射，否则另一台设备发布的过时记录会还原记录字段。
- 注册表在启动时以及每隔 `trashSweepMs` 检查回收站。期满的 workspace 照旧经过 `delete(id)`：其会话被归档，文件夹与日志保留。期满的会话通过 `workspace/trash-expired` 宣告；会话控制器沿 `session.delete` 使用的同一路径逐个抹除，无法抹除的会话留在回收站，下次再宣告。
- `session.trash` 拒绝 `session.delete` 拒绝的内容（子代理的会话、带已发布应用的会话），因此已发布应用对话框仍在删除手势时出现。正在运行的回合会被停止。
- 侧边栏仿照“已归档”：视图选项中的“显示已删除”、位于末尾“已归档的对话”之上、带“清空回收站”的“已删除的对话”分组、workspace 的“恢复”与“永久删除”，以及回收站中对话的只读“恢复”栏。“移到回收站”、“永久删除”与“清空回收站”都会先询问；“移到回收站”的确认记录在[弹出层与对话框动效 Agent Note](2026-12-10-popup-and-dialog-motion.zh.md)中。

## 考虑过的替代方案

**回收站也删除应用。** 应用没有自己的删除操作；应用的站点随其对话被抹除而移除，因此对话回收站已覆盖它。

**workspace 期满时抹除其会话。** 删除 workspace 从不删除会话；回收站保留这一规则，而不是把登记删除变成数据删除。

**用回收站对话框或页面代替侧边栏分组。** 用户要求一个像“已归档”那样可显示和隐藏的分组。

## 后果

- 回收站中的对话在期满前保留其日志、记忆与文件，因此存储空间比以前晚 14 天释放。
- 期满 workspace 的会话进入“已归档”，而不是回收站。
- 清理在账户的每个 Host 上运行；第一个抹除会话的 Host 照旧发布抹除，其他 Host 在 `session-persistence/erased` 时把它从自己的回收站中移除。
