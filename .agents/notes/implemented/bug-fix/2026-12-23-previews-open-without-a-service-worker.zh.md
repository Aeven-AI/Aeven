# Agent Note：没有 service worker 的浏览器也能打开应用预览

Status: implemented

[English](2026-12-23-previews-open-without-a-service-worker.md) | 中文

## 问题

预览站点凭借 service worker 在每个请求中声明的凭据来准许读者访问。iPhone 应用中的网页视图没有 service worker，因此入口文档在那里对每个应用都报告 `unsupported`。窗格随后改为显示页面文件本身：对于 `index.html` 引用源代码的项目，页面是空白的；文件夹由另一台设备持有时，则显示"已不存在"。

## 决定

- **没有 service worker 时，入口文档请求 cookie。** 它在提交授权时附带 `cookie: true`。Host 把凭据放入仅限该主机的 cookie（`HttpOnly`、`SameSite=Lax`）作为应答，响应正文不包含凭据。
- **cookie 只对站点自身的请求有效。** 所有预览站点共用一个可注册域名，因此 `SameSite` 无法阻止一个应用的页面向另一个应用发送请求。只有当 `Sec-Fetch-Site` 为 `same-origin` 或 `none` 时，Host 才把该 cookie 当作凭据请求头读取，并在开发服务器看到请求之前将其移除。
- **应用在站点自身源的文档中加载框架。** WebKit 不为另一个站点的框架保留 cookie。框架外层的文档由 iPhone 应用自己写入，因此应用把站点的地址赋予该文档。

## 考虑过的替代方案

- **使用 `WKAppBoundDomains` 让网页视图获得 service worker。** 只要在其中列出任何域名，应用的其他所有网页视图（包括侧边栏的浏览器）都会失去脚本和 cookie 访问能力。
- **由应用自己应答一个 URL scheme 并添加请求头。** 页面的源会因此改变，而应用所调用的服务按该源准许访问。
- **对所有浏览器都使用 cookie。** 浏览器可能拒绝为另一个站点的框架设置 cookie，这正是使用 service worker 的原因。

## 影响

两者都不可用的浏览器在两次授权之后仍然报告 `unsupported`，窗格显示内联页面。

## 测试

`site.spec.ts` 用授权换取 cookie，并分别从站点自身页面、从另一个站点以及在没有 `Sec-Fetch-Site` 的情况下读取站点。`entry-document.spec.ts` 覆盖该请求以及两次尝试后的结束。入口文档还在 iOS 18.5 的 `WKWebView` 中按 `frame-ancestors` 规则加载运行：页面、脚本和请求均被准许。
