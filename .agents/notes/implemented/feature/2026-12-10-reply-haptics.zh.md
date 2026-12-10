# Agent Note：手机上 Æven 回复流式出现时轻触

Status: implemented

[English](2026-12-10-reply-haptics.md) | 中文

## 问题

读者希望在 Web 客户端和移动应用中，Æven 书写回复时有振动，并由一个默认打开的设置控制。iPhone 浏览器没有 Vibration API，网页也无法直接调用 iPhone 的触感引擎。

## 决定

`@aeven/client-ui-conversation` 跟随屏幕上对话的事件窗口。页面可见时，每追加一个带非空 `text-delta` 的 `assistant/chunk` 就轻触一下，每 90 毫秒最多一次。设置 › 通用中的 **Æven 回复时振动** 开关可以关闭它；开关按设备保存在本地存储中，在读者关闭之前一直打开。只有能够轻触的地方才显示该行：

- 移动应用：其 `haptics` 能力在收到 `haptic` 桥接消息时，通过 `expo-haptics` 播放系统的选择触感；
- 具备 Vibration API 的浏览器（包括 Android）：在粗指针设备上振动 10 毫秒；
- iPhone 上的 WebKit：在 `<input type="checkbox" switch>` 切换时播放选择触感，因此轻触会点击一个隐藏的开关。

## 考虑过的替代方案

**读者每次按键轻触一下。** 它对应的时刻不对：读者想感受到回复的到来，而 iOS 已把键盘触感作为系统设置提供。

**每个文本增量轻触一次。** 回复每秒会流出许多增量；间隔短于 90 毫秒的轻触会糊成一阵嗡嗡声。

**只用原生触感。** 应用的原生途径不需要网页技巧，但 iPhone 和 Android 浏览器将什么也得不到。

## 影响

- 在读者与页面交互之前，Android 的 Vibration API 和 WebKit 的开关触感可能拒绝轻触；回复跟在发送的消息之后，因此实际中页面已有这次交互。
- 模拟器不播放触感，因此轻触要在手机上检查。
