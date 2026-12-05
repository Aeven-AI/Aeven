---
description: "把早期调用存为页面的 Motion 影片转成已存储视频的 Host 路由。"
kind: "package-reference"
---

# @aeven/api-motion

[English](README.md) | 中文

## 概述

`avn-api-motion` 注册一条经过认证的 Host 路由 `POST /api/motion/film-video`。影片就是其 `show_motion` 调用存储的 MP4；在影片成为视频之前发出的调用存储的是打包成单一 HTML 页面的合成，或什么都没存。该路由接收调用方自己对话中这样一次调用的 `{ sessionId, callId }`，经由 `ctx.motion` 渲染影片，存储 MP4，并追加一个把视频加到该调用上的 `tool/result-file` 事件，使账户的每台设备都随日志读到它。对话卡片与 Created 页面会为还没有视频的影片请求一次。该路由在 `ctx.motion` 与 `ctx.sessionController` 存在时注册。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在提供 `ctx.connection`、`ctx.motion` 与 `ctx.sessionController` 的 Host 上挂载。`exportQuality`（`draft`、`standard` 或 `high`；默认 `high`）设定所渲染视频的质量。`exportWaitMs`（默认 1500）限定一次请求在以渲染进度回答 202 之前等待的时长。路由运行前由连接服务认证请求。

-----

<a id="understand-the-implementation"></a>
## 理解实现

该路由从对话日志读取调用，因此另一个账户的对话与不存在的对话都回答 404。已有视频的调用以 `{ video }` 回答 200。否则它渲染该调用存储的页面：在对话的沙箱策略下把页面交给 `ctx.motion`，输出到工作区根目录下的 `.cache/aeven-motion/<film>/<name>.mp4`，文件同步会跳过该位置；此 Host 持有调用的文件夹时，渲染从中读取页面以相对路径指向的媒体。其附属文件（旁边的 `.<film>.mp4.json`）记录了导出质量的 MP4 会被复用，因为存储的页面永不改变。没有存储页面的调用把其文件夹渲染到 `renders/<folder>.mp4`，或使用那里当前有效的影片：先是上次的渲染，否则是智能体上次 `review_motion` 的渲染（复制到位）；二者都只在其附属文件记录了质量与该影片的修改时间，且文件夹中 `renders/` 之外没有文件在此之后改动时才算有效。每次调用只运行一次转换，运行期间的每个请求都会加入它：等待超过 `exportWaitMs` 的请求得到 202 与 `{ pending, fraction, queued }`（渲染完成的比例，以及是否在等待另一个渲染）。MP4 通过 `ctx.attachments.saveProducedFile` 存储，事件通过 `ctx.sessionController.changeLog` 追加，它为本设备认领已同步的对话，并在之后交还占用。视频进入日志后该路由以 `{ done }` 回答 200；账户的另一台设备正在运行该对话的轮次时回答 409 `SESSION_BUSY`；本设备上没有代表该对话工作区的文件夹，或无页面的调用缺少其文件夹时回答 404 `FOLDER_ABSENT`；渲染失败时回答 500 与 `{ message }`。每个响应都带有 `Content-Security-Policy: sandbox`。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该路由服务于浏览器，它返回的内容不会进入模型请求。

#### KV Cache 影响

没有 token 经过该路由，因此前缀复用不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **页面的相对媒体需要文件夹** — 以相对路径指向媒体的已存储页面，只有在此 Host 仍持有该调用的合成文件夹时才会带着该媒体渲染。
- **无不变量伴随包** — 不发布不变量伴随包：该路由只持有其运行中的渲染。

<a id="dev-note"></a>
### 开发备注

无。
