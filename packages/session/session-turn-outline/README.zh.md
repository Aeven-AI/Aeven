---
description: "面向组合或调试 turnOutline 投影单元的客户端与维护者的全量轮次大纲说明，支撑整会话轮次导航。"
kind: "package-reference"
---

# @aeven/session-turn-outline

[English](README.md) | 中文

## 概述

`avn-session-turn-outline` 以 `turnOutline` 投影单元提供全日志的轮次大纲——每个已开始轮次里的每条人类消息各一个条目（包括 steering 进行中轮次的消息），各带跳转 seq 以及有界的消息与回复预览。按窗口分页历史的客户端读取大纲即可提供会话的每条消息（无论是否已加载），并把向后分页精确定位到能载入该消息事件的 seq。在已挂载投影注册表的组合中选择它，例如以聊天轮次导航栏为参考消费者的 Web 应用包；没有注册表的装配不受影响，其消费者回退到仅按已加载窗口导航。用法与条目语义在前；折叠内部细节放在下方可折叠的开发者章节中。 它还以 `turnDeliverables` 单元提供每个轮次产出的文件，聊天的产出文件行在某轮次的 `turn/start` 尚未分页载入时读取它。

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

当客户端需要在不持有完整事件日志的情况下导航会话的每一轮时，在会话存储与投影注册表旁挂载此插件。只有存在注册表时单元才会注册。

### 组合

```yaml
- name: '@aeven/session'
- name: '@aeven/session-projection'
- name: '@aeven/session-turn-outline'
```

### 各字段含义

| 字段 | 含义 |
|---|---|
| `turn` | 消息所属轮次的宿主分配轮次号，取自 `turn/start` 载荷 |
| `seq` | 跳转锚点：开轮条目为该轮 `turn/start` 的 seq——窗口向后分页越过它即载入整轮；steering 条目为该消息自身 `user/message` 的 seq |
| `prompt` | 消息文本的预览（文本块以空格连接、空白折叠、50 字符封顶且截断时补省略号——即导航卡片一行）；开轮提示词落日志前以及纯图片消息为 `''` |
| `response` | 该消息之后、下一条消息之前最新一条带文本助手消息的预览（同样的归一化、120 字符封顶——即卡片至多三行）；此类文本落日志前为 `''` |

wire 值是按 `seq` 严格递增、按 `turn` 不减的完整条目数组（整值规则）：消费者整体替换，从不合并。条目只来自带人类 `user` 来源的 `user/message` 事件，注入的上下文与工具结果绝不进入导航；纯图片消息保持 `''`，消费者按编号标注。回复跟随进行中条目里最新的带文本 `assistant/message`，因此被中断的轮次仍保留它已到达的文字。预览预算与聊天导航栏已加载轮次的预览一致，同一条消息在事件载入前后显示相同的文字。

### 每个轮次的产出文件

`turnDeliverables` 的 wire 值列出每个产出过文件的轮次，按首次结算顺序给出 `{ turn, produced }` 条目。每个文件来自一次成功的 `write`、`edit` 或修改型 `str_replace_editor` 调用，来自 Claude Code 的一次成功的 `Write`、`Edit` 或 `MultiEdit` 调用或 Antigravity 的一次成功的 `write_file` 或 `edit_file` 调用（使用此类模型的对话以这些名称记录它们），或来自命令结果声明的、或后台任务完成通知列出的 `producedFiles`（后者归入最新开始的轮次），或来自结果未声明 `producedFiles` 的成功 `bash` 调用的命令文本中经重定向、`tee`、复制、移动、`sed -i` 以及 here-document 所带 Python 或 Node 脚本写入的文件（标记为 `shell`，属于推测，不含隐藏文件和 `node_modules`），读取它们的是聊天 `deliverables` Definition 所用的同一组 `./client` 读取函数。一次修改多个文件、中途失败的 `edit` 会计入其错误中报告为已编辑的文件。有两类条目是该轮次应用预览的候选，而不是更改，由 `isFileChange` 区分：`opened` 是一次成功的 `sidebar_files` 调用打开的网页，`built` 是命令写出但未提到的网页。文件按轮次以路径和声明方式折叠：`seq` 为首次结算，仅当每次修改都记录了行数时，wire 值才包含累加的行数，最新的存储副本优先。`session/rewind` 会丢弃在其目标处或之后首次结算的文件。等待结果的调用只留在 Host 状态中，不发布任何内容。

显式 HTML 选择按结算顺序单独记录，以便回退时移除后续选择。每条路径以最后一次显式 `appEntry` 为准。指定预览页的轮次仅交付这些页面作为应用。`previewPage` 给出应用卡片为某轮次的文件打开的页面；聊天与 [Created 列表](../../host/artifacts/README.zh.md)共用它，因此两处打开同一个页面。

### 失败与恢复

没有投影注册表时单元是惰性的：`inject` 使 fiber 保持挂起，不注册任何内容，因此其他装配缺少 `turnOutline` 键。卸载插件会移除该键，因为注册是挂载 fiber 上的 effect。持久缓存行在恢复时经受 schema 校验——包括轮次严格递增的顺序——损坏的行被丢弃而不会喂坏折叠。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释大纲背后的折叠；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该单元是对已提交会话事件的纯折叠。锚定开轮条目的是 `turn/start` 而非提示词 `user/message`，因为它的 seq 就是跳转的载入目标：agent loop 先记 `turn/start` 再记该轮的提示词与步骤，窗口向后分页越过该 seq 即包含整轮。该轮首条人类 `user/message` 填充这个条目的提示词；同一轮内后续每条人类消息（steering）落定进行中条目并开启自己的条目，锚定在自身 seq 上。回复无法从消息填充（`turn/end` 不带文本），所以每条带文本的 `assistant/message` 覆写进行中条目的回复——最新的文本胜出，与已加载导航栏 `findLast` 的语义一致。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`inject`、在挂载 fiber 上注册单元 |
| [`src/projection.ts`](src/projection.ts) | 折叠：条目追加、预览填充、wire 视图 |
| [`src/deliverables-projection.ts`](src/deliverables-projection.ts) | `turnDeliverables` 折叠：待定调用、每轮文件条目、wire 视图 |
| [`src/produced.ts`](src/produced.ts) | 通过 `./client` 与客户端 `deliverables` Definition 共享的产出文件读取函数 |
| [`src/types.ts`](src/types.ts) | `turnOutline` 投影键声明与条目类型的唯一归属 |
| — | 不发布运行时不变式伴生入口：本包仅拥有一个纯投影折叠，`session-projection` 会对其对外值执行 schema 校验；用同一实现重新折叠同一日志只会复制实现，无法比较独立维护的观测，而轮次边界顺序由 session 与 agent-loop 负责。 |

### 折叠规则

- 不相关事件返回同一状态引用，且 wire 视图按状态缓存，因此当客户端读取的内容没有变化时，注册表的两道 `Object.is` 门会抑制重复发布。
- 未推进轮次号的 `turn/start` 被跳过，保持大纲有序；重试边界的预览随后落在既有条目上。
- 状态把进行中的条目与已落定的条目分开保存：预览在每个条目内会变化多次、每次只改写一个小对象，而大纲数组每个条目只在进行中条目关闭时重建一次。wire 视图把两者拼接，并按状态缓存。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当单元约定不够用时阅读以下页面。它们从驱动单元的注册表逐步进入相邻的会话包。

- [会话投影子系统](../../../docs/subsystems/session-projection.zh.md)——驱动单元并提供快照与变更流值的注册表。
- [会话投影注册表包](../session-projection/README.zh.md)——单元注册所依据的注册表约定。
- [会话包映射](../README.zh.md)——相邻的持久化、投影与标题包。

-----

<a id="model-experience"></a>
## 模型体验

无，两个单元都把已记录的事件折叠成面向客户端的读模型，不注册任何模型可见内容。

#### KV Cache 影响

无；本包从不组装或发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明大纲描述什么、单元何时缺失。它们是当前包约束。

- **wire 值随会话增长**——每次推送携带完整大纲（整值规则），全中文预算下每条消息上限约 600 字节、通常远小于此；把预览拆成按需读取推迟到数千条消息量级的会话真正需要时。
- **进行中条目的回复预览会随流式变化**——它跟随最新的带文本 assistant 消息，因此在下一条消息或 `turn/end` 之前文字可能改变。
- **没有合格文本的消息保持 `''`**——纯图片、纯命令的消息可导航但按编号标注，步骤全程不产文本的条目没有回复预览。
- **仅在组合了投影注册表时挂载**——其他装配不提供 `turnOutline` 键，其消费者回退到仅按已加载窗口导航。
- **`turnDeliverables` 随不同文件数增长**——每次推送携带所有轮次的文件条目（整值规则），仅在修改结果落地时推送；本地的重度会话不足 200 个条目。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
