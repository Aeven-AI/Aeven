# Æven 移动应用

[English](README.md) | 中文

一个面向 iOS 和 Android 的 Expo 应用，把 Æven Web 客户端自己的组件和 CSS 作为原生视图运行。它没有放在 WebView 里的页面：Metro 从源码解析 `@aeven/*` 客户端包，应用自己的 JSX 运行时把它们的元素映射为 React Native 视图，应用在构建时编译它们的 CSS。Æven Cloud 提供的同一批客户端插件在这里针对所配置的 Host（默认 `https://chat.aeven.io`）运行。

本目录是独立的 npm 项目，不在 pnpm 工作区和仓库门禁之内；`npm run typecheck` 和 `npm run bundle` 是它自己的检查。[BUGS.md](BUGS.md) 列出已报告、已修改和已确认正确的事项。

## 在手机上运行

应用需要开发构建；Expo Go 缺少它的原生模块。手机用数据线连接后：

```sh
cd mobile
npm install
npm run ios        # needs Xcode and an Apple developer team
npm run android    # needs Android Studio's SDK and USB debugging
```

iOS 模拟器不需要签名团队：`npx expo run:ios --device <simulator id>`。iOS 应用可在 iPhone 和 iPad 上运行；宽度超过 1024 点时，两个侧边栏都排在对话旁边，与桌面应用一致。

`EXPO_PUBLIC_AEVEN_ORIGIN` 让应用指向另一个部署，`AEVEN_MOBILE_APP_ID` 更改 bundle identifier 和 Android 包名（默认 `io.aeven.app`）。`EXPO_PUBLIC_AEVEN_INSPECT=1` 会把 [src/dom/inspect.ts](src/dom/inspect.ts) 的检查器构建进去，它执行以 `aeven://inspect/…` 链接发来的 JavaScript；给个人手机的构建不包含它。

要分发的 Android 构建使用 Æven 自己的密钥签名。`AEVEN_ANDROID_SIGNING_FILE` 是一个属性文件的绝对路径，文件中包含 `storeFile`（与它位于同一目录）、`storePassword`、`keyAlias` 和 `keyPassword`；用 Gradle 构建发布版时设置它。不设置时，发布版使用 React Native 公开的调试密钥签名，只能用于在自己的设备上测量。Android 只允许用同一密钥签名的更新覆盖已安装的应用，因此绝不能丢失该密钥。

## 工作方式

- **客户端的代码就是应用。** [src/roster.ts](src/roster.ts) 按 Web 应用的 Host 提供的顺序列出客户端插件；[metro.config.js](metro.config.js) 从 `packages/` 解析它们，并把少数需要浏览器的模块替换为 [src/native/](src/native/) 下的模块。
- **元素。** [src/dom/](src/dom/) 是客户端代码运行其中的文档：`document`、`window`、事件、选择器、焦点和滚动（[document.ts](src/dom/document.ts)），以及元素到视图的映射（[elements.tsx](src/dom/elements.tsx)）。`src/` 下的文件从那里导入 `document` 和 `window`；没有任何全局量。
- **CSS。** [metro/compile-css.js](metro/compile-css.js) 在构建时把每个 CSS 文件编译一次；[src/dom/sheet.ts](src/dom/sheet.ts) 和 [computed.ts](src/dom/computed.ts) 在运行时匹配并计算样式。文件 `src/native/styles/<name>.css` 会追加到同名的 Web 文件之后，用于手机另外需要的少数规则。
- **动效。** 过渡、关键帧动画、侧边栏、弹出面板、折叠、逐词淡入和模糊在 [modules/motion](modules/motion/) 中由合成器运行；JavaScript 只启动一次运动，不参与其中。带有应用专用样式 `rides-keyboard` 的盒子（对话的记录与输入框）在键盘移动时逐帧立于键盘之上，[src/native/Page.tsx](src/native/Page.tsx) 在键盘静止时一次性给页面新的高度；输入框在这类盒子之外时，页面底部每一帧都跟随键盘。
- **本应由浏览器完成之处用原生部件。** 终端屏幕（[modules/terminal](modules/terminal/)）、会议录音（[modules/recorder](modules/recorder/)）、侧边栏浏览器的 cookie（[modules/cookies](modules/cookies/)）以及系统外观（[modules/app-appearance](modules/app-appearance/)）。Web 视图只显示本身就是网页的内容：侧边栏浏览器、应用预览和图表。
- **手机上的工作区。** [src/native/phone-workspace.ts](src/native/phone-workspace.ts) 在应用的文档目录中保留当前对话的文件夹工作区的副本，并在对话打开、应用返回、回复结束或文件变更时与 Host 镜像（[workspace-mirror.ts](src/native/workspace-mirror.ts)）。文件标签页读取该副本，因此立即打开并可离线使用；副本无法回答的调用交给 Host。
- **登录。** [src/provider-sign-in.ts](src/provider-sign-in.ts) 在系统浏览器中进行 Google、Apple、X 和通行密钥登录，因为提供方拒绝内嵌 Web 视图；它与桌面应用一样使用站点的 `/oauth/desktop/claim` 路由。
- **启动。** [src/native/kept.ts](src/native/kept.ts) 保留上次访问的对话列表、工作区和打开的对话，因此应用立即以它们打开，并在 Host 回答后更新。
- **推送。** [src/push.ts](src/push.ts) 请求通知权限，读取设备的 APNs 或 Firebase Cloud Messaging 令牌并向 Aeven API 注册。点按通知会打开其对话；`aeven://c/<conversation>` 也一样。
- **商店。** [src/native/store.ts](src/native/store.ts) 通过 App Store 和 Google Play 用 `expo-iap` 出售套餐和额度，并向账户页面宣告商店。购买只有在 Aeven API 授予之后才完成。没有 `ExpoIap` 模块的二进制不宣告任何商店。
- **举报与屏蔽。** [`ui-safety`](../packages/client/ui-safety/README.zh.md) 只在本应用的名单中，并且只在 iOS 上起作用，依据是 [src/native/shell.tsx](src/native/shell.tsx) 声明的用户代理。同一名称也让每条提示说明自己来自 iPhone 或 iPad 应用，由此开启对生成的图片与视频的内容检查。
- [assets/](assets/) 存放应用图标和启动标记，由 Web 客户端的标记（`apps/web/public/favicon.svg`）渲染而来。

## 检查

- [scripts/frames.py](scripts/frames.py) 在连接的 Android 设备上运行一组固定的动效，并根据系统的帧统计报告迟到的帧。
- 检查器的 `__dom` 对象显示每个界面自己的样本（对话、代码视图、文件面板、对话框），不触及账户的数据。
