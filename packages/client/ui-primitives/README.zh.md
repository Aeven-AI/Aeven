---
description: "avn Web 客户端共享的 React UI 原子组件：控件、图标、Markdown 与数学公式渲染，以及终端/读取/差异/搜索/网页输出卡片（零 cordis）。"
kind: "package-library"
---

# @aeven/client-ui-primitives

[English](README.md) | 中文

## 概述

`avn-client-ui-primitives` 是 Web 客户端共享的 React 组件库：每个功能插件都用这些原子组件拼装自己的 UI，而这里没有任何内容依赖 Cordis 或 slot 系统。它提供控件集（按钮、胶囊、输入框、菜单、模态框、折叠行、悬浮卡片、连接指示器）、图标字形与品牌标记、锚定浮层用的定位钩子，以及 agent 输出的内容渲染器：带 TeX 公式的 markdown、终端输出、文件读取、差异、搜索结果、网页检索与 JSON 检查。这些渲染器为不受信任的模型输出而设计——原始 HTML 会被丢弃、链接会被失效或安全打开、ANSI 转义序列会被解析而非透传。面向用户的文案通过 label prop 提供；拼装某个原子组件的功能插件负责本地化。

控件、菜单、模态框、Markdown 与代码块使用 ui-theme 的 Aeven 几何和排版变量；本包的图标字形与品牌标记保持不变。

`MfaForm` 以两种呈现渲染身份验证器设置、关闭确认和恢复码展示：`layout: "cells"` 把流程画成设置行，供已经写明功能并携带状态的宿主区段使用；默认的卡片形式是注册与命名界面显示的那个浮层表单。调用方提供本地化文案、API 操作和导航回调。表单将设置资料保存在组件状态中，并要求用户确认已保存恢复码后才能继续。登录挑战不由该表单渲染：认证界面把它作为自己的一步来渲染（[理由](../../../.agents/notes/implemented/architecture/2026-10-16-settings-surfaces-are-fills-and-the-challenge-is-an-auth-screen.zh.md)）。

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

只要 Web 客户端需要标准控件或 agent 输出渲染器，就用这些原子组件拼装功能 UI。它们只经 React 渲染，并从主题取得 `--dsw-*` 设计 token，因此无需导入主题或 slot 系统即可适配任意插件。

### 控件与图标

`Button`、`Pill`、`Input`、`Menu`、`Modal`、`Tooltip`、`DisclosureRow`、`StateDot`、`HoverCard`、`ConnectionIndicator`、`RiskConfirmation` 与首次运行接管层 `OnboardingSurface` 覆盖常见的交互形态。`SectionHeader` 是每个设置分区开头共用的标题与说明块，使来自不同包的分区使用同一种标题样式。`LoadingBlock` 是对应的加载状态：一个居中于分区水平中心的 `Spinner`，预留高度以免面板塌陷，既不显示可见文案也不画分隔线——使用方传入的本地化状态文案通过裁剪的 label 传达给辅助技术，而不是显示在屏幕上。加载块离开时，取代它的内容淡入一次；未经加载块直接绘制的内容、在隐藏状态下加载完成的内容以及之后的更新会立即显示。`ic_ds_*` 图标集与 `AevenMark`/`BrandWordmark` 标记填充品牌与行内图标 slot。`ConnectionIndicator` 渲染客户端唯一的 toast，它通过 portal 挂到 `document.body`、浮动居中于视口顶部：带警告图标的断联状态、以独立于 retry 时序的 500ms 节奏推进一至三个点的连接中状态，或带成功图标的恢复状态。断联与连接中状态带重连操作；每个状态都带关闭按钮。它的 owner 提供可见性、关闭状态、恢复驻留时间、本地化 label，以及重连与关闭回调。错误与其他消息改为打开 `Modal`。`useAnchoredPosition` 与 `useAnchoredMaxHeight` 让浮动面板与底部锚定浮层始终钳制在视口内并跟随锚点。`useBesidePlacement` 让在行旁打开的卡片留在可见范围内，即被每个裁剪水平溢出的祖先元素收窄后的视口（例如侧边栏打开时的对话栏）：有空间时位于行之后，否则移到行的前侧；两侧都放不下时，叠在行的上方并钳制在该范围的边距内；`useViewportClamp` 把左对齐的弹出层横向平移，使两侧边缘都不越过该边距。`usePopupMotion` 为弹出层提供打开与关闭动效：弹出层从所有者用 `--avn-popup-origin`（及 `--avn-popup-shift`）指定的角落展开，并在 `open` 变为 false 后保持挂载，直到离场动画结束；`Menu` 的列表与子菜单使用它，减少动态效果时只保留淡入淡出。`Menu` 的 `listClassName` 为卡片本身设置样式；使用 portal 的菜单把卡片绘制在其根元素之外。`useLeaveAnimation` 是其中“挂载直到离场结束”的部分，供自行绘制动画的所有者使用，例如折叠列表；`useDialogMotion` 为遮罩上的对话框提供动效：遮罩淡入淡出，卡片淡入淡出并带缩放；`Modal` 使用它，对话框离场时保留其最后显示的内容。`lastPressWasTouch` 报告最近一次按下是否来自手指或触控笔（尚无按下时：主指针是否为粗指针），自行把焦点移入文本框的控件在轻触后跳过这一步，不会弹出手机的屏幕键盘；按键不算触控。`useChangesWhileShown` 为隐藏时仍保持挂载的界面响应变更通知：隐藏期间到达的通知在它再次显示时一并响应一次。`HoverCard` 通过指针离开宽限期让采用 portal 的预览在跨过锚点间隙时仍可触及，并可通过 `copyText` prop 提供复制按钮。 `rankByName` 是 `/` 菜单命令源与 skill 源共享的候选排序器：查询必须是名字的不区分大小写的有序子序列；前缀命中排最前，其次按对齐分数，再按来源顺序（[排名决策](../../../.agents/notes/implemented/feature/2026-08-04-web-slash-command-fuzzy-discovery.zh.md)）。

模态框底部有三个或更多操作时，按钮按原顺序全宽排列，每行一个。设置 `stackFooterOnMobile` 可让操作较少的底部区域也在移动端断点采用全宽排列。手机横屏时，标题和页脚保持不动，两者之间的正文在 `ScrollFade` 中滚动；headless 对话框自行安排各部分。`ScrollFade` 标出滚动区域哪些边缘之外还有内容，渐隐由调用方的 class 绘制。

`DisclosureRow` 默认启用 `trailingChevron`：左侧图标始终可见，右侧箭头仅在悬停或展开时显示。

### 举报与屏蔽

`useSafetyActions()` 返回 [`ui-safety`](../ui-safety/README.zh.md) 在 iPhone 与 iPad 应用中发布的举报与屏蔽操作；在其他任何地方返回 undefined，此时 `PersonSafetyMenu` 与查看器的举报按钮都不渲染。

### 渲染 agent 输出

`MarkdownText` 通过 [HyperMarkdown](../hypermarkdown/README.zh.md) 引擎渲染不可信的 GFM 与 TeX 公式，阻止不安全的链接与图片协议，并可把已解析的文件提及转换为显式控件。目标不带协议的链接指向本地文件，而非本应用的页面：它通过调用方的 `fileLinks` 解析器打开；没有解析器或解析器拒绝时，它渲染为纯文本，因此点击绝不会向本应用的源站请求该路径。原始 HTML 从不被解析，因此作者写下的标记以字符而非元素抵达读者，而 ```` ```mermaid ```` fence 渲染为固定在 Mermaid strict 安全级别的图表。回复流式输出时，组件只把新追加的文本写入引擎的 store，该 store 按代码行、表格行与列表项缓存；定稿调用引擎的流式定稿操作，其外部 store hook 会发布并保留最终带动画的渲染。`TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock` 与 `WebBlock` 把对应的工具结果意图渲染为带复制控件、溢出处理及适用时 ANSI 处理的卡片。`JsonTree` 与 `JsonBlock` 以只读方式检查 JSON 值；`projectUserText` 把已发送的用户文本投影为行内普通文本段与引用 chip，供消息气泡和排队行使用；传入共享对话的成员名后，它会把 `@Name` 标为不带图标的成员提及 chip，优先于从同一个 `@` 开始的文件引用。

`MarkdownText` 直接显示远程 HTTPS 图片，并把绝对本地路径解析为相对于页面 HTTP(S) 或 `avn-app:` base URL 的 `api/file`。浏览器原生读取使用 Host 的账号 cookie；桌面 spawn 模式通过已有的自定义协议载体解析同一路径。被链接安全规则拒绝的源、任何解析器都无法转成 URL 的源，以及加载失败的 URL，都会渲染一个图片大小、带问号的框，以 `labels.imageUnavailable` 命名，并以作者写下的源作为提示，使被丢弃的图片能与只写了替代文本的图片区分开。宿主的 `imageSyncing` 报告仍在到达的源则在该框中显示加载标记，反复加载直到字节到达，加载完成后标记从图片上淡出。

KaTeX 接受模型所写数学公式中的字面 en dash，且不发出兼容性警告；其他严格 LaTeX 诊断仍保持启用。

### 本地化文案

这些原子组件无法读取应用 locale，因此每段面向用户的文案都必须通过 label prop 提供。`HoverCard`、`TerminalBlock`、`JsonTree`、`CodeBlock`、`MarkdownText`、`JsonBlock`、`ConnectionIndicator`、`Modal`、`DiffBlock`、`ReadBlock`、`SearchBlock` 与 `WebBlock` 接收完整的本地化 label。本包不拥有语言回退；遗漏会导致类型检查失败，各功能会把带类型的 `t` 席位映射到 primitive 的 label 接口。

`MarkdownText.imageVisible` 让记录的所有者抑制已在其他位置显示的生成产物。源解析器仍支持其他撰写图片；流式 Markdown 保留渲染存储时，判定函数读取所有者的当前状态。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包只做一件事：提供零 cordis、零 slot 知识、仅经 `--dsw-*` token 设置样式的纯 React 原子组件，而所有功能专属的关注点（locale、会话数据、组合）都留在拼装它们的插件中。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 原子组件公开导出 |
| [`src/markdown/`](src/markdown/) | Markdown 与数学公式流水线：micromark 解析、KaTeX 排版、增量流式渲染器、`CodeBlock`/`JsonBlock` |
| [`src/TerminalBlock.tsx`](src/TerminalBlock.tsx) | ANSI 转义解析（`anser`）与终端卡片渲染 |
| [`src/ReadBlock.tsx`](src/ReadBlock.tsx) / [`src/DiffBlock.tsx`](src/DiffBlock.tsx) | 读取与差异卡片 |
| [`src/SearchBlock.tsx`](src/SearchBlock.tsx) / [`src/WebBlock.tsx`](src/WebBlock.tsx) | 搜索与网页检索卡片 |
| [`src/icons/`](src/icons/) | `ic_ds_*` 字形组件与品牌标记 |
| [`src/useAnchoredPosition.ts`](src/useAnchoredPosition.ts) / [`src/useAnchoredMaxHeight.ts`](src/useAnchoredMaxHeight.ts) / [`src/useBesidePlacement.ts`](src/useBesidePlacement.ts) | 浮动面板、浮层与行旁卡片几何钩子 |
| [`src/usePopupMotion.ts`](src/usePopupMotion.ts) / [`src/PopupMotion.module.css`](src/PopupMotion.module.css) / [`src/useDialogMotion.ts`](src/useDialogMotion.ts) / [`src/DialogMotion.module.css`](src/DialogMotion.module.css) | 弹出层与对话框打开与关闭动效 |
| [`src/touchPress.ts`](src/touchPress.ts) | 最近一次按下是否来自手指或触控笔 |
| [`src/phonePlatform.ts`](src/phonePlatform.ts) | 页面运行在 iPhone 或 iPad、Android 手机，还是其他设备上 |

### 流式 markdown

回复流式输出期间，`MarkdownText` 只把新追加的文本写入引擎的 store；当源文本不是上次已应用内容的延伸时则重新播种，正是这一点让转录可以在回复中途挂载。引擎按代码行、表格行与列表项缓存，因此每分片的工作量跟随当前正在增长的那个块，而非整个回复——已闭合的块不产生开销。回复结束时，适配器调用 `write(finalDelta, true)`。HyperMarkdown 的外部 store hook 会发布该定稿渲染并让其中的动画 span 保持挂载，因此最后一个词的淡入可以完成，而无需由适配器拥有计时器或用第二次解析替换 DOM。

### 几何与溢出

输出卡片共享同一套几何模型：`white-space: pre` 并横向滚动，让按列对齐的内容保持对齐；超过 `maxLines`（默认 16）时折叠为头部切片加尾部切片，由展开按钮控制，长正文不会撑高卡片。`TerminalBlock` 把 ANSI 解析为 React span，并带逐行列缓冲处理光标移动，遵循行内擦除、制表位与字符宽度。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面说明这些原子组件在客户端技术栈与设计系统中的位置。

- [ui-renderer](../ui-renderer/README.zh.md)——挂载组装后应用并绑定 slot 数据的 React 渲染器。
- [ui-tool](../ui-tool/README.zh.md)——拼装这些输出卡片的工具调用展示层。
- [ui-conversation](../ui-conversation/README.zh.md)——渲染 markdown 回复与工具卡片的聊天界面。
- [ui-theme](../ui-theme/README.zh.md)——这些原子组件样式所依赖的 `--dsw-*` token 体系。
- [Web 样式](../../../docs/web-styling.zh.md)——Web 客户端组件的权威样式规则。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明原子组件在边缘情况下的行为；它们是当前包约束，不是组件路线图。

- **渲染器自身的 chrome 既未本地化也未接入主题**：markdown 引擎的表格、图表与代码工具栏取自它自己的英文字符串与 `--hm-*` 变量，因此这些控件既不跟随应用 locale，也不跟随 `--dsw-*` 主题。`MarkdownLabels.footnotes` 被接受但未被应用，原因相同：该小节的名称由引擎自己指定。
- **字形级图标是重新绘制的近似版本**：鱼形标志与闪光标记来自字体字形，而本地设计数据无法导出其矢量几何；在获得精确导出路径前，使用手工重建版本代替。
- **`Pill` 与 `Input` 没有设计来源**：两个原子组件均自行定义；与其相似的侧边栏搜索字段和视图标签条由消费方组合，不是这些原子组件。
- **`StateDot` 没有 `Active` 变体**：支持的状态为 done、warning、ongoing 和 error。
- **面向用户的文案必须由渲染点提供**：这些原子组件是 zero-Cordis 的，拿不到 `ctx.locale`；各功能必须通过 primitive 的带类型 prop 提供完整本地化 label（见[决策](../../../.agents/notes/implemented/architecture/2026-08-23-locale-owned-client-ui-copy.zh.md)）。
- **`TerminalBlock` 不是终端模拟器**：它渲染已结束或仍在运行的命令输出，而不是交互式会话：SGR 颜色、回车、退格、行内擦除、制表位与字符宽度会被遵循；绝对光标定位、清屏与备用屏幕序列会被剥离。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。这些是纯 props-in React atom，没有 Cordis API、事件、service 或跨插件可变状态；渲染约定由组件测试覆盖。
