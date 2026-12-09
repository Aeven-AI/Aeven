# Agent Note：静态文件声明其长度

Status: implemented

[English](2026-12-09-static-files-state-their-length.md) | 中文

## 问题

在 chat.aeven.io 上，Inspiration 片段在 iOS Safari 和 iOS 应用的 WKWebView 中既不播放也不显示首帧，而桌面浏览器可以播放。这些片段是 H.264，卡片设置了 `autoplay muted playsinline`。iOS 只凭对其 `Range` 请求的 `206 Partial Content` 回答播放视频或绘制首帧。`serveStatic` 对 `Range` 回答 206，pink 上的 nginx 也是如此，但 Cloudflare 回答 `200` 并返回整个文件。`serveStatic` 在 `end(buffer)` 之前调用了 `writeHead`，因此 Node 以分块方式发送正文且没有 `Content-Length`，而 Cloudflare 只对已知长度的响应从缓存回答 `Range`。

## 决定

`serveStatic` 在每个文件响应上声明 `content-length`：200 为文件大小，206 为区间大小。index 响应不变。

## 考虑过的替代方案

**Cloudflare 规则或单独的媒体主机。** 它只能修复其后的片段，Host 对其他每个文件仍发送分块正文。

**不调用 `writeHead`，让 Node 计算长度。** 通过 `setHeader` 和 `end` 设置头部效果相同，但 206 路径无论如何都需要显式的状态和长度；两条路径用同一种写法更简单。

## 影响

- 部署之后，Cloudflare 已持有的文件在被清除或过期（最长 4 小时）之前仍保留其分块副本。
- webserver 的可选 gzip 中间件在压缩响应时会自行去掉 `Content-Length`；它不压缩视频或图片。
