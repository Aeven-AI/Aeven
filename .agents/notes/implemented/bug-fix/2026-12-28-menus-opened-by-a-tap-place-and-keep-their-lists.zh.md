# Agent Note：轻点打开的菜单会放置并保留其列表

Status: implemented

[English](2026-12-28-menus-opened-by-a-tap-place-and-keep-their-lists.md) | 中文

## 问题

2026-12-28，触摸屏和原生应用上报告了四个菜单故障；在这些环境中，一次轻点只发送 `pointerdown`、`pointerup` 和 `click`，没有悬停事件。**Move to workspace** 显示列表后又将其隐藏：带 `closeOnPointerLeave` 的 `Menu` 在手指抬起发出的 `pointerleave` 上启动了关闭计时。在原生应用中该列表没有被放置，因为 `Menu` 只在 `mouseenter` 时记录子菜单所挂靠的行。工作区选项中的 **New chat** 让侧边栏继续盖在它所开始的对话上。输入框选项中的图片和视频模型列表先打开为空卡片，片刻后才填入内容，并且选项的一个面板仍在它们旁边开着。Move to workspace 列表还列出了回收站中的工作区，而侧边栏并不显示它们。

## 决定

- `Menu` 也在行的 `onClick` 中记录该行，让会盖住其列表的子菜单从列表顶边开始，并忽略 `pointerType` 为 `touch` 的 `pointerleave`。
- 带 `opens: true` 的 `MenuItem` 把它的行标记为 `data-opens-in-place`。`SidebarRoot` 在捕获阶段监听 `document` 上的点击，当这样的行被点击时折叠盖在对话上的栏。监听器放在 `document` 上，是因为菜单被 portal 到侧边栏之外。
- `PopupSelectController` 保留每个命令上一次的选项，下次打开时在获取期间立即显示它们。`PopupSelectView` 在 300 毫秒之后才显示等待中的卡片。
- 点击落在面板的位置之外时，`ComposerOptions` 关闭该面板。
- `ui-workspace` 的 `takesSessions` 排除托管工作区和设置了 `trashedAt` 的工作区；`moveTargets` 和 `requestWorkspaceChoice` 都使用它。

## 考虑过的替代方案

- 由原生应用的轻点发送合成的悬停事件：每个读取悬停的组件都会对一个并不存在的指针作出反应。
- 在侧边栏上使用 React 的 `onClickCapture`：在原生应用的树中，被 portal 的菜单的点击不会经过侧边栏。

## 影响

服务器上已变化的模型列表会显示之前的行，直到获取返回。带 `closeOnPointerLeave` 的菜单在触摸时保持打开，直到在外部轻点将其关闭。`atoms.client.spec.tsx`、`sidebar-root.client.spec.tsx`、`popup.client.spec.ts`、`popup-view.client.spec.tsx`、`input-bar.client.spec.tsx` 和 `workspaces-service.client.spec.ts` 各自包含其对应部分的 spec。
