---
description: "Motion 卡片背后的浏览器路由：合成文件夹的实时预览打包、用户的 MP4 导出，以及导出影片的字节。"
kind: "package-reference"
---

# @aeven/api-motion

[English](README.md) | 中文

## 概述

`avn-api-motion` 注册 Motion 卡片调用的三条经过认证的 Host 路由：`GET /api/motion/preview?dir=` 返回打包成单一 HTML 文档的合成文件夹，`POST /api/motion/export` 经由 `ctx.motion` 把文件夹渲染为 `renders/<folder>.mp4`，`GET /api/motion/film?path=` 按字节范围流式提供该 MP4，使卡片可以拖动进度。第四条路由 `GET /api/motion/replay?sessionId=&callId=` 从调用方自己的对话日志重建某次 `show_motion` 调用展示的合成，即其成功的 `write` 与 `edit` 调用在该文件夹内产生的文件，并将其打包，使在账户另一台设备上展示的影片在缺少文件夹的地方也能播放。三条文件夹路由只在 `ctx.motion` 存在且 `folderRoutes` 开启时注册，重放路由只在 `ctx.sessionController` 存在时注册。`folderRoutes` 关闭时（如托管 Web），预览与导出改为以对话为参数：`GET /api/motion/preview?sessionId=&dir=` 与携带 `{ sessionId, dir }` 的 `POST /api/motion/export` 按 `/api/workspace-file` 的读取规则解析文件夹的 `index.html`，因此调用方自己对话之外的文件夹回答 404 与 `FOLDER_ABSENT`；导出在该对话的沙箱策略下渲染并直接回答 MP4 字节，且没有影片路由。它们在 `ctx.motion`、`ctx.workspaceFiles`、`ctx.sessionController` 与 `ctx.fs` 存在时注册。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在提供 `ctx.connection` 与 `ctx.motion` 的 Host 上挂载。`exportQuality`（`draft`、`standard` 或 `high`；默认 `high`）设定用户导出影片的质量。`folderRoutes`（默认 `true`）注册预览、导出与影片路由；服务多个账户的 Host 将其设为 `false`，因为这些路由读取任意 Host 绝对路径；此时预览与导出如上所述以对话为参数，未指明对话的预览回答 204。`exportWaitMs`（默认 1500）限定一次导出请求在以渲染进度回答 202 之前等待的时长。与 `/api/file` 一样，每条路由从请求中读取一个绝对路径；路由运行前由连接服务认证请求，账户 cookie 放行两条 GET 路由，使浏览器无需 bearer 也能加载与下载。`filmVideos`（默认 `true`）注册 `/api/motion/film-video`；渲染器会丢掉影片一部分（例如声音）的 Host 将其关闭。

-----

<a id="understand-the-implementation"></a>
## 理解实现

预览路由返回 `ctx.motion.bundle()`，因此场景文件、运行时、图片与字体都在同一个文档中送达。卡片在没有 `allow-same-origin` 的 frame 中以 `srcdoc` 加载该文档，那里无法解析任何相对 URL。每个响应都带有 `Content-Security-Policy: sandbox`，因此在标签页中直接打开某条路由时，不会在应用的源上运行任何内容。两条导出路由为每个文件夹或调用只运行一次渲染，运行期间的每个请求都会加入它：等待超过 `exportWaitMs` 的请求得到 202 与 `{ pending, fraction, queued }`（渲染完成的比例，以及是否在等待另一个渲染），并再次请求。当前有效的影片会代替渲染：先是上次的导出，否则是智能体上次 `review_motion` 的渲染（复制到位）；二者都只在其旁边的附属文件（`renders/.<film>.mp4.json`）记录了导出质量与该影片的修改时间，且文件夹中 `renders/` 之外没有文件在此之后改动时才算有效。导出路由以 JSON 返回影片的路径、大小、时长与尺寸；渲染失败时返回状态 500 与 `{ message }` 正文。影片路由只接受 `.mp4` 路径，并支持一个 `Range: bytes=` 区间。`POST /api/motion/export-call` 接受 `{ sessionId, callId }`，或指名某次调用所存影片的 `{ sessionId, attachmentId }`，在卡片无法指明文件夹时导出影片：它从调用方自己的对话读取该调用记录的文件夹，在该对话的沙箱策略下渲染到 `renders/<folder>.mp4`，并以 MP4 字节回答；渲染期间回答带进度的 202。文件夹不在本 Host 上时，例如托管 Host 服务一个在桌面上运行的对话，它改为渲染该调用存储的影片：把页面交给 `ctx.motion`，以对话的工作区根目录作为渲染运行的文件夹，输出到其中的 `.cache/aeven-motion/<film>/<name>.mp4`，文件同步会跳过该位置；sidecar 记录了导出质量的 MP4 会被复用，因为存储的影片永不改变。该调用没有存储影片，或本设备上没有代表该对话工作区的文件夹时，回答 404 与 `FOLDER_ABSENT`。它在 `ctx.motion`、`ctx.sessionController` 与 `ctx.fs` 存在时注册，与 `folderRoutes` 无关。`POST /api/motion/film-video` 接收一个对话和一次只把影片存为页面的 `show_motion` 调用：它渲染该页面，调用没有存储页面时渲染调用的文件夹，通过 `ctx.attachments.saveProducedFile` 存储 MP4，并追加一个把视频加到该调用上的 `tool/result-file` 事件，每次调用只做一次。追加通过 `ctx.sessionController.changeLog` 进行，它为本设备认领已同步的对话，并在之后交还占用。视频进入日志后它返回 200，渲染进行时以 202 返回进度，账户的另一台设备正在运行该对话的轮次时返回 409，缺少无页面调用所需文件夹的 Host 上返回 404。此 Host 持有调用的文件夹时，页面的渲染从其 `assets/` 读取页面以相对路径指向的媒体。

-----

<a id="model-experience"></a>
## 模型体验

无，因为这些路由服务于浏览器，它们返回的内容不会进入模型请求。

#### KV Cache 影响

没有 token 经过这些路由，因此前缀复用不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **重放只看到日志记录的文件写入** — 由命令写入的合成文件、图片或字体资源，以及对话开始前已存在的文件都不在重放中；Windows 文件夹路径在 POSIX Host 上无法解析。
- **无不变量伴随包** — 不发布不变量伴随包：这些路由不持有状态。
- **超出渲染器预算的媒体只在导出中播放** — 打包在渲染器的 `bundleMediaMaxBytes` 内嵌入合成以相对路径引用的音频与视频文件；超出的文件在预览中不会加载，但导出时会被渲染。
- **预览脚本从网络加载** — GSAP 及合成以 URL 引用的其他库，会在预览 frame 中从其 CDN 加载。

<a id="dev-note"></a>
### 开发备注

无。
