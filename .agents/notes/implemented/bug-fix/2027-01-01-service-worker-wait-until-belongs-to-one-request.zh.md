# Agent Note：Service Worker 的 `waitUntil` 只属于一个请求

Status: implemented

[English](2027-01-01-service-worker-wait-until-belongs-to-one-request.md) | 中文

## 问题

Aeven Web 的 Service Worker 为一个账户保留一个 `FileCache`，而该缓存一直持有创建它的那个事件的 `waitUntil`。事件结束后，浏览器会让 `waitUntil` 抛出 `InvalidStateError`。因此，之后每个尚未保存的文件都会先被获取一次，在该调用处失败，再为读者向 Host 请求一次。

第二次请求对视频的代价最大。在桌面 Host 前放置一个计数代理进行测量：一部 63 MB 的影片播放一次，却被发送了两次，共 126.5 MB。图片只多出一个由 Host 以 `304` 答复的请求，因为浏览器的 HTTP 缓存仍保留着它的字节。

## 决定

`waitUntil` 只属于一个请求（`apps/web`）：`FileCache.respond` 以参数接收它，缓存中没有可以保留它的字段。在同样的测量中，这部索引在前、从头读到尾的影片只发送一次，共 63.3 MB，每张图片也只请求一次。播放器会跳转的影片见[后续的 Agent Note](2027-01-01-a-clip-s-parts-share-one-download.zh.md)。

## 考虑过的替代方案

**忽略 `waitUntil` 抛出的错误。** 读者能得到第一次的答复，但保存副本期间没有任何东西让 Service Worker 保持运行，较长的影片可能只保存到一半就丢失。

**为每个请求创建一个 `FileCache`。** 该缓存还记录着哪些文件正在填充以及使用顺序，这些信息由各个请求共享。

## 影响

只有通过 HTTPS 提供的页面才会注册该 Service Worker，因此桌面窗口从未受到影响。`service-worker-files.spec.ts` 运行 Service Worker 自己的 fetch 监听器，其事件的结束方式与浏览器一致；文件被获取两次时测试失败。该测试没有 HTTP 缓存，因此它统计的是 Service Worker 的请求数，而不是发送的字节数。
