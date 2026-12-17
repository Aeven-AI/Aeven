# Agent Note：用 Expo 制作 iPhone 与 Android 手机应用

Status: implemented

[English](2026-12-17-phone-apps-with-expo.md) | 中文

## Problem

Æven 只能制作网页应用。被要求制作 iPhone 或 Android 应用时，agent 做出的是网页，尽管桌面应用已经能在聊天旁显示模拟器。Lovable 用 Expo 制作这类应用：把项目放在 `expo/` 文件夹中，在绘制的 iPhone 里预览浏览器版本，并在租用的云端模拟器上运行应用。

## Decision

web-apps 技能新增 `expo` 模板、仅在制作手机应用时读取的指南（`phone/phone-apps.md`），以及面向 React Native 的数据库与登录辅助文件。此后的一切沿用网页应用已有的部分：`new-app.mjs`、应用预览及其开发服务器、构建、卡片、版本、发布和数据库。

- **预览与设备共用一个开发服务器。** Expo 的服务器同时应答浏览器版本和两个手机平台，因此一次编辑会重新加载全部。`devProjectOf` 识别 Expo 项目；预览会替换 `Host` 以及站点自身的 `Origin`，因为 Expo 仅监听回环地址时拒绝其他名称。
- **预览是绘制的手机中的浏览器版本。** 它在数秒内启动，不需要模拟器。深色模式是框架的 CSS `color-scheme`，其中的页面把它当作系统外观读取。页面脚本为 `react-native-safe-area-context` 所测量的元素提供手机的边距；模板用该包的 `SafeAreaProvider` 包裹应用，因为 Expo Router 在浏览器中报告的边距为零。
- **设备通过 Expo Go 运行应用。** `POST /_expo/open` 会安装 Expo Go，并在某平台第一台运行中的设备上打开应用。运行多台时，Host 改为在对话自己的设备上打开链接。在对话关闭该设备之前，一次借用使开发服务器持续运行。
- **登录返回同一台机器上的 Expo Go。** 辅助文件让用户返回 `exp://127.0.0.1:<port>/--/`；Aeven API 仅对回环地址接受 `exp:`，与 `http:` 相同。辅助文件自行构造该地址，因为 Android 版 Expo Go 58.0.7 中的 `Linking.createURL` 应答应用自己的 scheme，而 Expo Go 不会打开它。
- **没有 `index.html` 的项目也有卡片。** `tool-bash` 询问 `appProjects` 某文件夹是否无需该文件即可运行，因此 Expo 或 TanStack Start 应用的构建也以应用卡片结束。
- **“创作”页面列出同样的项目。** 手机应用的页面由 Session 在其中写入的任一文件的绝对路径找到，在没有工作目录的聊天中也是如此；只要其文件夹仍是这样的项目，它就保持列出。其图片在站点的 `/` 拍摄，因为 Expo Router 对 `/index.html` 应答“未找到”页面；没有页面文件可打开时，“查看”打开预览站点。
- **网页客户端得到完整的构建。** 文件夹同步排除所有 `node_modules`，而 Expo 把包内的图片和图标字体放在 `dist/assets/node_modules`。因此页面的保留副本会按引用所在的构建输出解析以根开头的引用，并携带这些文件。
- **被阻止的后台命令会说明如何请求许可。** 安装模板会写到工作区之外并在后台运行，因此后台任务的结果带有与前台相同的沙箱拒绝和许可提示行。

## Alternatives considered

- **Swift 与 Kotlin 项目。** 每次改动都需要 Xcode 和 Gradle 构建，代码量加倍，且没有可预览的浏览器版本。
- **用开发构建代替 Expo Go。** 它允许任何原生包，但每个应用和平台都需要数分钟的原生构建。在此之前，指南拒绝 Expo Go 之外的包。
- **只用模拟器预览。** 它需要 Xcode 或 Android Studio，启动也远比页面慢。

## Consequences

- 托管的 Aeven 没有模拟器，也不安装包，因此手机应用在 Æven Desktop 中制作；技能在那里会说明这一点。网页客户端显示这类应用的最近一次构建。
- 手机应用的 `node_modules` 约占 590 MB，在支持克隆的文件系统上从已安装的模板克隆。
- 发布会把浏览器版本放到网上。安装到手机以及应用商店不在此范围内。
- Android 版 Expo Go 收不到推送消息，模拟器没有相机。
