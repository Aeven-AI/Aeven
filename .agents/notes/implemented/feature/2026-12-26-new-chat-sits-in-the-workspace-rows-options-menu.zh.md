# Agent Note：“新对话”位于工作区行的选项菜单中

状态：已实现

[English](2026-12-26-new-chat-sits-in-the-workspace-rows-options-menu.md) | 中文

## 问题

工作区行带有两个尾部按钮：新建会话和选项菜单，两者都在悬停时显示。产品负责人要求把“新对话”移入选项菜单、从行上移除，并让选项按钮显示 Lucide 的竖排省略号。

## 决定

`ProjectRowItem` 只渲染一个尾部控件，即带 `IconLucideEllipsisVertical` 的菜单按钮。对每个非托管工作区，菜单的第一项是“新对话”（`actions.newSession.tooltip`），排在工作区自身各项之前；它调用该行的 `onCreate`，在共享工作区中与原按钮的直接点按一样打开“私人或共享”的选择。没有其他操作的工作区仍会因这一项而获得菜单。

## 考虑过的替代方案

- **在菜单项之外保留行上的链接。** 否决：请求要求把它从行上移除。

## 影响

行上不再有新建会话的锚点，因此无法从行上在新标签页中打开某个工作区的新对话；行的 `newSessionHref` 属性已删除，`WorkspaceChoiceLink` 保留它自己的。
