---
description: "此设备上的通知：登录后的询问、设置 › 通用中的开关、暂缓通知的对话在场状态、桌面应用的通知流，以及从通知打开对话。"
kind: "package-reference"
---
# @aeven/client-ui-push

[English](README.md) | 中文

## 概述

Æven 通知的设备一侧。Host 通过 `@aeven/push-notify` 报告时刻，Aeven API 将其投递到读者已注册的设备。此插件负责五件事：

- **开关**：设置 › 通用中的 **通知** 行，每台设备、每个账户各一个。打开时会请求操作系统的权限，并在 `/api/cloud/push/devices/<id>` 下注册此设备。各渠道的注册方式不同：浏览器为 service worker 注册其推送订阅，移动应用注册其操作系统的推送令牌，iOS 上为 APNs 令牌，Android 上为 Firebase Cloud Messaging 令牌（通过 `window.avnMobile` 的 `push` 能力），桌面应用注册自身。Brave 在其“使用 Google 服务进行推送消息”设置关闭时拒绝网页推送；在 Brave 中打开开关会弹出一个说明该设置的对话框。关闭时移除注册。注册在每次启动时更新，因此轮换后的令牌会到达 API。通知无法到达的页面不显示该行，例如主屏幕网页应用之外的 iPhone 或 iPad 页面：Safari 标签页，或主屏幕网页应用用来显示其他网站的浮层，那里的每次权限请求都会被拒绝。
- **登录后的询问**：账户尚未在此设备上设置开关时，已登录页面的每次启动都会处理它。操作系统已允许通知时，设备不经询问直接打开通知。桌面应用总是允许，浏览器在读者允许该站点后也会允许。否则，在三秒内没有其他对话框出现后，会弹出一个询问的模态框，因此它排在登录后的通行密钥弹窗之后。点击其 **开启** 按钮后，操作系统一允许通知，模态框就会关闭；注册在其后完成，暂时无法完成的注册（例如尚无推送令牌的 iPhone）会在下次启动时再次运行。点击其 **关闭** 按钮或以其他方式关闭模态框，记为一次拒绝；两次之后，该账户在该设备上不再弹出询问。浏览器拒绝该站点的通知，或部署没有可供浏览器订阅的 Web Push 密钥时，也不会弹出。
- **在场状态**：页面可见且其窗口获得焦点时，它每 30 秒以及对话切换时向 `/api/cloud/push/presence/<id>` 报告所显示的对话。页面隐藏或失去焦点时（例如桌面窗口位于其他应用之后）移除报告。在移动应用中只要可见即可，因为其 web view 在点击之前不一定报告焦点。读者正在某台设备上查看某个对话时，API 会暂缓所有关于该对话的通知，开关关闭的设备也是如此。
- **桌面投递**：开关打开时，桌面应用保持 `/api/cloud/push/stream` 连接。它通过页面的 `Notification` API 将每次投递显示为系统通知。
- **打开对话或邀请**：点击通知会打开其对话；关于共享工作区或对话邀请的通知会询问是否加入（`invitation/open`）。点击以 service worker 的 `aeven-push/open` 消息、移动应用的 `aeven:push-open` 事件或桌面通知自身的点击到达。

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="model-experience"></a>
## 模型体验

None, as this package is a browser-side notification setting and Aeven API registration that registers nothing model-facing.

#### KV Cache effect

无；本包既不组装也不发送提供方请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **桌面应用只在运行时通知**：投递依赖页面的连接流，因此后台模式下关闭窗口时不显示通知。
- **Android 需要 Firebase 构建**：未设置 `AEVEN_ANDROID_GOOGLE_SERVICES_FILE` 构建的 Android 应用没有 Firebase 应用，回答 `unavailable`。
- **纯 http 上的浏览器收不到推送**：service worker 只在 https 下注册，因此局域网地址或本地开发服务器上的页面会显示该行，但无法订阅。
- **不发布不变量配套** — 不发布不变量配套，因为开关、在场状态和连接流都只是单个页面对 Aeven API 的请求，注册和投递决定由 API 负责。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

设计：`.agents/notes/implemented/feature/2026-12-10-push-notifications.md`。

</details>
