# Agent Note：移动的会话在每台设备上被抹除，不再出现在其副本旁边

Status: implemented

[English](2026-12-03-moved-session-erased-on-every-device.md) | 中文

## 问题

2026-12-03，所有者报告把聊天移动到其他工作区后，有时会留下两个相同的对话。`session.move` 把日志写入目标工作区中的新 Session，并用普通的 `sessionPersistence.delete` 删除源会话，而它不通知任何其他插件。因此账户同步仍在 `sessions/index` 文档中保留源会话的条目，归档在旧工作区下，账户的其他设备（包括 Aeven Cloud）也保留着各自的副本。下一次导入发现索引条目领先于已缺失的本地日志，便再次下载源会话，于是旧对话重新出现在旧工作区里，位于移动后的副本旁边。只有开启同步且聊天已发布的账户会遇到。

## 决定

`sessionPersistence.erase(id, origin, replacedBy?)` 与 `session-persistence/erased` 接受可选的 `replacedBy`，即移动写入日志的 Session，`session.move` 以它抹除源会话。删除簿记信息的监听器与删除时一样运行：投影缓存、工作区注册表、controller 的 `api-session/removed`、artifacts 缓存与搜索索引，以及会话同步。删除内容的监听器跳过被替换的 Session，因为移动后副本的日志仍指向相同的文件，对话也继续存在：memory-context 保留从中学到的记忆，working-directory、artifacts、artifact-previews、attachment-local、spill-local 与 message-feedback 保留各自的文件和记录。

会话同步把移动记录在 `sessions/index` 的 `moved` 映射中（会话 id → 替代会话 id），与 `erased` 墓碑并列，删除索引条目，并在所有检查之处把已移动的 id 视为已抹除。看到该条目的设备以 origin `synced` 和相同的 `replacedBy` 抹除其副本。在索引打开之前发生的移动与抹除一样，先保存在设备本地值中。

## 考虑过的替代方案

- **把移动记录为 `erased` 墓碑。** 已拒绝：设备会在未指明替代会话的情况下抹除副本，memory-context 会在每台设备上忘记从该对话学到的一切；读取墓碑的旧构建也会这样做。
- **保留源 id 并修改其 cwd。** 已拒绝：Session header 的 cwd 在创建时固定，移动将不得不改写每台设备上存储的 header。

## 影响

不读取 `moved` 映射的构建会保留已移动源会话的副本，并可能再次发布它，与此前所有构建相同。已移动源会话的记忆与评分仍归属于其旧 id。

## 验证

开启同步后，在开发版桌面端把一个已发布的聊天移动到其他工作区：桌面端与网页端的目标工作区中只显示一个对话，两端重新加载后旧工作区不再列出它，其记忆仍保留在记忆列表中。
