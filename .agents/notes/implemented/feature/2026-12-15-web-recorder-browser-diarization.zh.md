# Agent Note：Web 上的录音机，在浏览器中标注说话人

Status: implemented

[English](2026-12-15-web-recorder-browser-diarization.md) | 中文

## 问题

托管应用没有录音机：其侧栏入口打开桌面衔接对话框，因为托管 Host 不运行原生分离器，且托管包的注释称录音音频无法到达它。在桌面上录制的录音只通过账户同步在 Web 上显示转录，从不显示音频；文件云也不保留音频副本，因为音频文件夹的 id 不是文件云接受的 UUID 形式。

## 决定

`@aeven/speaker-diarization-web` 把 Host 分离器的 sherpa-onnx pyannote 流程移植为 TypeScript——Kaldi fbank、powerset 解码、全连接聚类、计数聚合，以及来自 `@aeven/speaker-diarization/stretches` 的共享 `tileStretches`——并通过 ONNX Runtime Web 在 Web Worker 中以 WebGPU 运行两个模型。Float32 舍入与 sherpa-onnx 完全一致，因此 `tests/parity.e2e.ts` 在 sherpa-onnx 的四人示例上与原生插件的片段和声纹一致。模型锁定放在 `@aeven/speaker-diarization/assets`，由两个分离器共享；声纹模型锁定到不可变的 Hugging Face 版本，因为 sherpa-onnx 在 2026-12-07 替换了其 GitHub 发布资产。录音机仅在 Host 分离器报告 `unavailable` 时使用浏览器分离器。对于不提供带时间句子的识别器（`SpeechProviderInfo.timedSegments: false`，即托管的 DeepSeek 识别器），语段中每个声音的部分单独转录；这些部分取自同一段已去除停顿的音频。托管包编排录音机、`recordings` 与浏览器分离器；桌面衔接的 `meeting` 启动器在 Chromium 浏览器之外以 `overPane` 注册，因此 Firefox、Safari 与 iOS 上的 Chrome 仍显示对话框；Android 上的 Chrome 无法共享电脑音频，只录制麦克风，也不加载浏览器分离器。录音音频存放在账户 Aeven 文件夹内的 `.recordings` 中（`ctx.aevenFolder.folderOf`），不再单独共享文件夹，因此随该文件夹到达每台桌面、托管 Host 与文件云，并计入账户的存储配额；上传中的文件带文件同步会忽略的 `.tmp` 后缀。转录本已通过 `recordings` 文档传输，而托管 Host 是两层同步中的一台设备。

## 考虑过的替代方案

- **sherpa-onnx 的 WebAssembly 构建。** 已否决：它只能用 CPU，且不含说话人声纹提取器。
- **以 CPU 上的 WebAssembly 作为回退。** 已否决：声纹模型在浏览器中每个片段需 1–7 秒，跟不上会议。
- **以 UUID id 单独共享录音文件夹。** 已否决：在托管 Host 上它不计入每账户沙箱配额，并且让每台设备的文件同步为每个账户多出一个文件夹。
- **更大的窗口位移以节省计算。** 已否决：0.5 会合并四位说话人中的两位，而 sherpa-onnx 默认的 0.1 能区分他们。

## 影响

每个浏览器一次性下载 58 MB（传输约 38 MB）。每台设备首次读取某账户的音频时，会把它在 `dataRoot` 下保存的音频移入 Aeven 文件夹；旧的 `recordings-<hex>` 文件同步文件夹会在下次启动时从每台设备的文件同步中移除。桌面会改用重新锁定的声纹模型。
