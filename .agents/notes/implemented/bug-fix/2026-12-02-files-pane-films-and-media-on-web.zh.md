# Agent Note：Aeven Web Files 面板中的影片、图片与文件列表

Status: implemented

[English](2026-12-02-files-pane-films-and-media-on-web.md) | 中文

## 问题

在 Aeven Web 上，于 Files 面板中打开的 Motion 影片显示“This film is not available on this device”。托管 bundle 关闭了 `api-motion` 的文件夹路由，因为它们读取任意 Host 绝对路径，所以 `/api/motion/preview` 回答 204，面板只能播放影片的存储副本；智能体编辑过、但没有新的 `show_motion` 调用的文件夹没有存储副本。

制作影片的轮次会在“已编辑”和“已创建”下列出其 HTML 源文件（`index.html`、`compositions/<scene>.html`），读者无法使用它们：影片卡片已经展示了影片。

在面板中打开的图片在字节到达之前只显示空白列，之后的每次查看都要等待一次对 Host 的请求，因为 `/api/workspace-file` 的应答在每次使用前都要用其 `ETag` 核对（[文件缓存](../architecture/2026-12-02-web-file-cache-service-worker.zh.md)）。

## 决定

`folderRoutes` 关闭时，`api-motion` 注册以对话为参数的预览与导出：`GET /api/motion/preview?sessionId=&dir=` 与携带 `{ sessionId, dir }` 的 `POST /api/motion/export`。文件夹的 `index.html` 通过 `workspaceFiles.locateFile` 解析，即 `/api/workspace-file` 的读取规则，因此另一个账户的文件夹读作不存在。`motion-sandbox` 只打包文件夹内的文件，导出在该对话的沙箱策略下渲染并直接回答 MP4，与 `/api/motion/export-call` 相同。面板在两个请求中都附上对话；开启文件夹路由的 Host 忽略它。

轮次的文件列表不再列出影片自身的文件：该轮次 `show_motion`、`review_motion` 或 `render_motion` 调用指明的文件夹内的所有文件、所有 `compositions/<scene>.html` 场景文件，以及包含此类场景的文件夹中的文件。`session-turn-outline` 中的共享读取函数 `withoutFilmSources` 同时服务于客户端的轮次折叠与 Host 的 `turnDeliverables` 投影，后者记录每个轮次的影片文件夹（`stateVersion` 2）。Created 页面已按同样的布局把这些文件合并为一张影片卡片。

面板在图片加载完成之前显示一个使用主题凹槽色（浅色主题为 `#f2f2f2`）的圆角方块与加载标记。

列表条目带有每个文件的 `stamp`，即列表本已读取的文件系统版本与大小。面板把它作为 `v` 加到其目录树列出的图片、视频或音频文件的 URL 上，`/api/workspace-file` 以 `immutable` 回答 `v` 等于当前 stamp 的请求，因此 service worker 在之后的查看中不发请求即可提供。文件变化后 stamp 不同，URL 也不同，文件缓存会移除较旧的带 stamp 副本。在其文件夹被列出之前打开的文件在该次查看中保持普通 URL，因此其字节只加载一次。

## 考虑过的替代方案

**为托管 Web 开启文件夹路由。** 它们读取任意 Host 绝对路径，一个账户就能读取另一个账户的文件。

**从轮次列表中隐藏所有 HTML 文件。** 智能体为读者制作的页面是交付物；只有影片的源文件不是。

**在每个文件 URL 中加入 stamp。** 聊天卡片和 Created 页面按路径命名文件而不带版本，因此每处都需要先请求 stamp，其往返开销与它所替代的 `ETag` 核对相同。目录树列表本已持有版本。

## 影响

只要影片文件夹位于调用方自己的对话中，Aeven Web 就能在面板中播放并导出它，无需存储副本。在关闭文件夹路由的 Host 上，`api-motion` 的预览与导出现在需要 `ctx.workspaceFiles`、`ctx.sessionController` 与 `ctx.fs`。`turnDeliverables` 投影的状态版本升为 2，因此已存储的投影状态会从日志重新折叠。面板从聊天卡片或 Created 页面打开、且目录树尚未列出其文件夹的文件，每次查看仍要用 `ETag` 核对。
