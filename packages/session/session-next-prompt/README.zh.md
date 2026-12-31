---
description: "面向用户与维护者的下一条消息建议说明，用于配置该功能或排查建议缺失。"
kind: "package-reference"
---

# @aeven/session-next-prompt

[English](README.md) | 中文

## 概述

`avn-session-next-prompt` 预测用户接下来会发送的消息。用户发起的轮次完成且智能体空闲后，它在会话自己的模型路由上发出一次简短调用，写出一行文字；输入框草稿为空时以灰色显示。建议是仅写入日志的事件，因此显示该会话的每台设备都给出同一条建议，且它不会进入后续请求。新轮次或回退会清除它。每个账户可在“设置 › 外观”的“高级”下关闭。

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

在带有输入框的组合中，与会话存储、投影注册表和模型运行时一起挂载。Web bundle 以默认值挂载它；headless、SDK 与 ACP 配置不挂载，因为那里没有人阅读建议。

### 何时给出建议

最后一个轮次必须以 `completed` 结束，包含用户输入的消息，并以回复文字收尾。失败、停止和被截断的轮次，由自动化或目标发起的轮次，以及子智能体都没有建议。智能体必须空闲，因此排队的消息会先运行。期间发送的消息会取消调用。回答为 `NONE`、长度超过 `maxSuggestionChars`、以 `/` 开头，或句子未写完就停下时，不给出建议：即以逗号、冒号或分号结尾，或以英文词 `and`、`but`、`or`、`because` 或 `, so` 结尾的一行。

### 绝不建议的内容

当回复询问用户自己的生活、感受或看法，或询问只有用户知道的事实时，以及用户正在讲述自己的经历时，模型被要求回答 `NONE`。只有当回复给出选择或询问是否继续时，它才替用户回答问题。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxMessages` | `4` | 引用的最近用户消息与回复数 |
| `maxMessageChars` | `2000` | 每条消息引用的字符数；保留开头与结尾 |
| `maxRecallChars` | `3000` | 每个记忆块从开头引用的字符数；`0` 表示不引用 |
| `maxWords` | `12` | 要求模型不超过的词数 |
| `maxSuggestionChars` | `120` | 接受的最长建议；更长的会被丢弃，绝不截断 |
| `maxOutputTokens` | `512` | 输出上限；达到上限则没有建议 |
| `reasoningEfforts` | `[off, minimal, low]` | 请求的推理强度，按优先顺序；使用路由提供的第一个 |
| `timeoutMs` | `30000` | 单次调用的截止时间 |

`next-prompt` 设置命名空间保存每个账户的 `enabled` 选择，默认开启，并同步到该账户的其他设备。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

### 设计理念

插件监听 `agent/status`。`session/next-prompt-request` 在派发前记录确切请求，`session/next-prompt` 记录被接受的文字；客户端可见的 `nextPrompt` 投影折叠后者，并在 `turn/start` 与 `session/rewind` 时恢复为 null。两个事件都以 `ignorable` 追加，因此不认识它们的构建仍能打开会话。只有运行该轮次的设备会给出建议：从其他设备应用的事件不经过活动智能体。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置、轮次选择、引用、调用、回答解析与投影 |
| [`src/types.ts`](src/types.ts) | 事件、投影键与设置类型 |
| [`src/client.ts`](src/client.ts) | 客户端命名空间下的相同类型 |
| — | 不发布不变量配套：建议及其投影来自同一事件，没有可比较的独立观察。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [会话界面](../../client/ui-conversation/README.zh.md)——显示建议的输入框与设置行。
- [会话标题生成](../session-title-llm/README.zh.md)——会话自身路由上的另一种简短调用。
- [会话投影](../session-projection/README.zh.md)——该值如何到达客户端。

-----

<a id="model-experience"></a>
## 模型体验

### 建议请求

#### 模型看到什么

一个独立请求：固定的系统提示词要求以用户自己的语言和语气写出其下一条消息，另有一条用户消息，以 `role` 和 `text` 的 JSON 数组引用会话结尾。当会话的请求带有 `recall` 形式的上下文（例如记忆画像和为某条消息检索到的记忆）时，最早和最晚的块置于数组之前的 `<remembered>` 标签之间，因此建议中的姓名、日期和事实与会话自己的模型被告知的一致。除非用户发送该建议，会话自身的请求不会包含它。

#### Token 影响

每个完成的轮次一次请求，输入最多引用 `maxMessages` × `maxMessageChars` 个字符和两个 `maxRecallChars` 的块，输出最多 `maxOutputTokens`，按该路由上的普通请求计费。

#### KV Cache 影响

独立于会话前缀，既不复用也不改变它。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **不引用工具工作**——预测只读取消息，因此仅在工具结果中可见的步骤不会被建议。
- **只识别英文的未写完行**——以其他语言的连词结尾的建议仍会显示。
- **始终推理的路由**可能在回答前耗尽 `maxOutputTokens`；该轮次便没有建议。

<a id="dev-note"></a>
### 开发备注

无。
