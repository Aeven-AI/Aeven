---
description: "Web GUI 的产出文件与可点击文件引用：已完成轮次末尾的产出文件行，以及收尾正文中的行内代码链接；供产出物体验的用户与维护者阅读。"
kind: "package-reference"
---

# @aeven/client-ui-deliverables

[English](README.md) | 中文

## 概述

本包渲染已完成轮次末尾的产出文件行——列出修改工具创建或修改的文件——并把收尾正文中匹配的行内代码引用转为链接，让被点名的文件在宿主中打开。词表来自修改工具自身的 `locations`，而非收尾正文——无论模型是否记得点名，产出文件都会被列出。正式提供的组合中只有 Web patch 加载本包；删除其 cordis.yml 条目会同时移除指引、文件行与正文链接。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

与 `ui-conversation` 一起挂载本插件；已完成轮次随即以产出文件行收尾，位于收尾消息正文与其动作页脚之间。新文件胶囊和编辑文件行通过 `sidebarFiles.open` 在 Files 侧栏预览选定文件，结果记录了存储副本时一并交给它，使另一台设备写出的媒体文件也能在那里播放；没有侧栏查看器的非文本文件在页面为 loopback 且 Host 能打开路径时于默认应用中打开，否则在结果记录了存储副本时（例如由账户另一台设备运行的对话）通过 `/api/attachment-file` 下载该副本，未记录时通过 `sidebarFiles.fileUrl` 下载。产出的视频或音频文件还会在表格上方就地播放，有记录的存储副本时来自该副本，否则来自 `sidebarFiles.fileUrl`；两种来源都无法提供的文件只保留其行。产出的图片会像生成图片那样绘制在表格上方：通过对话的图片渲染器（轮次尾部所有者的 `renderImages`）绘制在 3:2 或 2:3 的框中，单张横图占满整栏，单张竖图占三分之二，来源是该轮次任一工具结果共享的副本的完整图片引用。轮次没有其引用的图片从其存储副本的 URL 显示，两种来源都无法提供的图片回到其行。本插件发布的 `produced-images` 轮次数据索引列出轮次命令声明的图片。回复总是在其放置位置绘制它显示的图片，尾部会略去该轮次某条回复通过存储副本显示的图片（轮次尾部所有者的 `shownImages`，即 `reply-images/stored` 记录的附件 id）；其行仍留在文件表中。收尾消息提到的文件按其行的方式打开：先在 Files 侧栏中打开其存储副本。本 Host 与存储副本都没有的文件既不下载，也不交给 Host 打开器：`sidebarFiles.open` 报告其为 `missing` 并显示缺失文件对话框。在非 loopback 页面上，没有存储副本的 PDF 在点击内打开一个空白标签页，Host 报告有该文件后标签页载入它，否则关闭并留下对话框；每次下载都是保存而非导航，因此错误响应不会替换应用。在桌面上，路径在本 Host 上缺失的文件会下载其存储副本，而不是打开拒绝对话框；只写出恰好一个产出路径末尾（例如其文件名）的正文链接会打开该产出路径。命令声明了 `output_files` 的轮次会列出这些输出以及文件工具写出的网页，因此简历的 `cv.json` 或演示文稿的 `deck.json` 不会出现在该行和正文链接中，而已构建站点的 `index.html` 也不会被下载的素材或参考页面遮蔽。行内提及经 Host 打开器打开文件，相对路径按会话 cwd 解析；但页面不是 loopback 且结果记录了存储副本时，改为下载该副本；该行首次显示时会查询 `session.canOpenWorkspacePath()`，有文件被省略、页面为 loopback 且查询成功返回 `true` 时，**在文件夹中显示**动作才会打开会话工作区。

### 该行

新建和编辑文件使用相同的表格布局，折叠时显示前四行。新建文件使用单独的表格，不显示新增或删除行数；编辑文件保留每个文件及总计的行数。每行显示文件图标和路径，并在支持时于侧栏打开或聚焦该文件。

生成了网站或应用的 Turn 会把文件表格放在以应用名称为标题的应用卡片中：**详情**显示或隐藏文件行，**预览**通过 `ui-artifacts` 的 `artifactLinks.open` 打开应用页面，与“已创建”卡片的链接相同，因此在 Files 标签显示该页面期间，会话地址会指明它，重新加载后预览会再次打开。未挂载 `ui-artifacts` 时，预览按该文件行的方式打开页面。没有显式预览时，推断的应用页面是该 Turn 中离工作区根目录最近的 `index.html`，文件工具写出的页面优先于命令声明的副本，并优先于其他网页。没有 `index.html` 的 Turn 只为文件工具写出的网页生成应用卡片；命令获取或复制的页面（例如为研究保存的参考副本）仍只显示为文件行。若该 Turn 最后产出的文件位于与页面文件夹同名的另一个文件夹下（例如命令把应用复制进去的文件夹），则页面为该文件夹中 Turn 写出的页面，没有时为该文件夹内相同位置的页面。

每个显式预览页按记录的路径单独显示一张卡片。参考页保留为文件行。多个预览页的其他文件只在卡片下方列出一次。没有显式预览页时自动选择，只有未标记的轮次才推断移动。

### 行内代码链接

收尾正文承载同一份词表：行内代码 token 按精确路径解析，或当它恰好等于某条产出路径的 basename 且该路径唯一时解析——两条路径共享同一 basename 时保持惰性而不猜测，因此提及绝不打开错误的文件。解析成功的提及保留代码标签，并采用 Markdown 样式表的链接样式，完整路径作为其 `title`。

目标为路径的 Markdown 链接，无论出现在哪个助手步骤、指向何种文件，都按产出文件的方式打开：文件侧栏预览它；页面为 loopback 且宿主能打开路径时由宿主打开；否则浏览器通过 `sidebarFiles.fileUrl` 下载。位于会话 cwd 内的路径相对于它解析。若路径指向该步骤所在轮次产出且带存储副本的文件，就像其标签一样从该副本打开，因此即使页面所连的宿主无法读取另一台设备的文件夹，那台设备运行的对话中的文件仍能打开。形如 `attachments/<xx>/<sha256>` 的目标（模型在工具共享文件后会写出这种链接）通过 `/api/attachment-file` 下载该存储副本。

在桌面上，该标签项与产出文件行的标签项同样响应右键：Electron shell 绘制的菜单提供桌面为该文件登记的处理器、文件管理器，以及该文件的相对路径与绝对路径，处理器列表在菜单打开时针对该文件查询。通过 HTTP 提供服务时不拦截任何菜单，平台自身的右键菜单保持不变。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Node 半部注册静态 `ui:deliverable-file-references` 系统提示词段，要求模型点名成功创建或修改的主要文件，并把这些文件以及正文中提到的其他本轮变更文件写成 Markdown 行内代码。浏览器半部把 `ProducedFiles` 注册进 chat 视图的 `conversation.chat.turnTail` 洞。`deliverablesDefinition` 根据 `write`、`edit` 和有修改作用的 `str_replace_editor` 命令中经过校验的原始参数，把每个轮次成功的第一方修改调用折叠进 `DeliverablesTurnData`。读取、删除、不受支持的工具、格式错误的调用和失败结果不贡献任何条目。新的修改工具必须增加显式 Client contribution 才能加入列表。本包还提供 `chatFileMentions` 服务，chat 视图按收尾消息查询其中的提及，按会话查询其中的路径链接；把插件组合出去会同时移除两个表面，视图的空链以零成本留下。 工具结果还可以通过经过验证的 `producedFiles` 元数据贡献路径和创建状态；`bash` 为任意格式的声明输出记录这些信息，`job_output` 为已结算的后台命令所写的文件记录这些信息。携带输出的后台任务完成通知把这些文件列在其 `tool-jobs` source 上，它们归入通知进入的 Turn。Client 不从 shell 输出或助手正文推断文件。 已加载的历史窗口缺少某轮次的 `turn/start` 时，`deliverablesDefinition` 没有该轮次的数据，因此产出文件行与正文链接改从 Host 的 `turnDeliverables` 投影（`@aeven/session-turn-outline`）读取该轮次的文件，该投影用同一组读取函数折叠整份日志。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当产出物面不够用时阅读以下页面。它们从该行进入 turn-tail 洞与词表背后的决策。

- [ui-conversation](../ui-conversation/README.zh.md)——声明 `conversation.chat.turnTail` 洞并渲染收尾正文。
- [工作区文件链接](../../../.agents/notes/implemented/feature/2026-07-31-web-workspace-file-links.zh.md)——产出文件行与宿主打开路径背后的决策。
- [行内文件提及](../../../.agents/notes/implemented/feature/2026-08-07-web-inline-file-mentions.zh.md)——收尾正文可点击提及背后的决策。
- [客户端包映射](../README.zh.md)——相邻的浏览器 UI 包。

-----

<a id="model-experience"></a>
## 模型体验

### 可点击文件引用指引

#### 模型看到的内容

一段固定提示词要求模型在最终回复中点名成功创建或修改的主要文件，并将这些文件以及正文中提到的其他本轮变更文件写成采用精确路径或唯一 basename 的 Markdown 行内代码，例如 `out/report.html`。

#### Token 影响

加载本包时增加一段固定提示词；不增加工具 schema、工具结果或按轮次变化的上下文。

#### KV Cache 影响

该段落在本包挂载期间始终以 first-party 顺序 9000 保持静态，因此留在可复用的提示词前缀中，不会随轮次改变。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制界定了当前产出物词表。它们是当前包约束，不是通用文件链接对比或任务积压。

- **提及匹配只认精确路径或唯一 basename**——后缀式提及保持惰性；等真实的收尾消息形态产生需求后再放宽匹配规则。
- **终端命令间接创建的文件仍不在匹配词表内**——除非某个成功修改位置也记录了该路径，否则在行内代码中点名这类文件不会使其可点击。
- **原生文件夹交接以 Host 桌面为目标**——经非 loopback authority 访问的浏览器会省略该动作，报告没有原生打开器的部署也一样；若 SSH 转发让远端 Host 看似 loopback 本地，部署必须为 Session Controller 设置 `nativeOpen: false`。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。prompt section、slot、dictionary、event definition 与可选 service 注册都归 effect 所有，释放由插件测试证明；本包不持有可变状态。
