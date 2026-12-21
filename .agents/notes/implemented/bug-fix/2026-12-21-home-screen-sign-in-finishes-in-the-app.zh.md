# Agent Note：iPhone 主屏幕网页应用中的登录在应用内完成

Status: implemented

[English](2026-12-21-home-screen-sign-in-finishes-in-the-app.md) | 中文

## 问题

添加到 iPhone 主屏幕的 chat.aeven.io 作为网页应用运行，其范围是它自己的来源。通行密钥登录会前往 `aeven.io/oauth/passkey`，iOS 在一个浮层中打开它，而重定向回 `chat.aeven.io/oauth-result/…` 也加载在这个浮层里。浮层完成了登录并询问通知，而 iOS 在那里拒绝每一次权限请求，所以“开启”毫无作用。后面的应用停在通行密钥界面，按钮一直转圈，直到读者关闭整个应用。Google、Apple 和 X 登录走的是同一条路线。

## 决定

- **主屏幕网页应用自己领取登录。** 在 iPhone 或 iPad 的主屏幕网页应用（`navigator.standalone`）中，每个提供方都以 `app=desktop` 和一个验证串的 SHA-256 开始，与桌面和移动应用相同。服务器为页面存放完成的登录，浮层停在服务器的已登录页面，页面从 `/oauth/desktop/claim` 领取会话并经 `/oauth-result` 完成。未完成就回来的读者会拿回表单。
- **在 iPhone 或 iPad 上，主屏幕网页应用之外不询问通知。** Safari 只向主屏幕网页应用授予通知，因此 Safari 标签页和浮层既不显示询问，也不显示设置中的那一行。

## 考虑过的替代方案

- **在客户端自己的页面上进行通行密钥登录。** WebAuthn 允许 `chat.aeven.io` 使用 `aeven.io` 依赖方，但服务器会检查断言的来源，通行密钥解锁在服务器的页面上运行，而 Google、Apple 和 X 登录仍会离开应用。
- **X 使用的 `app=web` 交接。** 服务器只交接在不持有开始请求会话的浏览器中完成的登录，而浮层共享该会话，因此结果仍会回到浮层里。

## 影响

- 浮层停在“已登录”，直到读者关闭它；应用在其后已经登录。
- 服务器无需改动：`app=desktop` 路由以及领取路由对 chat.aeven.io 的跨来源应答都已上线。
