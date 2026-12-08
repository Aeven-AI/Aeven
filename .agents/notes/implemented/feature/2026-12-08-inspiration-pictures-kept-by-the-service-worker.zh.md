# Agent Note：灵感页图片由 Service Worker 保存

Status: implemented

[English](2026-12-08-inspiration-pictures-kept-by-the-service-worker.md) | 中文

## 问题

灵感页展示约 800 张示例图片，来自 `public/imagine-prompts/`、`public/slide-templates/` 和 `public/cv-templates/`。Service Worker 只保存外壳的哈希文件、插件包和账户文件，而 Host 不为这些文件夹发送 `cache-control`，因此在 Cloudflare 四小时的浏览器有效期过后，每次访问都会重新获取所有图片。2026-12-08 所有者要求已加载的图片保存在 Service Worker 中。

同一天 chat.aeven.io 上的图片还会卡住：pink 的 nginx 向 Host 发送 `Connection: close`，而该内核上的 Node v22.23.5 对这类请求在部分写入后就关闭套接字，截断了所有大于第一次写入的响应。这一问题已在 pink 的 nginx 配置中修复，不在本仓库中。

## 决定

`apps/web/src/gallery-cache.ts` 将这三个文件夹的完整 `200` 响应保存在同一个缓存 `aeven-gallery-v1` 中，由浏览器配置文件的所有账户共享。已保存的副本立即返回。这些地址不含内容哈希，因此查看超过一天的副本时，还会在返回之后重新获取图片并替换副本；`404` 会删除副本。最多保存 2000 份副本，最早保存的先移除。传输中被截断的响应体读取失败，永远不会被保存。带 `Range` 头的请求交给浏览器处理，因此视频片段不保存。

## 考虑过的替代方案

**把这些文件夹加入账户文件缓存。** 它按账户和会话文件保存副本，账户变化时删除，并在每次查看时用 `ETag` 请求检查非 immutable 的响应；Host 不为公共文件发送 `ETag`，所以每次查看都会重新下载图片。

**由 Host 以 `immutable` 提供这些文件夹。** 模板图片重画后文件名不变，浏览器会把旧图片保留一年。

**从已保存副本中切出范围来保存视频片段。** 播放器拒绝部分来自 Worker、部分来自网络的片段；文件缓存通过完整下载解决这一点，代码量超出四个片段所值。

## 后果

被替换的图片在发布后的第二次查看时显示，最多晚一天加一次查看。打开过所有模板的读者，画廊缓存约占 20 MB。视频片段仍依赖浏览器的 HTTP 缓存。
