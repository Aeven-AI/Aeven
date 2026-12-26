# Agent Note：移动应用把 Web 客户端作为原生视图运行

Status: implemented

[English](2026-12-24-the-mobile-app-runs-the-web-client-as-native-views.md) | 中文

## Problem

移动应用原本是一个包着 WebView 的外壳，加载托管的 Web 客户端。动效在页面中运行，侧边栏、弹出面板和滚动都比手机上的其他应用慢，浏览器页面做不到的功能也都缺失：由系统绘制的终端、本地听写模型、锁屏时录音以及保存在手机上的文件。第一次重建用 React Native 把每个屏幕重新手绘了一遍；每做一个屏幕，它的外观和功能就与 Web 客户端偏离一些。

## Decision

[`mobile/`](../../../../mobile/README.zh.md) 运行 Web 客户端自己的 TSX 和 CSS。Metro 从源码解析 `@aeven/*` 客户端包；应用的 JSX 运行时把它们的元素映射为 React Native 视图，应用自己的文档为它们提供 `document`、`window`、事件、选择器和焦点，它们的 CSS 在构建时编译、在运行时匹配。应用加载 Æven Cloud 组合的客户端插件，因此 Web 上新增的功能或规则随下一次构建到达应用，不需要第二份实现。

动效在原生模块中由合成器运行，JavaScript 只负责启动。在本应由浏览器完成或浏览器做不到的地方由原生模块承担：终端、录音、cookie。语音与 Web 端一样在线转写：本地 Whisper 模型占用手机资源过多，已移除。Web 视图只保留给本身就是网页的内容。

共享包在手机需要接缝且 Web 同样受益之处做了修改：journal 和工作区列表在 Host 回答之前发布页面上次访问保留的内容（`ctx.remote.$kept`），工作区文件接受通过 HTTP 的上传，若干组件把状态从 JavaScript 移入 CSS，使同一条规则也适用于触摸屏。

## Alternatives considered

**保留 WebView** 会把动效和输入留在页面里，并让每个原生功能都隔着消息桥。**手绘各个屏幕** 试过并已放弃：同一设计的两份实现无法保持一致。**在手机上运行完整的同步引擎** 来同步工作区，因其电量和存储开销被否决；手机改为与 Host 镜像当前对话的工作区。

## Consequences

应用支持客户端用到的 CSS 和 DOM，而不是两者的全部；使用了新特性的客户端改动可能需要在 `mobile/src/dom` 下补充工作。`mobile/` 仍在 pnpm 工作区和仓库门禁之外，因此共享客户端包的改动要通过构建应用在手机上检查。`mobile/BUGS.md` 记录尚未解决的事项。
