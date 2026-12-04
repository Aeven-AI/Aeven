# Agent Note：托管版 Web 的影片下载渲染 MP4

Status: implemented

[English](2026-12-04-hosted-film-download-renders-mp4.md) | 中文

## 问题

在 chat.aeven.io 上，动态影片的下载保存了一个 15.7 MB 的 HTML 文件，而不是 MP4。该对话曾在桌面上运行，因此调用记录的合成文件夹位于 `/Users/...` 下，托管 Host 并不持有它。`POST /api/motion/export-call` 回答 404 `FOLDER_ABSENT`，卡片便退回保存影片的存储副本，即 `show_motion` 为没有该文件夹的设备存储的自包含页面。从“已创建”打开的 Files 窗格影片查看器通过 `/api/motion/export` 也是同样结果。

## 决定

- **没有文件夹的 Host 渲染存储的影片。** `export-call`（`avn-api-motion`）按调用 id 或该调用所存影片的附件 id 找到 `show_motion` 调用；本 Host 持有文件夹时渲染文件夹，否则读取存储的影片并渲染该页面。MP4 写到对话工作区根目录下的 `.cache/aeven-motion/<film>/<name>.mp4`，文件同步会跳过该位置；其 sidecar 让下一次下载复用它，因为存储的影片永不改变。没有存储影片的调用，或本设备上没有代表其工作区文件夹的对话（`WorkingDirectoryUnavailableError`），仍回答 404 `FOLDER_ABSENT`，只有这时客户端才保存页面。
- **`ctx.motion` 渲染打包页面。** `MotionRenderRequest.page`（`avn-motion`）携带一部已打包成单一文档的影片；此时 `compositionDir` 只指明渲染运行的文件夹。`avn-motion-sandbox` 把页面连同内联媒体原样发送给 `render-motion`；`avn-motion-hyperframes` 先把每个 base64 `data:` URL 解包到私有临时文件夹的 `assets/` 中，因为其生产器拒绝超过 16 MiB 的 `index.html`。
- **Files 窗格请求它所显示的影片。** `MotionStage` 以副本的附件 id 通过 `export-call` 导出存储副本，因此得到与对话卡片相同的“文件夹或存储影片”渲染。

## 考虑过的替代方案

**用 replay 路由从日志重建合成。** replay 只覆盖对话自己的 `write` 与 `edit` 调用产生的文件；以其他方式取得或生成的图片、音频与素材会缺失，而存储的影片包含全部内容。

**为每个渲染器都解包存储影片。** 沙箱命令把 stdin 上的页面写入它自己的临时文件夹，相对资源路径在那里无法解析，因此它需要内联媒体；每个渲染器各自把页面转成它能读取的输入。

**渲染到工作区外的临时文件夹。** 沙箱渲染器要求其路径位于策略的工作区根目录内；该根目录内的 `.cache` 会被文件同步跳过，并为下一次下载保留 MP4。

## 影响

在托管版下载桌面对话的影片时，现在要等待云端渲染，两分钟的影片可能需要几分钟，期间显示卡片的进度弹窗；每部影片每种质量消耗一次 Host CPU。托管渲染不带音频，与任何托管导出相同。渲染出的影片是该调用存储的版本，而不是之后对桌面文件夹的修改。

## 验证

`packages/motion/api-motion/tests/stored-film.spec.ts` 按调用 id 和按影片找到调用，以工作区根目录作为渲染文件夹在 `.cache/aeven-motion` 下渲染存储页面，复用以相同质量记录的影片，并在没有附件存储时失败。`packages/motion/motion-hyperframes/tests/unpack.spec.ts` 把 data URL 移入 `assets/`，并保留空的 `data:` 字面量。`packages/client/ui-sidebar-files/tests/motion-stage.client.spec.tsx` 以附件 id 把存储副本的导出发送给 `export-call`，并只在 404 时保存页面。来自所报告对话的真实 21.7 MB 存储影片缩短为一秒后，作为单一页面在 HyperFrames 渲染时以 `COMPOSITION_TOO_LARGE` 失败，经 `unpackPage` 解包后以 1920×1080 带音频渲染成功。
