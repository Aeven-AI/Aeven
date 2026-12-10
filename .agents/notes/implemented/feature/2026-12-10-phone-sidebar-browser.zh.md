# Agent Note：手机应用中的右侧边栏浏览器

Status: implemented

[English](2026-12-10-phone-sidebar-browser.md) | 中文

## 问题

右侧边栏的浏览器只在桌面应用中可用：Electron `<webview>` 访客显示页面，代理通过 Chrome DevTools Protocol 驱动它。iOS 和 Android 应用是托管 Web 客户端的 WebView，因此“浏览器”入口只提供扩展和桌面对话框，代理在手机上没有浏览器。读者要求浏览器在应用中像在桌面上一样工作。

## 决定

手机应用在窗格上叠放一个原生 web view，窗格像驱动桌面访客一样驱动它：

- `@aeven/client-ui-sidebar-browser` 在 `<webview>` 的位置渲染 `<avn-mobile-browser>` 占位元素。占位元素实现窗格的访客接口，触发窗格监听的 `<webview>` 事件，并在布局移动时向应用报告其矩形。菜单、对话框或建议列表与之重叠时，web view 移到屏幕外。
- 应用（`mobile/src/browser.tsx`，能力 `browser`）根据 `browser` 消息加载、操控、截图和截取 web view，在其中运行页面的函数体，并以 `aeven:browser` 窗口事件应答。被浏览的页面拿不到外壳的任何桥接。
- 代理的页面操作运行同一个 `@aeven/browser-engine`。`mobile-cdp.ts` 用在页面中运行的 JavaScript 应答引擎的 CDP 命令：带每文档对象表的求值和调用、带键盘默认动作的 DOM 鼠标、按键和文本输入、由 DOM 计算的无障碍树，以及按 CSS 像素生成的应用截图。这些脚本作为应用的注入脚本运行，不受页面 Content-Security-Policy 约束，且从不调用 `eval`。
- Web 构建把引擎输出为 ES 模块、把指针覆盖层输出为页面脚本，各自在页面的 `<meta>` 中给出地址；只有手机会导入它们，因此其他客户端的包不会变大。
- 三点菜单在手机上只保留“重新加载”，“在…中打开”控件打开应用的浏览器面板，“使用你的 Chrome”一行被隐藏。

## 考虑过的替代方案

**在 Aeven Cloud 上为每个账号运行一个 Chromium，并以流的方式传给应用。** 手机锁屏时它仍能继续运行，但每个打开的浏览器都占用服务器内存，网站对服务器流量的验证更多，登录状态也会留在服务器上而不在读者手中。

**在应用的 JavaScript 中运行引擎。** 每条命令少一跳，但每次引擎改动都要等应用商店发布；由 Web 构建提供时，它随每次 Web 部署一起发布。

**把引擎内联进侧边栏包。** 这会让每个桌面和 Web 客户端多出约 37 KB（gzip）只有手机才用的代码。

## 后果

- 输入以 `isTrusted` 为 false 的 DOM 事件到达页面。只响应可信输入或只响应触摸事件的页面会忽略代理在那里的操作。
- 手机浏览器不支持框架、上传文件和应答 JavaScript 对话框；引擎会逐一报告。
- 只有应用在前台时代理才能驱动浏览器，否则手机会挂起应用的 web view。
- 浏览器的活动提示条由页面绘制在原生 web view 之下，因此 web view 显示时它被遮住。
- iPhone 应用不再声明 app-bound 域（`WKAppBoundDomains`），因为声明后 WKWebView 会在每个 web view 中拒绝向其他网站注入脚本。因此 iPhone 应用不运行 service worker；Android 不受影响。
- `browser` 能力需要重新构建应用；旧版本仍显示扩展对话框。
