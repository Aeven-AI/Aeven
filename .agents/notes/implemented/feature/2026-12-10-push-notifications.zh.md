# Agent Note：桌面、网页和移动应用的推送通知

Status: implemented

[English](2026-12-10-push-notifications.md) | 中文

## 问题

Æven 在打开的窗口之外没有任何通知。读者启动一次长时间运行或一个机器人后，必须让窗口保持在前台，才能看到它已完成、失败或在等待回答。App Review 也要求包装网站的移动应用提供比网站更多的功能，而通知是其期望的原生功能之一。

## 决定

通知由三部分组成。

**Host 报告时刻。** `@aeven/push-notify` 以对话所有者的凭据向 Aeven API 发送 `POST /api/cloud/push/notify`。它报告四种时刻：

- **finished**：一个已完成的轮次之后，agent 进入空闲；
- **failed**：一个失败的轮次之后，agent 进入空闲，或者一次机器人运行失败；
- **needs-input**：一个审批、问题或位置请求在宽限期内无人回答，默认 3 秒；
- **bot-finished**：一次机器人运行结算并且有内容要报告。

机器人运行通过新的 `automations/run/settled` 事件报告。运行执行期间，`Automations.executesRun` 防止对话自身的空闲时刻重复报告。

**Aeven API 决定投递。** servers/node 保存每台设备的注册（`/api/cloud/push/devices/<id>`），在所有者的任一设备报告其在场于该对话时暂缓所有通知（`/api/cloud/push/presence/<id>`，70 秒过期），并向各渠道发送：

- 浏览器：使用 VAPID 密钥的 Web Push；
- iPhone 应用：使用基于令牌的密钥的 APNs；
- 桌面应用：它保持打开的连接流（`/api/cloud/push/stream`）。

API 还用账户的语言撰写通知显示的那一行。通知包含对话标题和这一行，从不包含消息内容。

**客户端注册并报告在场状态。** `@aeven/client-ui-push` 在设置 › 通用中为每台设备添加一个 **通知** 开关。它报告可见页面所显示的对话，接收桌面连接流，并从被点击的通知打开对话。service worker 显示 Web Push 投递。移动外壳以 `expo-notifications` 提供的 APNs 令牌回答页面的 `push-register` 消息，并打开被点按的对话。

**登录后通知自动打开或被询问。** 账户尚未在某台设备上做出选择时，若操作系统已允许通知，设备会直接打开通知，桌面应用总是如此。其他情况下，一个显示同一开关的模态框会在登录后的通行密钥弹窗之后询问，直到读者关闭它两次。读者的选择和拒绝次数按账户保存在设备存储中，与开关放在一起，因为权限按设备授予。

## 考虑过的替代方案

**Expo 的推送服务。** 为 iOS 和 Android 提供统一的令牌 API，但每条通知的标题都会经过第三方，并使投递依赖 Expo 的服务器。

**由客户端决定是否通知。** 页面只能在加载时通知。Host 和 API 能看到每次运行，包括已关闭浏览器的运行，或读者身在另一台设备时某个 Host 的运行。

**由 Electron 主进程保持桌面连接流。** 这样在后台模式下关闭窗口时也能通知，但需要在页面之外持有读者的 bearer。推迟到有人提出后台投递需求时再做。

## 影响

- 通知需要 Aeven API 配置 VAPID 密钥（网页）和 APNs 密钥（iPhone）；缺少时该渠道关闭，`GET /api/cloud/push/config` 会如实说明。
- iOS 只向已添加到主屏幕的页面投递 Web Push；iPhone 浏览器标签页不显示通知行。
- 桌面应用只在窗口打开时通知。
- Android 通过 Firebase Cloud Messaging 注册，见 [Android 推送](2026-12-11-android-push-fcm.zh.md)；没有 Firebase 应用的 Android 构建不注册任何内容。
