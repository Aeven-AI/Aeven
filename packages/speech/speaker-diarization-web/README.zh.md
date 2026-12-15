---
description: "浏览器中的说话人分离：在 Web Worker 中以 WebGPU 运行 Host 分离器的 pyannote 与 WeSpeaker 流程，供没有原生分离器的 Host 使用。"
kind: "package-reference"
---

# @aeven/speaker-diarization-web

[English](README.md) | 中文

## 概述

`ctx.browserDiarization` 在读者的浏览器中为会议录音标注说话人，供无法运行 [speaker-diarization](../speaker-diarization/README.zh.md) 的 Host 使用，例如托管应用。它与 Host 分离器运行同一流程——pyannote segmentation 3.0、WeSpeaker ResNet34 声纹模型，以及相同的聚类与片段铺排——在 Web Worker 中以 WebGPU 执行；对同一段音频，其片段与 Host 的结果在微秒级一致。两个模型与 ONNX Runtime WebAssembly 二进制共 58 MB，传输约 38 MB，在打开录音机时一次性下载到 Cache Storage，每次加载都按大小与 SHA-256 校验。没有 WebGPU 适配器的浏览器报告 `unavailable`，录音时不标注说话人。

## 目录

- [使用本包](#use-this-package)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 Web 构建附带该 worker 的 Host 上组合 `@aeven/speaker-diarization-web`：Host 一半把设置写入所服务的页面，浏览器一半提供 `browserDiarization`。`start()` 启动 worker，worker 通过 `state` 报告 `unavailable`、`unprepared`（附待下载字节数）、`checking`、`downloading`、`ready` 或 `failed`；`prepare()` 下载缺失文件并加载模型；`diarize(samples, signal)` 接收 [-1, 1] 区间的 16 kHz 单声道采样，返回铺满录音的片段，足够长的片段附带单位长度的声纹。录音机仅在 Host 分离器报告 `unavailable` 时使用它。`clusteringThreshold`、`minDurationOn`、`minDurationOff` 与 `minEmbeddingSeconds` 的含义与 Host 分离器相同；`segmentationBatch` 设定一次送入 GPU 的 10 秒窗口数，`progressIntervalMs` 设定下载进度的报告间隔。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [speaker-diarization](../speaker-diarization/README.zh.md) — 与本包共享流程与模型锁定的 Host 分离器。
- [ui-sidebar-meeting](../../client/ui-sidebar-meeting/README.zh.md) — 录音机，负责选择 Host 或浏览器分离器。

-----

<a id="model-experience"></a>
## 模型体验

无，因为它只在浏览器中为录音机按声音切分录音，不注册提示词、工具或会话事件。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **无不变量配套** — 不发布不变量配套，因为 worker 持有唯一的状态值，所有观察者都通过 `state` 读取它，不存在可能分歧的第二个观察。
- **仅限 WebGPU** — 在 CPU 上浏览器运行声纹模型太慢，跟不上会议，因此没有 WebGPU 适配器的浏览器不标注说话人。
- **单线程** — 所服务的页面没有跨源隔离，因此 ONNX Runtime 的 WebAssembly 回退路径以单线程运行。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

`apps/web` 的 Vite 配置把 `src/worker.ts` 构建为独立的模块脚本，并以内容哈希命名在其旁输出 ONNX Runtime 二进制，通过 `<meta name="avn-diarization-worker">` 告知页面。`tests/parity.e2e.ts` 在 sherpa-onnx 的四人示例上把引擎与 sherpa-onnx Node 插件比对。

</details>
