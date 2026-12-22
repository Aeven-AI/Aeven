# Æven 移动外壳

[English](README.md) | 中文

一个 Expo 应用，在 iOS 和 Android 上以全屏原生 WebView 呈现 Æven 网页客户端（`https://chat.aeven.io`）。它不打包任何网页资源，因此网页部署无需应用商店发布即可到达应用。

此目录是独立的 npm 项目，位于 pnpm 工作区和仓库检查之外；`npm run typecheck` 和 `npm run bundle` 是它自己的检查。

## 在手机上运行

外壳需要开发构建；Expo Go 缺少它的原生配置。用数据线连接手机后：

```sh
cd mobile
npm install
npm run ios        # needs Xcode and an Apple developer team that allows associated domains
npm run android    # needs Android Studio's SDK and USB debugging
```

在 iOS 模拟器上，不带签名团队构建时省略关联域名：`AEVEN_IOS_ASSOCIATED_DOMAINS=0 npx expo run:ios --device <simulator id>`。

`EXPO_PUBLIC_AEVEN_ORIGIN` 让外壳指向另一个部署，`AEVEN_MOBILE_APP_ID` 更改 bundle identifier 和 Android 包名（默认 `io.aeven.app`）。

## 工作原理

- [src/App.tsx](src/App.tsx) 是唯一的屏幕。WebView 只加载配置的源；其他地址都在系统浏览器中打开。
- [src/bridge.ts](src/bridge.ts) 在页面脚本运行之前定义 `window.avnMobile`（`protocolVersion`、`platform`、`capabilities`），以及页面和外壳交换的 JSON 消息。
- [src/provider-sign-in.ts](src/provider-sign-in.ts) 在系统浏览器中运行 Google、Apple、X 和通行密钥登录，因为提供方拒绝嵌入式 WebView。它与桌面外壳一样使用网站现有的 `/oauth/desktop/claim` 路由，随后页面自己交换结果，使会话 cookie 保存在 WebView 中。
- `aeven://c/<conversation>` 打开一个对话。
- `haptics` 能力在每条 `haptic` 消息到来时通过 `expo-haptics` 播放系统的选择触感；页面在回复流式出现时发送这些消息。
- [src/browser.tsx](src/browser.tsx) 是右侧边栏的浏览器（`browser` 能力）。页面报告其浏览器窗格的位置，应用在其正上方叠放一个原生 web view；页面的菜单或对话框与之重叠时，web view 移到屏幕外。页面通过 `browser` 消息加载、操控、截取和读取它，并在其中以 JavaScript 运行智能体的页面操作；每次加载和每个应答都以 `aeven:browser` 窗口事件返回。被浏览的页面拿不到外壳的任何桥接。http(s) 以外协议的链接（如 `mailto:` 或 `tel:`）在手机处理它的地方打开，Android 的返回键先在屏幕上的浏览器中后退。截图使用 `react-native-view-shot`，截取控件通过 `expo-clipboard` 复制到剪贴板。
- [assets/](assets/) 存放应用图标（iOS 上分浅色和深色，Android 上为自适应图标）和启动画面标志，均由 Web 客户端的标志（`apps/web/public/favicon.svg`）渲染而成。启动画面在浅色模式下为白色，在深色模式下使用 Web 预加载页的深色背景，页面背后的屏幕在页面绘制之前保持该背景。
- [src/push.ts](src/push.ts) 响应页面的 `push-register` 消息：请求通知权限并立即以 `aeven:push-permission` 窗口事件把结果告诉页面，然后通过 `expo-notifications` 读取设备的推送令牌，并连同其类型以 `aeven:push-token` 窗口事件交给页面，由页面向 Aeven API 注册。iOS 上为 APNs 令牌，Android 上为 Firebase Cloud Messaging 令牌；在 Android 上应用会先创建 Firebase 通知所用的 `default` 通知渠道。20 秒内未到达的令牌报告为不可用。点按通知会打开其对话。iOS 模拟器没有 APNs 令牌；真实推送需要 iPhone。Android 构建需要 Firebase 应用的 `google-services.json`，由 `AEVEN_ANDROID_GOOGLE_SERVICES_FILE` 指定；没有它时 Android 报告推送不可用。
- [src/native/store.ts](src/native/store.ts) 使用 `expo-iap` 通过 App Store 和 Google Play 销售方案和额度，并以 `window.avnStore` 向账号页宣告商店。只有在 Aeven API 发放之后，购买才会完结；仍未完结的购买会在应用连接商店时以及每次回到前台时再次提交。不含 `ExpoIap` 原生模块的二进制文件不宣告商店，账号页在那里不销售任何东西。产品必须先在 App Store Connect 和 Google Play 中创建，价格才会显示。

## 试验清单

开发构建在每次页面加载时向 Metro 控制台记录一份 `WebView probe` 报告：service worker 支持与控制、WebAuthn 客户端能力（包括 PRF）、媒体设备和安全区域边距。在真实的 iPhone 和真实的 Android 手机上检查：

1. **通行密钥。** 用通行密钥登录，并解锁加密同步。查看探测报告中的 `webAuthnCapabilities`。
2. **提供方登录。** Google、Apple 和 X 都在应用内完成登录。在 Android 上浏览器标签页不会自动关闭。
3. **会话。** 强制退出并重新打开应用后仍保持登录。
4. **流式输出。** 应用在后台停留一分钟后，正在进行的回答继续或恢复。
5. **输入框。** 键盘不遮挡输入框，页面在状态栏和主屏幕指示条之下铺满屏幕。
6. **Service worker。** 在 Android 上第二次加载时 `serviceWorkerControlled` 为 true；iPhone 应用不运行 service worker，因为 WKWebView 只在 app-bound 域内运行它，而 app-bound 域会阻止侧边栏浏览器的脚本。
7. **媒体。** 语音听写、相机拍摄和附加文件。
8. **下载。** 从对话导出简历或文件。
