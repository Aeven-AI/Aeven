# Agent Note：会话操作位于对话的选项菜单

Status: implemented

[English](2026-12-06-session-actions-in-conversation-menu.md) | 中文

## 问题

2026-12-06，用户要求把左侧边栏每个 Session 旁的选项移到对话的选项菜单，顺序为重命名、分叉会话、导出会话、删除会话、归档会话、选择桌面设备、移动到工作区，并从侧边栏行中移除这些选项。同一天，用户还要求侧边栏的新会话链接和 `sidebar.nav` 行随 Session 列表一起滚动，顶部渐隐位于搜索行下方。

## 决定

对话导航栏的选项控件（`ui-conversation` 的 `NavigationOptions`）在视图行之前按上述顺序列出 Session 的操作。空白 Session 不显示重命名、分叉、删除和归档；正在运行且尚无持久化标题的 Session 也暂不显示重命名；已归档的 Session 不显示归档。`ui-workspace` 中的 Session 行不再带操作菜单。重命名表单和永久删除确认框仍由 Workspace 浏览器持有，它响应 `UiWorkspace.requestSessionDialog` 打开它们；这是一个携带 `dialog: 'rename' | 'delete'` 的请求通道。侧边栏外壳的主体（`ui-sidebar` 的 `.sideContentInner`）是该栏唯一的滚动区域，底部区域固定，两个渐隐都由外壳持有。

## 考虑过的替代方案

**在 `ui-conversation` 内再做一份重命名表单和删除确认框。** 空标题规则和删除进行中的状态会出现两份并逐渐不一致；向已经持有它们的区域发出请求，可以让每样只保留一份。

## 影响

Session 的操作只对当前打开的对话可用，要操作另一个 Session 需要先打开它。“已归档的对话”分组中的 Session 通过其对话的“取消归档”栏恢复。Workspace 浏览器的接口不再包含 `forkSession`、`archiveSession` 和 `unarchiveSession`。
