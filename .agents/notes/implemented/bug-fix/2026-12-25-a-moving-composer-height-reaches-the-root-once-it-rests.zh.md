# Agent Note：变化中的输入区高度在静止后才写到根元素

Status: implemented

[English](2026-12-25-a-moving-composer-height-reaches-the-root-once-it-rests.md) | 中文

## Problem

`ConversationRoot` 通过 `ResizeObserver` 把输入区测得的高度作为 `--avn-composer-seat-height` 写到根元素上。待办折叠会让该高度变化 360 毫秒，因此每次报告都重写该属性：桌面浏览器中 33 次，原生客户端中 10 次。根元素上的继承自定义属性会让对话记录的每个元素重新计算样式，长对话中折叠出现卡顿。同一文件此前已因同样原因从根元素移除过列宽属性。

## Decision

在输入区处结束的图层 `.viewChrome` 自己接收每一个高度，只让该图层重新计算样式。根元素在输入区保持某个高度 `SEAT_REST_MS`（120 毫秒，长于任一客户端中一次折叠的两次报告之间的间隔）之后才接收它，此时移除图层自己的值。首次测量立即写到根元素。

## Alternatives considered

- **等待输入区内的 `transitionend`。** 否决：草稿换行会在没有过渡的情况下改变高度，而输入区内的组件属于其他插件。
- **只用 transform 做折叠动画。** 这里没有做：对话记录的底边跟随折叠，输入区、它的填充和对话记录需要一个协调的动效。

## Consequences

通过根元素的值为输入区留出空间的页面（轨迹账本、灵感、已创建）会晚 120 毫秒看到变化后的高度。在 Android 模拟器上每次折叠只写一次根元素，三轮没有迟到的帧；带此改动的 Web 尚未看过。
