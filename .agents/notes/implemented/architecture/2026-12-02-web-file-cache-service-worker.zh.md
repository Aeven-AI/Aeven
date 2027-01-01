# Agent Note：Aeven Web 把文件与图片保存在 service worker 的缓存中

Status: implemented

[English](2026-12-02-web-file-cache-service-worker.md) | 中文

## 问题

在 Aeven Web 上，每张卡片图片、每个生成的文件和每段视频都要经过 200 毫秒的往返从托管 Host 读取，而此时 Host 正忙于页面的启动调用。2026-12-02 的测量：第一次访问 Created 页面取了 20 张图片，每张约 1 秒；一分钟后的访问又取了 147 张，每张 0.4 到 5.5 秒。浏览器的 HTTP 缓存某一时刻持有 200 张图片中的 185 张，九十分钟后一张也没有了，尽管 Host 把它们标记为 immutable：浏览器可以随时丢弃其缓存，强制刷新也会绕过它。文件应答以 `no-store` 发送，因此文件根本不会被保留。

## 决定

Aeven Web 注册一个 service worker（`apps/web/src/sw.ts`，构建为 `/sw.js`），用它自己的缓存回答文件路由的同源 `GET` 请求：`/api/artifact-preview`、`/api/workspace-file`、`/api/attachment-file`、`/api/attachment-image`、`/api/file`、`/api/motion/preview` 与 `/api/motion/replay`。其他请求都留给浏览器，因此有缺陷的 worker 不会破坏应用的代码、调用或 socket。

哪些应答永不变化由 Host 说明。标记为 `immutable` 的应答，即按 id 寻址的卡片图片或按内容寻址的已存储副本，直接从缓存提供，不经过网络。其他应答用其 `ETag` 核对：`/api/workspace-file` 现在以文件的版本作为 `ETag`，并对该版本回答 304，因此未变化的文件只花费一次很小的请求，变化的文件则替换其副本。Host 无法访问时，按原样提供副本。文件的较新图片会移除较旧的图片，视频的片段从完整副本中截取，每个账户超过 2 GB 的副本按最近最少使用的顺序移除。第一次应答在到达的同时被转发，同样的字节同时被保留。视频保留之前，播放器请求的各个片段都从一次共享的下载中读取（[Agent Note](../bug-fix/2027-01-01-a-clip-s-parts-share-one-download.zh.md)）。worker 自己的完整正文请求以 `no-store` 发送，因为浏览器 HTTP 缓存中的完整正文请求会占用该地址的条目直到最后一个字节，而播放器对同一地址片段的请求会排在它后面等待（14 MB 的视频实测 4.6 秒）。worker 给出的每个应答都是它自己构造的响应，从不直接转交 Host 的响应，因为当一个视频的片段部分来自 worker、部分来自网络时，Chrome 的视频播放器会失败（`PIPELINE_ERROR_READ: data source error`）。

缓存属于一个账户：页面把登录的账户告知 worker，worker 不知道账户时发出的请求不会被保留，账户变化或退出登录时删除其他账户的缓存。只是发现没有人登录的页面（例如在 Host 重启期间加载的页面）不告知 worker 任何事，因此保留的文件不受其影响。Created 页面把它的卡片图片交给 worker，worker 每次取三张，因此滚动进入视野的卡片从缓存绘制。

托管部署在 Host 前面保留第二份副本，供账户的其他浏览器和设备使用。它的反向代理先问 Host 请求的 cookie 属于哪个账户（`/api/artifact-preview?account=1`，该应答在内存中保留 30 秒），然后按账户 id 和地址保留 `/api/artifact-preview`、`/api/attachment-file` 与 `/api/attachment-image` 的 immutable 应答。Host 未标记为 immutable 的应答从不保留，Host 没有说出账户的请求照旧交给 Host。代理的配置位于部署的机器上，不在本仓库中。

只有通过 HTTPS 提供的页面才注册该 worker。桌面窗口从它自己的机器读取同样的文件。

## 考虑过的替代方案

**只用浏览器的 HTTP 缓存。** 它不需要代码，Host 的响应头也已经允许，但留下什么由浏览器决定，上面的测量表明它留不住。

**在每个文件地址中加入版本。** 这会让每个文件都成为 immutable 并省去核对，但每个构造文件地址的地方都得先知道文件的版本。实体标签用一次很小的请求提供了同样的新鲜度。

**由页面把副本保存在 `localStorage` 或 IndexedDB 中。** 页面必须自己拦截每张图片、每段视频和每次下载；service worker 能看到所有这些请求，包括 `<img>` 与 `<video>` 的请求。

## 后果

- 第二次访问读取已保留的图片和已存储副本时不发出任何请求，读取已保留的文件时每个只发出一次 304。
- 读者的文件留在浏览器的磁盘上，直到他们在那里退出登录、账户变化，或上限将其移除。
- 移除该 worker 需要一次不再注册并注销它的部署；没有服务器开关可以关闭它。
- 当账户的另一个浏览器先前读取过时，新浏览器的第一次访问从代理的副本读取图片和已存储副本；用 `ETag` 核对的文件仍然来自 Host。
- 已存储副本在最后一次读取后的 7 天内留在代理的缓存中，即使其 Session 在此期间已被删除；只有 Host 说出同一账户的请求才能读取它。
