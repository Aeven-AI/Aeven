---
description: "生成式媒体服务（ctx.media）：部署方与插件作者如何通过可互换的 provider 生成图片与视频，共享一套选择策略、一套任务词汇与一套错误分类。"
kind: "package-reference"
---

# @aeven/media

[English](README.md) | 中文

## 概述

任何插件或工具都可以通过 `avn-media`（`ctx.media`）生成图片或视频片段，而无需绑定某个厂商的 API。图片与视频 provider 以后端形式接入，服务为每次调用解析出一个 provider，因此调用方无需跟踪某次生成背后跑的是哪家厂商。构建媒体工具或另一个后端时选用它。服务本身不发起网络调用，也不注册任何面向模型的工具：必须先挂载 provider 才能生成任何东西。图片与视频共享一套选择策略、一套取消与错误词汇、一套配置面，因此"本 harness 如何生成媒体"只有一个归属。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与推迟事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

需要生成媒体的组合加载 `avn-media` 服务并至少挂载一个后端——图片 provider、视频 provider 或两者——插件与工具作者随后直接调用 `ctx.media.generateImage()`、`ctx.media.startVideo()`、`ctx.media.videoStatus()` 与 `ctx.media.fetchVideo()`。

### 图片与视频

`generateImage()` 返回字节。`startVideo()` 返回一个任务，因为每个 provider 都把视频当作异步工作；调用方轮询 `videoStatus()` 直到任务报告 `succeeded`，再调用 `fetchVideo()` 取回片段。两个操作都返回 `GeneratedMedia`——一个 IANA 媒体类型与完整产物——因此调用方永远不会收到需要自行获取的 URL。无论由哪个 provider 生成，`fetchVideo()` 返回的 MP4 片段都把 `moov` 索引放在 `mdat` 媒体数据之前，浏览器因此能从存储副本的开头字节开始播放；服务只移动该 box 及其块偏移，不改动媒体数据，分片片段和 32 位偏移会溢出的片段保持 provider 给出的样子。

### provider 选择

选择按调用解析，顺序唯一：请求自带的 `provider`，然后是配置的 `imageProvider` / `videoProvider`，最后是唯一可用的 provider。其余情况都以错误码失败而非静默挑选，因此挂载第二个 provider 不会悄悄改变已经能用的调用。轮询与获取按任务中记录的 provider 路由，绝不重新执行选择，因此任务不会在轮询与获取之间漂移到另一个后端。

### 失败与恢复

每个失败都是携带 `MediaErrorCode` 的 `MediaError`。选择类失败区分被指定但不存在的 provider（`MEDIA_PROVIDER_CONFIGURED_MISSING`）与存在但不可用的 provider（`MEDIA_PROVIDER_CONFIGURED_UNAVAILABLE`），也区分空注册表（`MEDIA_PROVIDER_UNAVAILABLE`）与有歧义的注册表（`MEDIA_PROVIDER_AMBIGUOUS`），因此调用方能分辨配置错误与缺失凭据。

<a id="content-check"></a>
### 内容检查

由 iPhone 或 iPad 应用发起的轮次（`Session.turnClientApp()` 为 `ios`）的生成会被检查。服务在调用 provider 之前，就提示词与参考图询问通过 `registerReviewer()` 注册的唯一审查方；在调用方取得结果之前，再就结果询问一次。声明 `checkedUpstream` 的 provider 在自己的服务器上检查，不会被重复询问。被拒绝的请求或结果以 `MEDIA_BLOCKED` 失败；没有审查方、没有答复，或无法从视频中取得画面帧时，以 `MEDIA_CHECK_UNAVAILABLE` 失败，因此不会返回任何未检查的内容。视频任务保留发起它的轮次的标记，所以由之后的轮次取回时，成片仍会被检查。

视频按画面帧检查：`src/frames.ts` 用 ffmpeg 每秒取两帧，并发送均匀分布于整段视频的八帧，宽度至多 640 像素。`ffmpegPath` 指定该程序；未设置时使用已安装的 `@aeven/ffmpeg-<platform>-<arch>` 包中的程序。两者都没有的部署，会在任务启动之前拒绝这类轮次的视频。视频的声音不检查。

其他任何客户端的轮次都以相同参数到达 provider，没有审查、取帧或等待。

图片请求携带提供方专用的 `guidanceScale`、`outputFormat` 与 `optimizePromptMode` 控制项；支持的值取决于所选模型。种子是提供方输入，不保证可复现。

-----

<a id="understand-the-implementation"></a>
## 理解实现

### 设计理念

seam 拥有选择、词汇与任务约定；provider 拥有协议与凭据。图片与视频共享一个 seam，理由与 `avn-web` 中搜索与抓取相同：它们共享 provider 标识、凭据、取消与错误，拆开会把这四样都复制一遍。

### 视频状态联合类型

`MediaVideoStatus` 为 `running | succeeded | failed`。它描述调用方接下来能做什么，而不是上游选择了什么称呼。该词汇沿用 OpenRouter 的，因为它是所调研 provider 中唯一枚举了自身状态的；其他 provider 映射到它。这种映射并非表面功夫——DeepInfra 对正在渲染的任务报告 `queued`，且根本不发布任何运行中状态，因此其适配器把 `queued` 映射为 `running`。若某个 provider 把 `queued` 当作"尚未开始"，它将误报自己运行过的每一个任务。

### 取回字节

`MediaVideoProvider.fetchVideo` 通过 provider 自身的内容路由取回，而不是任务体中携带的任何 URL。中介方的任务体可能指向任意上游 CDN——DeepInfra 指向的是实际服务该模型的厂商——针对这些主机的出口白名单是无界的。通过 provider 取回可以把出口固定在部署已经信任的主机上。

### 源码导航

- `src/types.ts`——请求、结果、任务与 provider 词汇，以及 `MediaError`。
- `src/index.ts`——`MediaRuntime` 服务：注册表、选择与任务路由。
- `src/bytes.ts`——为生成的图像字节打上媒体类型标签的签名嗅探。
- `src/frames.ts`——检查视频所用的画面帧。
- `src/vendor-route.ts`——厂商适配器共享的管道：凭据解析、对同一固定 origin 的 JSON 调用与字节取回、作业体翻译，以及由厂商的路径与请求体组装出的视频 provider。

<a id="model-experience"></a>
## 模型体验

间接体现，通过挂载它的消费方；本服务不注册工具、不贡献提示词，也从不向模型出现。

#### KV 缓存影响

无直接失效；请求前缀的任何变化由消费方拥有。

## 已知限制与推迟事项

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了本服务单独存在时的不完整之处，均为当前包约束。

- **无 invariant 伴随模块**——不发布运行时 invariant 伴随模块，因为该 seam 不拥有任何两个独立观察者可能产生分歧的关系：注册表是单个服务实例私有的，选择是它们的纯函数，因此检查只能复述它所守护的代码。
- **无模型目录**——seam 原样接受 provider 的模型 id，从不校验。哪些模型存在、其中哪些生成视频而非聊天，归属 provider 及其目录配置。
- **无存储**——seam 返回字节后即忘记它们。持久化、保留期与任何可寻址路由属于决定产物存活多久的消费方。
- **无轮询循环**——`videoStatus()` 只报告任务状态一次。调用方拥有自己的节奏，因此工具可以呈现进度而不是阻塞在 seam 内部。
- **仅在 provider 报告时提供费用**——图片结果或成功视频任务上的 `costUsdMicros` 在 provider 报告时携带调用方的扣费；不报告的 provider 让调用方看不到价格。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

本开发者备注是面向维护者的工作上下文：尚未决定的方向与开放问题。它明确不具权威性——已交付的行为、限制与理由位于上文各节。

#### 未来：模型目录

provider 知道自己哪些模型生成图片、哪些生成视频，所调研的两家都为其打了标签。这究竟应作为 seam 的目录方法存在，还是像 `avn-llm-pi-ai` 处理聊天目录那样留在各 provider 自己的配置中，尚未决定；由于调用方本就要指名模型，seam 没有它也能工作。

</details>
