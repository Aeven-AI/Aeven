---
description: "位于 /created 的“创作”页面及其侧栏行：把 Æven 在账户各会话中完成的每个文件呈现为按日期分组的卡片，提供类型筛选、搜索、图片与视频的灯箱，以及打开文件或其会话的弹窗。"
kind: "package-reference"
---

# @aeven/client-ui-artifacts

[English](README.md) | 中文

## 概述

“创作”页面把 Æven 在账户各会话中完成的文件呈现为按日期分组的卡片，提供“全部”“应用”“图片”“视频”“幻灯片”“简历”“文档”筛选以及搜索。普通点击图片或视频会打开会话的灯箱，在页面列出的所有图片（或所有视频）之间翻页；下载按钮左侧的“打开聊天”按钮像弹窗中的“打开聊天”一样，打开当前文件的聊天；“打开聊天”左侧的“分享”按钮在灯箱上方打开当前文件的分享对话框。普通点击其他卡片会打开一个与 Inspiration 页面弹窗布局相同的弹窗：卡片图片（Markdown 文档则为其正文）旁是标题、类型与日期，并带若干操作。“打开聊天”打开卡片所属的会话，并在右侧栏的 Files 窗格中显示该文件。位于“查看”（或“打开”）与“打开聊天”之间的圆形“分享”按钮在弹窗上方打开该文件的分享对话框；三个按钮均为黑底白字，两个带文字的按钮平分该行宽度。消息分享插件提供 `shareLinks` 时才显示“分享”。另一个操作（应用为“查看”，其他文件为“打开”）打开文件本身：应用打开其已发布的网站（未发布时打开其预览网站：桌面 Host 上经 `sitePages.openIn` 在页面的默认浏览器中打开，其他情况以及没有页面文件的应用（如手机应用）经 `sitePages.view`），桌面 Host 上的文件用其自己的应用打开，其他情况在新的浏览器标签页中打开文件；Markdown 文档以及桌面上只有存储副本的文件没有这一操作。Markdown 文档的弹窗在正文淡入时从加载高度增长到正文的高度。带修饰键的点击会在新标签页中打开卡片自己的链接。重新加载时，页面先从浏览器存储显示上次的列表，同时由 Host 读取新列表。列表、搜索与图片都来自 Host；Host 不可达时，页面显示保留的列表，若没有保留的列表则显示“重试”。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当 Web 客户端应当提供“创作”页面时编排本插件。它注入 `slots`、`locale`、`uiWorkspace`、`sessions`、`remote` 与 `remote.artifacts`，并在 `sidebarFiles`、`remote.session` 与 `remote.workspaceFiles` 存在时读取它们；本插件没有配置项。`apply` 在插件 fiber 的 effect 中注册 `artifacts` 字典（英文、中文、西班牙文）、起始地址、侧栏行与页面，因此销毁 fiber 会撤下这一切。

页面通过 `uiWorkspace.registerStartAddress` 声明七个起始地址：`/created` 对应“全部”，`/created/apps`、`/created/images`、`/created/videos`、`/created/slides`、`/created/resumes` 与 `/created/documents` 对应各个筛选，因此筛选后的视图可以被链接和重新加载。每个声明都设置输入框占位文字（“做点什么”）与 `builtInWorkspace: true`，因此在这里输入的消息会在内置 Workspace 中开始一个聊天，而不是在当时打开的项目文件夹中。每个地址都用同一个页面填充 `conversation.start` 插槽，并选中对应的筛选；按下某个筛选会打开该筛选的地址。

`sidebar.nav` 中的“创作”行位于 order 1，在 Bots 之下、Inspiration 之上，链接到 `/created`；普通点击会就地打开页面并清除任何搜索，带修饰键的点击交给浏览器处理。

页面用 `remote.artifacts.list` 读取列表，每次调用读取一页会话，沿 `nextCursor` 读到它为 `null` 为止，因此较早的会话仍在读取时，最先的卡片就已显示。输入停顿 150 ms 后，页面用 `remote.artifacts.search({ query })` 搜索，并在应答报告 `complete: false` 时每 2 s 再搜索一次；搜索保持页面的日期顺序，只显示所选筛选中的匹配项，查询词以 `#!q=<text>` 写入地址，因此重新加载或后退按钮会恢复搜索。`artifacts/change` Remote 事件会替换显示列表与保留列表中某个会话的产物。

已发布应用左上角的按钮会在新标签页中打开其公开地址，悬停时保持不变。其他有公开链接的文件在该位置显示分享标记，点击打开该链接；页面每绘制一批卡片就询问一次 `shareLinks.fileLinks`，分享对话框关闭后再为所有已绘制的卡片询问一次。会话列表加载期间，点击缓存的卡片会直接跟随其链接。卡片的链接是其会话的地址，文件在 hashbang 片段中指明，即 `/c/<uuid>#!file=<path>&copy=<attachment id>`。应用页面以代码显示期间（例如按下应用卡片的“源代码”或 Files 窗格的源码切换按钮之后），片段会附加 `&view=source`，带有它的地址通过 `sidebarFiles.source` 打开该页面；页面重新以运行状态显示后该部分随即去掉。在卡片弹窗中点击“打开聊天”、单独打开链接（例如在新标签页中或重新加载），以及在该会话已显示时进入链接，都会在 Files 窗格可用后调用 `sidebarFiles.open(sessionId, path, copy)`；产物有存储副本时，传入该副本的 `/api/attachment-file` URL。只要某个 Files 标签显示该文件（通过 `sidebarFiles.shows` 与 `sidebarFiles.subscribe` 读取），地址就保留片段，因此重新加载会再次打开该文件；当没有标签显示该文件时（例如读者关闭它或转到其他会话），或侧栏没有可显示它的查看器、或报告其缺失时，片段会从地址中移除。另一台设备持有、在此没有存储副本的文件（页面除外）的卡片，在“创作”页面上通过 `sidebarFiles.showMissing` 显示缺失文件对话框，而不打开其会话。带有 `site` 的卡片（本设备缺少其文件的已发布应用）链接到该地址，并在新标签页中打开它。

其他 Client 插件通过本插件提供的 `artifactLinks` 服务以同样方式打开文件：`artifactLinks.open({ sessionId, path, attachmentId })` 在 Files 侧栏中打开文件，并在某个 Files 标签显示该文件期间把其片段保留在地址中，产出应用卡片的预览正是借此在重新加载后保留。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

页面打开时绘制 24 张卡片，读者每次接近最后一张卡片两屏以内时再绘制 12 张。卡片只在其显示内容改变时重绘；再次读取的列表若包含相同文件，页面不作任何改变。

每个产物有一个 Host 类型（`page`、`image`、`video`、`slides`、`document`、`pdf`）以及可选的系列（`resume`、`deck`）。页面显示在“应用”下，属于简历或演示文稿时也显示在“简历”或“幻灯片”下；图片显示在“图片”下；视频显示在“视频”下；幻灯片显示在“幻灯片”下；文档或 PDF 按其系列显示在“简历”或“幻灯片”下，否则显示在“文档”下。卡片按“今天”“昨天”“过去 7 天”“过去 30 天”分组，之后每个日历月一组，最新的在前；每行四张，内容宽度低于 721 px 时三张，低于 449 px 时两张。

卡片按顺序尝试图片地址（`pictures.ts`）。每种类型都先请求 Host 在 `/api/artifact-preview` 的卡片图：一张小的静态图，按会话和路径寻址；列表给了产物 `thumb` 时，还按该图片 id 寻址，这使浏览器可以永久保留该应答。Office 或 iWork 文件在此之前先请求同一 Session 在它旁边导出的 PDF 的图片。图片或视频随后回退到其存储副本，或者在没有保留副本且文件在本设备上时，经 `sidebarFiles.fileUrl` 回退到文件本身。仅存储的产物（例如生成的图片或视频片段）以及不在本设备上的文件，请求由存储副本绘制的卡片图；不在本设备上且没有副本的文件显示另一台设备为它存储的图片，否则不显示图片。同时最多加载四张图片，页面经 HTTP/2 或 HTTP/3 加载时为八张，距视口 300 px 以内的卡片优先。页面先绘制 48 张卡片，读者每次滚动到距最后一张已绘制卡片一屏以内时再绘制 48 张；用返回按钮回到同一历史条目时，页面绘制离开时的卡片数并滚回原来的位置。页面打开某个筛选标签的地址时，以及快速搜索的结果到来之前，筛选标签下方的一个加载指示遮住所有卡片。它完全淡入后一直保留，直到卡片绘制完成且屏幕上的图片加载完毕，卡片列出后最多保留 1 秒，然后在所有卡片一起淡入的同时淡出。卡片背景取图片下半部分的平均颜色。没有任何图片能加载的卡片显示其类型的文件图标。

Motion 影片是 `video`。调用存储了页面的影片以 `pending` 列出，没有副本：它的卡片在每次页面访问中向 `/api/motion/film-video` 提交一次该 Session 与调用，视频存储后 Host 的变更通知替换该卡片。

浏览器在 `localStorage` 中按登录账户各保存一条记录，键为 `aeven.created.<userId>`（未登录时为 `local`）：上次完整的列表，以及最多 4,000 条图片结果（加载成功的地址与卡片颜色），每 500 ms 最多写入一次。重新加载的页面从浏览器缓存绘制保留的卡片；新读取的每一页替换其中各对话的卡片，因此新成果随第一页显示，完整的列表随后替换其余卡片。没有任何图片来源加载成功的卡片也按此保存：下次访问立即显示它的纸质卡片，不显示加载动画，并在它后面再请求一次各个来源。

| 文件 | 内容 |
|---|---|
| [src/client/index.ts](src/client/index.ts) | 起始地址、侧栏行、Remote 调用、图片来源、产物链接 |
| [src/client/ArtifactsPage.tsx](src/client/ArtifactsPage.tsx) | 筛选、搜索、列表读取、日期分组、卡片、灯箱 |
| [src/client/ArtifactDialog.tsx](src/client/ArtifactDialog.tsx) | 卡片的弹窗 |
| [src/client/links.ts](src/client/links.ts) | 产物链接的格式与解析 |
| [src/client/kept.ts](src/client/kept.ts) | 按账户保存的浏览器记录 |
| [src/client/groups.ts](src/client/groups.ts) | 日期分组与按会话更新列表 |
| [src/client/slots.ts](src/client/slots.ts) | 图片队列：同时四张；页面经 HTTP/2 或 HTTP/3 加载时同时八张 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

阅读这些以了解卡片交接到的界面，以及承载本页面的外壳。

- [ui-sidebar-files](../ui-sidebar-files/README.zh.md) —— 打开卡片文件的 Files 窗格。
- [ui-workspace](../ui-workspace/README.zh.md) —— 起始地址与内置 Workspace。
- [Web 客户端架构](../../../docs/subsystems/web-client.zh.md) —— 浏览器插件行如何加载并注册插槽。

-----

<a id="model-experience"></a>
## 模型体验

无，因为页面只通过 `artifacts` Remote 读取账户的产物并在 Files 窗格中打开它们；它不注册工具、schema 或提示词段落，在“创作”地址上输入的消息是读者自己的消息，由会话负责。

#### KV Cache 影响

无；页面不发送模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定页面展示什么，以及把什么留给 Host 与 Files 窗格。

- **无不变式伴生入口**——不发布运行时不变式伴生入口，因为本包保存的唯一状态（上次列表与图片结果的浏览器记录）是显示缓存，每次完整的 `artifacts.list` 读取都会替换它，因此 Host 的应答是唯一权威，不存在可供观察者检查的自有关系。
- **打开文件需要 Files 窗格**——没有 `sidebarFiles` 时，卡片只打开其会话，产物链接也只打开会话。
- **搜索在 Host 上运行**——匹配项来自 `artifacts.search`；Host 仍在建立索引时，结果会随每次 2 s 的重试增加，而不是一次全部到达。
- **筛选集合是固定的**——六个筛选即上文所列；PDF 没有自己的筛选，按其系列显示在“简历”“幻灯片”或“文档”下。
- **保留的列表按浏览器保存**——拒绝存储的浏览器什么也不保留，因此每次加载都要等待 Host 才显示卡片。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
