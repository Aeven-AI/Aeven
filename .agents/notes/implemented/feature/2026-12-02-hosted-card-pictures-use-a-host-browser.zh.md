# Agent Note：托管端的卡片图片使用 Host 上的浏览器

Status: implemented

[English](2026-12-02-hosted-card-pictures-use-a-host-browser.md) | 中文

## 问题

在托管 Host 上，Created 页面中网页、Markdown 文件与文本文件的每张卡片都只显示占位图，而桌面端显示截图。`avn-host-artifact-previews` 用无头浏览器绘制这些类型，托管 bundle 没有指明浏览器，而部署中的 Chromium 位于沙箱镜像内，不在插件搜索的路径上。每个请求都以 `BrowserUnavailableError` 失败，这个错误从不缓存，于是每次访问都重新请求，并在空的 204 到达之前显示每张卡片的加载动画。

## 决定

托管 bundle 的 `artifact-previews` 行用 `AVN_HOSTED_PREVIEW_BROWSER` 设置 `browserPath`。只有这一行读取该变量：任何会话、工具或其他插件都拿不到这个浏览器，bundle 中其他 Host 浏览器相关的行保持关闭。未设置时，卡片保留占位图。所有者于 2026-12-02 选择了这一方案而不是在监狱中绘制，条件是该浏览器只用于卡片图片。

Created 页面还把卡片“没有任何来源加载成功”的结果保存在按账户划分的浏览器记录中。下次访问时，这张卡片立即显示为纸质卡片，不显示加载动画，同时在它后面再请求一次各个来源；图片到达后替换纸质卡片。

## 考虑过的替代方案

- **在账户的监狱中绘制。** 延期：沙箱镜像已经带有 Chromium，页面那时只能看到自己账户的文件夹和出站代理，但预览插件目前没有进入监狱的途径。
- **把 Chromium 安装到被搜索的路径，例如 `/usr/bin/chromium`。** 否决：Motion 的浏览器解析搜索同样的路径，浏览器就不再只用于卡片图片。
- **用 `--no-sandbox` 启动 Chromium。** 否决：账户制作的页面会在 Host 自己的用户下运行，失去 Chromium 的渲染进程沙箱。

## 影响

账户制作的页面在 Host 上的 Chromium 中、在 Chromium 的沙箱内运行脚本，并且可以从 Host 的网络发出请求，包括访问回环服务；[托管 bundle 的 README](../../../../packages/bundle/hosted-app/README.zh.md#known-limitations-and-deferred-work) 列出了这一点。在 AppArmor 限制非特权用户命名空间的系统上，所指明的可执行文件需要一个授予 `userns` 的 profile。

## 验证

在托管 Host 上重新加载 `/created/apps`：每个针对 `.html` 文件的 `/api/artifact-preview` 请求回答 200 `image/webp`，第二次访问从浏览器缓存读取。
