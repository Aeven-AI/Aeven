---
description: "基于 ctx.motion 的 show_motion、review_motion、render_motion 工具与 motion 技能：把 HyperFrames 合成文件夹作为 MP4 影片展示，用只有模型可见的静帧审阅它，并按要求把它渲染为另一个 MP4。"
kind: "package-reference"
---

# @aeven/tool-motion

[English](README.md) | 中文

## 概述

`avn-tool-motion` 注册 `show_motion`、`review_motion`、`render_motion` 与 `motion` 技能。技能教模型规划影片、在工作区中编写 [HyperFrames](https://github.com/heygen-com/hyperframes) 合成、审阅、修改，并展示每一轮完成的结果。`show_motion` 把影片作为视频交给用户：它以 `reviewQuality` 把文件夹内的 `renders/<folder>.mp4` 更新到最新，自渲染以来没有源文件改动时保留它，上次审阅的成片仍是最新时复制它，否则渲染文件夹；随后通过 `ctx.attachments.saveProducedFile` 把该文件存为 `video/mp4` 附件，后者从磁盘读取文件而不把它载入内存。其结果以文件块引用该视频，由 Imagine 的视频卡片播放；在展示元数据中以 `film` 指明它并附上影片的宽高；并在 `producedFiles` 中记录该 MP4 及其存储副本，因此已创建文件的列表把影片显示为这个视频。`review_motion` 以 `reviewQuality`（默认 `high`）把影片渲染到文件夹内的 `renders/.review.mp4`（每次审阅都会替换它，并会被记录下来，使对未改动文件夹的 `show_motion` 直接存储它而不再渲染），并只把静帧返回给模型：可指定影片时间、在某个场景的时间窗内均匀分布，或在整部影片中均匀分布，还可裁剪到画面的某个 `region` 并以原始尺寸呈现；用户看到的影片保持不变。每次审阅还会每隔 `auditStepSeconds` 测量整部影片，并列出 `ctx.motion` 发现的问题：被裁切、重叠、超出画面、低于字号下限、过淡或在屏时间过短的文字，以及未加载的字体。二者都会先读取 `index.html`，拒绝无法按原样渲染的合成：根元素没有时长、场景文件不存在，或场景超出影片末尾。`show_motion` 还会拒绝比同一会话中同一文件夹上次展示的时长短于 `shrinkRatio` 的影片，除非调用传入 `force`。`render_motion` 按用户要求的路径、帧率或质量把文件夹渲染为 MP4，并以同样的方式存储它。它们都等待 `ctx.motion`，因此没有渲染器的组合都不会出现。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在提供 `ctx.tools`、`ctx.attachments` 与 `ctx.fs` 的 Host 组合旁按会话挂载。工具与技能只在 `ctx.motion` 存在时注册，因此没有渲染器的组合会激活该插件但不注册任何内容；`ctx.skills` 为可选项，用于添加该技能及 `/motion`。`maxStills`（默认 8，最多 16）限制一次 `render_motion` 调用可请求的静帧数量，`maxReviewStills`（默认 12，最多 16）限制一次审阅的静帧数量，`shrinkRatio`（默认 0.5）决定重新展示的影片可比上次展示的短多少，超出则需要 `force`。`auditStepSeconds`（默认 0.25）是一次审阅所测量的影片时间之间的间隔，`maxAuditSamples`（默认 120，最多 240）限制其数量，影片更长时会加大间隔。每次渲染都携带会话的沙箱策略，限定在账户沙箱内的渲染器（如 [`avn-motion-sandbox`](../motion-sandbox/README.zh.md)）需要它。

两个工具都需要必填的 `composition`。它像文件系统工具那样经由 `ctx.fs` 解析：相对会话工作目录，或对于没有工作目录的聊天，相对沙箱策略的工作区根目录。`output` 默认为合成文件夹内的 `renders/<folder>.mp4`。`show_motion` 可选 `force`；`review_motion` 可选 `times`，或 `scene` 与 `stills`，以及以画面像素表示的可选 `region`（`[x, y, width, height]`）；`render_motion` 可选 `fps`、`quality` 与 `stills`。两个路径都必须位于会话的工作区根目录内，会话没有时则位于策略的根目录内。

-----

<a id="understand-the-implementation"></a>
## 理解实现

工具校验参数，通过 `ctx.motion.resolve()` 解析请求并渲染。它用 `saveFile` 存储 MP4，用 `saveImage` 存储每张静帧。存储被拒（如超出附件大小上限）时，影片仍保留在磁盘上，结果报告拒绝原因而不让调用失败。结果复用 [`avn-tool-media`](../../media/tool-media/README.zh.md) 的 `fileBlockRef` 与 `imageBlockRef` 来恢复附件品牌类型。Imagine 客户端把 `render_motion` 列入其视频工具，因此由同一张卡片播放影片。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到的内容

[`render_motion` schema](../../../docs/tool-catalog.zh.md#aeventool-motion)：必填的 `composition` 文件夹，以及可选的 `output`、`fps`、`quality` 与 `stills`。描述说明了文件夹结构、渲染耗时约等于影片时长，以及影片会直接展示给用户、无需复述。

#### Token 影响

工具可见的每次请求都有固定的 schema 成本。

#### KV Cache 影响

定义与可见性不变时，前缀保持稳定。

### 技能

#### 模型看到的内容

技能目录列出 `motion` 及其描述。加载后返回规划、视觉风格、布局、合成、动效与审阅的说明。

#### Token 影响

目录条目每次请求约花费几十个 token；加载的正文每次加载约 2,900 个 token。

#### KV Cache 影响

技能注册期间目录条目保持稳定。加载的正文追加到历史中。

### 工具调用历史与结果

#### 模型看到的内容

一行文字给出 MP4 的相对路径、时长与尺寸，并说明影片已展示，或无法附加的原因。随后是影片的文件块，以及每张静帧的图片块。`review_motion` 的结果在静帧之前多一个文本块：一行说明测量检查未发现问题，或每个发现一行，给出其严重程度、规则、影片时间、元素、文字与修改建议。

#### Token 影响

影片是一个文件块，模型读取其存储的文本。每张静帧在之后携带它的每次请求中都会消耗视觉 token，直到压缩或请求图片卸载将其替换。

#### KV Cache 影响

仅追加；不会使先前的前缀复用失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **无不变量伴随包** — 不发布不变量伴随包：工具不持有持久状态；存储与渲染分别由 `ctx.attachments` 与 `ctx.motion` 负责。
- **渲染会占住调用** — 整个渲染期间调用保持打开，调用处不显示进度。

<a id="dev-note"></a>
### 开发备注

无。
