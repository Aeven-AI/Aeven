# Agent Note：从“已创建”打开的视频与影片边加载边播放

Status: implemented

[English](2026-12-04-stored-media-plays-while-loading.md) | 中文

## 问题

一位用户报告，从“已创建”页面打开到右侧栏的视频和影片要很久才开始播放，尽管文件早已存储。原因有两个：

- **生成的 MP4 把索引放在末尾。** Aeven 视频片段从 provider 到达时的布局是 `ftyp`、`mdat`、`moov`：播放器显示首帧前所需的 `moov` box 位于 14.7 MB 媒体数据之后，浏览器因此要先取回片段末尾乃至整个片段，才能显示首帧。
- **影片重新打包其文件夹。** `MotionStage`（`avn-client-ui-sidebar-files`）先向 `/api/motion/preview` 请求合成文件夹的新包，只有 Host 缺少该文件夹时才使用“已创建”链接指名的存储副本。该包约 21 MB HTML，以 `no-store` 提供，因此每次打开都重新构建并下载；而存储副本不可变，浏览器会缓存它。

## 决定

- **`ctx.media.fetchVideo` 返回 moov 在前的 MP4 片段。** `MediaService.fetchVideo`（`avn-media`）让每个 `video/mp4` 片段经过 `fastStartMp4`：它把 `moov` box 移到 `mdat` 之前，并按其长度移动 `stco` 与 `co64` 块偏移，与 `qt-faststart` 相同；媒体数据不被改动。已以 `moov` 开头的片段、分片片段、它无法读取的非 MP4 字节，以及 32 位偏移会溢出的片段，保持 provider 给出的样子。改写放在服务中，因此覆盖每个视频 provider。
- **以存储副本打开的影片播放该副本。** `MotionStage` 先取回存储副本，副本加载失败或未指名副本时退回文件夹的包。存储副本的导出 MP4 向 `/api/motion/export-call` 请求其指名的影片，在持有文件夹的 Host 上渲染文件夹，在其他 Host 上渲染存储副本（[托管版影片下载](2026-12-04-hosted-film-download-renders-mp4.zh.md)）；只有回答 404 时，副本才按其页面保存。

## 考虑过的替代方案

**对每个存储片段运行 ffmpeg `-movflags +faststart`。** 得到相同布局，但每个片段多一个子进程和一个临时文件，并要求每个 Host 都有 ffmpeg；在内存中移动一个 box，对 14.7 MB 片段耗时 1.7 ms。

**在 `generate_video`（`avn-tool-media`）存储片段前改写。** 只覆盖该 Consumer 的片段；`ctx.media` 的每个 Consumer 都通过服务取得片段。

**继续播放文件夹包并缓存它。** 包反映文件夹当前的文件，没有可用于缓存的稳定标识，而“已创建”卡片已经指名它所显示的副本。

## 影响

新片段从开头字节开始播放。此改动之前存储的片段保持原布局，因为存储副本按内容寻址，其 id 不能改变。从“已创建”打开的影片显示该卡片指名的版本，即使其文件夹之后有变化；对话中最新的影片卡片仍播放文件夹当前的文件。

## 验证

`packages/media/media/tests/faststart.spec.ts` 把 `moov` 移到 `mdat` 之前，`stco` 与 `co64` 偏移移动后仍指向相同的媒体字节，并保持已快速启动、分片、非 MP4 与无法读取的片段不变；`media.spec.ts` 检查 `fetchVideo` 只改写 `video/mp4`。在一个已存储的 14.7 MB Aeven 片段上，改写保持字节长度，ffprobe 读出 4.0 秒内 96 帧，解码帧与原片段逐帧一致。`packages/client/ui-sidebar-files/tests/motion-stage.client.spec.tsx` 在不请求 `/api/motion/preview` 的情况下播放指名的副本，副本失败时退回文件夹，导出时请求 Host 渲染副本的影片，并在 404 时保存存储页面；没有此改动时，副本与 404 用例会失败。
