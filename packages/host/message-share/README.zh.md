---
description: "分享助手消息的公开链接：messageShare Remote 把一条消息发布到 Aeven API，列出已登录账户的链接，并删除它们。"
kind: "package-reference"
---

# @aeven/host-message-share

[English](README.md) | 中文

## 概述

`@aeven/host-message-share` 让已登录用户把一条已完成的助手消息发布到一个公开 URL；账户的 `includePrompt` 设置开启时，还会带上此人在它之前发送的最后一条消息的文本。本包在 `message-share` 命名空间中按账户注册该设置，默认开启，由「设置 › 外观」写入；该消息中的图片从不随之发布。Host 从持久化的 Session 日志构建快照，从不使用浏览器发来的文本，并用该用户自己的 `AEVEN_TOKEN` 发送到 Aeven API 的 `/api/shares` 路由；API 把每个链接归到该账户名下，并在 `/s/<shareId>` 提供页面。再次分享同一条消息会刷新同一个链接背后的快照。`messageShare` Remote 还能在链接存在之前绘制它的预览卡片，分页列出账户的链接，并删除其中一个或全部；浏览器一侧是 [ui-message-share](../../client/ui-message-share/README.zh.md)。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`avn-web-app` bundle 挂载它，`apiUrl` 取自 `AEVEN_API_URL`，`workspaceMount` 设为 `workspace-files` 行的挂载路径。它需要 `sessionPersistence`、`sessions`、`credentials` 和 `identityUsers`；存在时会读取 `attachments` 和 `workspaceRegistry`。

### 配置

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `apiUrl` | 必填 | 存储并提供链接的 Aeven API 源；HTTPS，或回环地址上的 HTTP。 |
| `credentialRef` | `AEVEN_TOKEN` | 保存每个用户 Aeven 访问令牌的凭据。 |
| `timeoutMs` | `60000` | 单次 API 调用的时间预算。 |
| `workspaceMount` | 无 | workspace-files 路由的路径前缀，使由它提供的 Markdown 图片得以发布；省略时这类图片会被丢弃。 |
| `maxImages` | `8` | 一次分享携带的图片数；之后的图片会被丢弃。不得超过 API 的 `shares.maxImages`。 |
| `maxImageBytes` | `4194304` | 一次分享携带的单张图片上限；更大的图片会被丢弃。不得超过 API 的 `shares.maxImageBytes`。 |
| `imageMaxPixels` | `2560000` | 图片内容块发送前缩放到的像素预算。 |
| `imageTargetBytes` | `409600` | 图片内容块发送前压缩趋近的编码大小。 |
| `maxFileBytes` | `67108864` | 一个文件链接携带的文件上限；更大的文件以 `too-large` 拒绝。不得超过 API 的 `shares.maxFileBytes`。 |
| `maxLookupFiles` | `500` | 一次 `fileLinks` 调用每批向 API 列出的文件数。不得超过 API 的 `shares.maxLookupFiles`，后者也限定消息查找。 |
| `siteTimeoutMs` | `600000` | `createFile` 等待 `appProjects` 构建并上传 HTML 页面运行副本的时长，超时则应答 `unavailable`。 |

### Remote 方法

| 方法 | 请求 | 值 |
| --- | --- | --- |
| `create` | `{ sessionId, messageId }` | 链接：`shareId`、`url`、`card`（API 给出时为存储卡片的 URL）、`title`、`sessionId`、`messageId`、`createdAt`、`updatedAt` |
| `list` | `{ cursor? }` | `{ items, nextCursor }`，最新的在前；最后一页的 `nextCursor` 为 `null` |
| `delete` | `{ shareId }` | `{ removed: true }` |
| `deleteAll` | 无 | `{ removed }`，删除的链接数 |
| `preview` | `{ sessionId, messageId }` | `{ mediaType: 'image/png', data }`：链接展开时显示的卡片，base64 编码；API 不存储任何内容 |
| `createFile` | `{ sessionId, path, copy? }` | 指向某个工作区文件副本的链接，带 `kind: 'file'` 和 `file: { name, mediaType, size }` |
| `previewFile` | `{ sessionId, path }` | 该文件链接展开时显示的卡片，与 `preview` 为消息绘制的相同 |
| `fileLinks` | `{ files: [{ sessionId, path }] }` | 所列文件中已有链接者的 `{ links: [{ sessionId, path, link }] }` |
| `messageLink` | `{ sessionId, messageId }` | `{ link }`：该消息的链接，没有时为 `null`，经由 `POST /api/shares/lookup` |

每个方法都返回 `{ ok: true, value }` 或 `{ ok: false, error: { code } }`，其中 `code` 为 `signed-out`、`session-not-found`、`target-not-found`、`too-large`、`share-limit`、`not-found` 或 `unavailable`。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

### 快照

目标是消息 id 匹配的追加来源 `assistant/message` 事件；被中断的消息会被拒绝。只发布这条消息，从不发布 `user/message`，因此问题和注入的上下文都不会进入公开页面。它的文本块成为 Markdown，其后是图片块，标题取该 Markdown 的第一行。若活跃 Session 尚未存储该消息，Host 会先刷新它再重新读取日志。

### 文件

`createFile` 以当前用户身份，按 workspace-file 路由的读取规则，通过 `workspaceFiles.locateFile` 和 `fs.readBytes` 读取文件；工作区在 `path` 处没有文件且请求给出 `copy` 时，改为从 `attachments` 读取该存储副本（仅当会话日志引用它），并以该副本为链接的键。本 Host 不持有的 `.html` 或 `.htm` 页面，通过 `appProjects.keptPage` 从另一台设备为其文件夹保留的副本读取，因此能从该副本打开的页面也能从它分享；对没有页面文件的应用（如手机应用），同一调用应答其构建出的页面。它以文件名对应的媒体类型把字节作为 `POST /api/shares/files` 的请求体发送。在运行 `artifactThumbs` 的地方，它为该文件绘制的图片放在字节之前，由 `pictureBytes` 查询参数给出长度；链接的卡片以这张图片铺满，其上是 Æven 字标，链接页面对没有查看器的文件也显示它。对于 `.html` 或 `.htm` 文件，`createFile` 先让 `appProjects.shareSite` 把该页面文件夹的运行副本发布到一个独立站点，并以 `site` 查询参数发送该站点的地址，因此链接页面在框架中显示正在运行的应用，而不是它的图片；页面自身的站点及其发布状态保持不变。拒绝时应答 `signed-out`、`target-not-found`、`too-large` 或 `unavailable`，构建失败、应用的文件含有凭据或 Host 没有 `appProjects` 时应答最后一种。`previewFile` 把同一张图片发送到 `POST /api/shares/files/card`，因此对话框的缩略图就是链接展开时的卡片。链接的键是文件工作区路径的哈希，因此无论调用方怎样书写路径，再次分享同一个文件都会刷新同一个链接。`fileLinks` 通过 `workspaceFiles.workspacePath` 为每个所列文件推出同一个键，并按 `maxLookupFiles` 分批询问 `POST /api/shares/files/lookup`；只存在于保留副本中的页面按请求给出的路径询问，当前用户无法读取其 Session 或路径的文件被略去。没有 workspace-files 路由的 Host 应答 `unavailable`。

### 图片

Markdown 用 `share-image:n` 指代第 `n` 张图片，字节以 base64 编码随附；API 会重新编码它们。图片内容块从附件存储读取为缩小后的副本，像素不超过 `imageMaxPixels`，大小接近 `imageTargetBytes`。Markdown 图片在其来源是 Session 工作目录或某个已注册工作区内的文件时发布，可以是路径，也可以是 workspace-files 路由上的 URL；真实路径必须位于这些根目录之一内。`https` 或 `data:` 图片保持原样，其他来源只保留替代文本，因为公开页面的读者无法加载它们。

### 源码地图

| 文件 | 作用 |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `MessageShareService`：配置、`messageShare` Remote、Session 检查 |
| [`src/snapshot.ts`](src/snapshot.ts) | 在日志中找到消息，并构建 Markdown、标题与图片 |
| [`src/api.ts`](src/api.ts) | `/api/shares` 客户端，以及 API 拒绝到失败代码的映射 |
| [`src/types.ts`](src/types.ts) | Remote 请求、值和失败类型 |
| — | 不发布运行时不变量配套；链接只存在于 Aeven API 上，Host 没有可供核对的第二份观察。 |

</details>

-----

<a id="model-experience"></a>

消息以本地文件指向的图片，只有位于会话自己的目录或分享账户拥有的工作区内时才会被嵌入；位于其他账户工作区内的图片会被丢弃（[决策](../../../.agents/notes/implemented/bug-fix/2026-12-25-shared-pictures-and-card-builds-stay-with-their-owner.zh.md)）。

## 模型体验

无；分享只读取 Session 日志而从不追加，模型收到的请求没有任何变化。

#### KV Cache 影响

无；分享不触及任何请求内容。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- **仅最后一步**：回复是该轮次的收尾助手消息，与复制操作取用的文本相同；模型在该轮次较早步骤中写的文本不会发布。
- **已删除的链接可能留在缓存中**：聊天应用和社交网站会保留它们抓取的预览卡片，API 提供的图片带有一小时缓存。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
