# Agent Note：共享工作区中的对话提供“成员”

Status: implemented

[English](2026-12-12-chat-members-in-shared-workspaces.md) | 中文

## 问题

在共享工作区中，对话的 ⋯ 菜单不显示“成员”。[`chatSharingOf`](../../../../packages/host/project-offer/src/index.ts) 对共享工作区中的每个对话，以及项目类型为 `workspace` 的项目对话，都返回 `shareable: false`。在工作区共享之前创建的对话仍归其所有者私有，且没有任何操作能共享它：`shareChat` 拒绝它，`sessionController.move` 也拒绝把对话移入已包含它的工作区。加入该工作区的成员能看到其文件，却看不到共享之前创建的任何对话。

## 决定

- `chatSharingOf` 对对话项目的每位成员返回 `shareable` 及项目 id，无论项目类型；[Together 对话框](../../../../packages/client/ui-workspace/src/client/rows/TogetherDialog.tsx)只让所有者和管理员更改角色和发出邀请。调用者自己的、在共享工作区中但尚不是项目对话的对话返回 `shareable`，不带项目。
- [`shareChat`](../../../../packages/host/project-offer/src/index.ts) 就地共享这类对话：`sessionController.move({ shared: true })` 移入其所在的工作区，以新的 id 复制完整日志并带上该工作区的项目，再清除私有的源对话，与共享移入其他工作区的做法相同。
- [`SessionCommandController.move`](../../../../packages/api/session-controller/src/commands.ts) 在移动会共享对话时接受同一工作区；普通移入同一工作区仍被拒绝。
- [ui-workspace](../../../../packages/client/ui-workspace/src/client/index.ts) 的“成员”邀请对对话把 `already-member` 视为完成：对话共享后，项目成员能读取项目的每个对话。

## 考虑过的替代方案

**共享工作区时共享所有已有对话。** 所有者想保持私有的对话会在没有选择的情况下送达每位成员。

**单独的“与项目共享”菜单项。** “成员”菜单项已在首次邀请时把工作区之外的对话共享出去；在同一菜单项上就地共享，使向对话添加成员只有一个操作。

## 影响

- 就地共享对话会给它新的 id，与每次共享移动相同；读者的客户端会打开替代对话。
- 项目对话的任何成员都能打开其“成员”对话框；只有所有者和管理员能看到更改它的控件。
