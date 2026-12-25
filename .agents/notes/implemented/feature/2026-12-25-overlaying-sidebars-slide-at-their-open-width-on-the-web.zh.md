# Agent Note：覆盖对话的侧边栏在 Web 上也以展开宽度滑动

Status: implemented

[English](2026-12-25-overlaying-sidebars-slide-at-their-open-width-on-the-web.md) | 中文

## Problem

侧边栏覆盖对话时（宽度不超过 1024px，以及框架标记 `data-rightbar-overlay` 的任何地方），Web 让它从零变宽，每一帧都要重新布局该列。原生客户端另有一套附加规则：保持展开宽度，用 transform 移动该列。两个客户端的动效因此不同；产品负责人要求 Web 采用原生的动效，并且正在关闭的侧边栏在边缘移动十分之一之前，其上的内容就应消失。

## Decision

滑动规则写在两个客户端都读取的 `SidebarRoot.module.css` 和 `SidebarRightRoot.module.css` 中：内容列保持展开宽度并平移，行在其中反向平移，使移动的边缘在原地露出它们，面板与主体淡入淡出。关闭时，主体、搜索和标题图标以线性曲线在 `duration * 0.045` 内淡出：滑动曲线 `cubic-bezier(0.32, 0.72, 0, 1)` 在 4.2% 的时间后走完十分之一的行程。打开时保留在滑动 40% 之后开始的淡入。折叠的左侧边栏的标题位不接收指针输入，因为它们现在不可见地位于对话栏之上。原生样式表只保留 Web 无法表达的内容：`slides-off`、模糊块和右侧面板的指针输入。

## Alternatives considered

- **保留两套规则。** 否决：两个客户端已经出现过一次偏差。
- **与滑动曲线绑定的较慢关闭淡出。** 否决：在该曲线上边缘几乎立刻到达 90%，随曲线淡出的内容此时仍有一半可见。

## Consequences

在 1024px 以上、左侧边栏占据一列的地方没有变化。左侧边栏在线上页面 500px 宽度下做过原型；右侧边栏和最终规则只在原生客户端的 Android 模拟器上看过，每一帧都准时。
