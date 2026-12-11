# Agent Note：通过 Firebase Cloud Messaging 的 Android 推送

Status: implemented

[English](2026-12-11-android-push-fcm.md) | 中文

## 问题

[推送通知](2026-12-10-push-notifications.zh.md) 可以到达浏览器、iPhone 应用和桌面应用。Android 应用回答 `unavailable`，因为它没有 Firebase 项目，Aeven API 也没有 Android 发送方。

## 决定

Android 设备注册一个 FCM 注册令牌，作为与 `web`、`apns` 和 `desktop` 并列的第四个渠道 `fcm`。

- **应用** 创建 `default` 通知渠道，请求权限，并通过 `expo-notifications` 读取令牌。它把令牌及其类型（`apns` 或 `fcm`）回答给页面。Android 13 及更高版本只有在存在渠道后才会请求权限。`app.config.ts` 把 `default` 设为默认渠道，因此未指定渠道的 Firebase 通知显示在那里。没有 `google-services.json` 的构建没有 Firebase 应用，令牌请求会被拒绝；应用回答 `unavailable`。
- **页面** 注册 `{ kind: "fcm", token }`。在此之前构建的 iOS 应用回答时不带 `kind`，因此缺少类型表示 APNs 令牌。
- **Aeven API**（servers/node 的 `FcmSender`）通过 FCM HTTP v1 API 发送。它用 `FCM_CREDENTIALS_PATH` 指定的 Firebase 服务账号签署 RS256 JWT，换取访问令牌，并在其过期前五分钟内一直复用。消息以 `notification` 携带标题和那一行文字，以字符串 `data` 携带事件，使用高优先级、一小时 TTL，并把对话的折叠键作为 `collapse_key` 和通知 `tag`，与 APNs 使用 `apns-collapse-id` 的方式相同。FCM 回答 `UNREGISTERED` 或 `SENDER_ID_MISMATCH` 时移除该设备。

Firebase 项目为 `aeven-app`，Google Analytics 和 Gemini 均已关闭。`google-services.json` 不进入 git：Android 构建从 `AEVEN_ANDROID_GOOGLE_SERVICES_FILE` 读取它。

## 考虑过的替代方案

- **服务器上的 `firebase-admin`。** 它会用一个庞大的依赖树取代约四十行令牌代码，只为一次 HTTP 调用；APNs 发送方已经以同样方式自行签署 JWT。
- **Expo 的推送服务。** 它会让每条通知经过 Expo 的服务器，并增加一个部署所依赖的账户。

## 影响

- Android 构建需要 Firebase 应用的 `google-services.json`；没有它构建的应用报告推送不可用。
- 只有当 `FCM_CREDENTIALS_PATH` 指定服务账号密钥后，Aeven API 才向 Android 投递；在此之前 `GET /config` 报告 `fcm: false`，`fcm` 设备收不到任何通知。
- 已注册的 Android 令牌在应用启动之间复用；轮换后的令牌在下次启动时到达 API，与 APNs 令牌相同。
