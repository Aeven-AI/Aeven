---
description: "Web GUI 的分享操作：助手消息操作行中位于分支之前的分享按钮、带缩略图和链接的分享对话框，以及链接管理器。"
kind: "package-reference"
---

# @aeven/client-ui-message-share

[English](README.md) | 中文

## 概述

本包为 Web GUI 添加分享功能。它向已完成助手消息的操作条贡献 `share` 条目，即紧挨分支之前的 lucide `share-2` 按钮。按钮打开一个对话框，开头是链接在聊天应用中展开时显示的卡片，说明链接会公开这条回复，以及在 **分享时包含问题** 开启时引出它的问题，并提供 **管理**（带 lucide `list` 图标的黑色圆形按钮）和 **创建链接**。为已有链接的消息或文件打开对话框时，显示可点击打开的链接胶囊、一个删除它的 **停止分享** 圆形按钮，以及 API 为它存储的卡片，不再重新绘制；此时主按钮显示 **复制链接**。创建链接通过 [host-message-share](../../host/message-share/README.zh.md) 的 `messageShare` Remote 发布消息并复制 URL，在触屏设备上则打开系统分享面板；处理期间，旋转图标取代其链接图标，按钮保持宽度。管理的标题为 **已分享的文件和对话**，列出已登录账户创建的所有链接，每个链接都有 60px 圆形图片（文件自身的缩略图或消息的文字）、标题、**对话**或**创作**以及日期，随列表滚动加载更多，每个链接都有 **停止分享** 操作。本包还在「设置 › 通用」的高级行中加入 **分享时包含问题**；它写入 host-message-share 注册的按账户 `message-share` 命名空间中的 `includePrompt`，默认开启。

文件也通过同一个对话框分享。本包提供 `shareLinks` 客户端服务，其 `FileShareDialog` 是为某个工作区文件打开的、标题为 **分享文件** 的对话框：创建链接通过 `messageShare.createFile` 发布该文件的副本，管理打开同一个链接管理器。缩略图是该文件的卡片：Artifacts 页面为它绘制的图片，旁边是文件名。该服务的 `fileLinks` 通过 `messageShare.fileLinks` 回答一组文件中哪些已有链接；对话框以同样方式查找自己文件的链接，消息的链接则通过 `messageShare.messageLink` 查找。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

与 `ui-conversation` 和 Host 的 `host-message-share` 行一起挂载本插件。分享按钮出现在每轮收尾助手消息的操作行中，位于反馈和朗读之后、分支之前。对话框使用产品的 `Modal`；所有文案都在 `share` 语言命名空间中，提供中文、英文和西班牙文。

### 失败

分享被拒绝、链接管理器加载某页失败或删除失败时，都会在原对话框上方打开一个错误对话框，原对话框保持打开；删除失败时该行保持原位。加载某页失败后关闭错误对话框，列表会再次加载该页。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

本包注册 `conversation.chat.assistant-actions` 的 `share` 条目（order 30）。其注入面把 Session id 绑定进基于 `ctx.remote.messageShare` 的六个动词，把载体失败折叠为 `unavailable` 代码，另有读取本页已绘制卡片和已见链接的 `drawn` 与 `known` 动词。插件保留每条消息和每个文件最近一次的链接查询结果，来源是 Created 页面的徽标查询和先前的对话框；对话框立即以该结果打开，同时在后台再次询问 Host，并采用其返回的结果。`shareLinks.prepare` 在文件的对话框打开之前做好准备：加载已有链接的存储卡片；带 `draw` 时，请 API 绘制尚无链接的文件的卡片，对话框随后共用这次绘制，而不会再次请求。Created 弹窗在打开时调用它，并在指针或焦点到达分享按钮时带 `draw` 调用。已有链接的缩略图是 Aeven API 为它存储的卡片，位于链接的 `card` URL；否则，以及该图片加载失败时，缩略图是打开对话框时 `preview` 动词请 API 绘制的预览卡片，与链接存储的图片相同。页面打开期间，插件按消息或文件保留最近绘制的 16 张卡片：对话框再次打开时立即显示该卡片，同时重新绘制，仅当新卡片不同时才替换图片；API 也保留已绘制的卡片，因此再次绘制同一卡片和创建其链接都不会重画。加载期间由 #f2f2f2 底和黑色加载标记占住缩略图 3:2、圆角 20px 的位置，图片加载完成后淡出；预览被拒绝时不显示缩略图，除非正在显示先前的卡片。当页面的会话列表中有该会话标题时，链接管理器以会话标题称呼已分享的回复，而不是其公开页面显示的开头文字；文件保留 Aeven API 存储的标题，即网页自身的 `<title>`，没有时为文件名。已分享文件的行显示其 Created 卡片所用的缩略图：Created 页面通过 `shareLinks.registerPictures` 提供有缩略图的文件，而列出的链接只用哈希标识文件，因此由 Host 的文件查询确定哪个链接属于哪个文件。没有缩略图的文件和已分享的消息显示其链接卡片，裁剪到文字部分并置于灰色圆底上。列表用 API 游标分页，当最后一行下方的哨兵进入列表滚动区域时加载下一页。

| 文件 | 作用 |
| --- | --- |
| [`src/client/index.ts`](src/client/index.ts) | 插件入口：词典和插槽条目 |
| [`src/client/ShareAction.tsx`](src/client/ShareAction.tsx) | 按钮及当前打开的对话框 |
| [`src/client/ShareDialog.tsx`](src/client/ShareDialog.tsx) | 分享对话框：缩略图、带停止分享圆形按钮的链接胶囊、管理和创建链接 |
| [`src/client/FileShare.tsx`](src/client/FileShare.tsx) | 工作区文件的分享对话框，以及提供它的 `shareLinks` 服务 |
| [`src/client/ManageLinksDialog.tsx`](src/client/ManageLinksDialog.tsx) | 带分页和单个删除的链接管理器 |
| [`src/client/link-title.ts`](src/client/link-title.ts) | 链接管理器对链接的称呼 |
| [`src/client/ShareThumb.tsx`](src/client/ShareThumb.tsx) | 加载并显示预览卡片 |
| [`src/client/known-links.ts`](src/client/known-links.ts) | 本页已见的链接，供对话框打开时使用 |
| [`src/client/drawn-cards.ts`](src/client/drawn-cards.ts) | 本页已绘制的卡片，供再次打开对话框时使用 |
| [`src/client/locales.ts`](src/client/locales.ts) | `share` 词典 |

</details>

-----

<a id="model-experience"></a>
## 模型体验

无；分享从不进入 Session 日志或模型上下文。

#### KV Cache 影响

无；分享不触及任何请求内容。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- **缩略图需要 Aeven API**：卡片在那里绘制，因此没有连接或未登录账户时，对话框打开时不带缩略图。
- **仅聊天视图**：轨迹视图和瀑布视图不渲染分享操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>

**运行时不变量：** 不发布配套。本插件拥有一个插槽注册和一个词典注册，两者都由各自的 effect 释放，因此运行时不存在需要核对的第二个权威。
