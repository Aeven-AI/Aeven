---
description: "把 Claude Code 作为 LLM 路由：选用其模型的每个对话都驱动用户本人的 Claude Code CLI，其工具调用在 Aeven 中展示并审批。"
kind: "package-reference"
---

# @aeven/llm-claude-code

[English](README.md) | 中文

## 概述

`avn-llm-claude-code` 注册一条 `claude-code` LLM 路由，其模型通过 Claude Code 本身运行。选用其中某个模型的对话会通过官方 Agent SDK 驱动属于自己的长期运行的 Claude Code CLI，使用用户本人的 Claude 账号登录，并在该对话的项目文件夹中运行。Claude Code 自己的系统提示、工具、CLAUDE.md 文件、技能与设置都会生效，与在终端中使用时一样。每个 Claude API 响应都作为 Aeven 回合中的一个步骤流式返回：文本与思考随到随显，Claude Code 发起的每个工具调用都显示为带有其返回结果的工具卡片，Claude Code 提出的每个权限询问都通过审批提示交给用户。当你希望用户在 Aeven 中使用他们已经付费的 Claude 订阅，就像在终端中使用 Claude Code 一样时，选择它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

该路由只在本地 Host（例如桌面应用）上运行，在 chat.aeven.io 托管版上永不运行；桌面端通过 `avn-session-sync`（`publishedRoutes`）发布其模型，因此 chat.aeven.io 上选择其中某个模型的对话会移到该桌面端，并在它开机时在那里运行。Web 应用 bundle 以 `llm-claude-code` 挂载该路由；托管 bundle 将其关闭，因为持有某一个人 Claude 登录的进程无法为共享 Host 上的每个账户服务。它的模型出现在模型选择器的 **Claude Code** 分组下。对话选择其中某个模型即切换到 Claude Code。选择器的“推理等级”一行提供 Claude Code 为所选模型列出的推理等级，外加一个保持 Claude Code 自身默认值的默认行；选中的等级从下一次请求起作用于该对话的 Claude Code 会话。

### 登录

该路由使用随 Agent SDK 附带的 Claude Code CLI，以及该 CLI 为用户的操作系统账户保存的登录，与终端中的 `claude` 共用。订阅分组中由 `avn-subscription-auth` 绘制的 Claude 卡片通过本包提供的 `claudeCodeAccount` 服务登录与退出：它运行 CLI 的 `auth login --claudeai`（在默认浏览器中打开登录页）与 `auth logout`。同一张卡片还显示 Claude Code 报告的套餐额度与用量积分花费（通过 SDK 的结构化用量方法读取，以 `/usage` 文本作为回退），以及 CLI 的模型列表，每个模型一个复选框；这些读取都不会调用模型。CLI 尚未登录的对话会以说明此情况的错误结束其回合。

### 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `route` | `claude-code` | 提供方路由名称。 |
| `displayName` | `Claude Code` | 在模型选择器与设置中显示的路由名称。 |
| `models` | `opus`、`sonnet`、`haiku` | 在启动时及登录后读取到 CLI 自己的列表之前提供的模型。 |
| `permissionMode` | `default` | 每个对话的 Claude Code 会话启动时所处的权限模式：`default`、`acceptEdits`、`auto`、`plan`、`dontAsk` 或 `bypassPermissions`。 |
| `env` | `{}` | 叠加在每个 CLI 已清除凭据的继承环境之上的条目。 |
| `disposeGraceMs` | `3000` | 终止 CLI 进程树之前的宽限时间。 |
| `requestImagePixelBudget` | `4194304` | 发送给 Claude Code 的每张图片的总像素预算。 |
| `requestImageMaxBytes` | `1048576` | 每张图片在 base64 展开之前的编码字节目标。 |
| `extraModels` | Claude Fable 5.2 (1M context) | 当 CLI 的列表未列出时追加到其中的模型，例如其分阶段发布尚未列出的模型。 |
| `modelSelectionFile` | Aeven home 中的 `claude-code-model-selection.json` | 保存在设置中被关闭的模型 id 的文件。 |

### 审批

除 `bypassPermissions` 之外的所有模式下，Claude Code 都会在执行其自身设置尚未允许的操作之前询问。每个询问都成为该对话的一次 `ctx.approval.request`，并关联到它所涉及的工具调用，因此用户在常规的审批提示中作答。允许的回答只放行那一次调用；拒绝、撤回或没有作答方则拒绝它，Claude Code 会把拒绝当作该工具的结果读取。`AskUserQuestion` 不可用，因为它依赖终端对话框。

-----

<a id="understand-the-implementation"></a>
## 理解实现

### 源码地图

| 文件 | 负责 |
|---|---|
| `src/index.ts` | 配置、路由的 adapter 与插件生命周期。 |
| `src/runtime.ts` | 每个对话一个 Claude Code 会话：输入选择、恢复、审批桥接、镜像工具注册与一次性辅助回答。 |
| `src/session.ts` | 一个处于流式输入模式的 CLI：消息路由、步骤转换、工具结果、中断与释放。 |
| `src/tools.ts` | 镜像工具及其卡片。 |
| `src/queue.ts` | CLI 读取器与消费它的请求之间的队列。 |

### 请求流程

对话请求携带该对话的会话 id。运行时查找该对话的活动会话，或在该对话的文件夹中启动一个；日志中已有本路由早先助手消息的对话会恢复那个 Claude 会话，每条消息都在其 replay state 中保存该会话 id。运行时只转发自上一条助手消息或工具结果以来用户写下的消息，因为 Claude Code 维护自己的对话并自行构建上下文。

CLI 的消息在到达时被分拣。流式事件与回合结果排队等待请求；Claude Code 自己运行工具得到的结果会完成对应镜像工具的等待。一次请求读取一个 Claude API 响应：内容块以文本、推理与工具调用分片流出；若该响应调用了工具，步骤在响应结束时完成，否则在回合结果时完成。随后 Aeven 循环把每个工具调用分派给该对话中同名的镜像工具，后者返回 Claude Code 产生的结果，下一次请求再读取下一个响应。

镜像工具在 Claude Code 第一次使用某个工具名时注册到该对话的 agent scope 中，因此其他对话看不到它。中止请求或镜像工具会中断该 Claude 回合；被中断回合迟到的消息会被跳过。

辅助请求——会话标题与压缩——以请求自身的提示与历史运行一次不带工具的 Claude 调用。

**运行时不变量：** 不发布伴随组件。本包不拥有任何可能被第二个观察结果反驳的关系：每个对话的会话与镜像工具位于其 agent scope 中并随之结束，路由、工具与服务的注册由各自的注册表拥有。

-----

<a id="further-exploration"></a>
## 进一步探索

- [`avn-subagent-claude-code`](../../subagent/subagent-claude-code/README.zh.md) — 一次性的 Claude Code 子代理；本包复用其托管进程封装与子进程环境。
- [`avn-llm`](../llm/README.zh.md) — 本路由实现的 adapter 契约与流式词汇。
- [`avn-user-approval`](../../interaction/user-approval/README.zh.md) — 权限询问所经过的审批服务。
- [Claude Code 作为对话引擎](../../../.agents/notes/implemented/feature/2026-12-02-claude-code-chat-route.zh.md) — 为什么这是一条 LLM 路由而不是第二个 agent 循环。

-----

<a id="model-experience"></a>
## 模型体验

### Claude Code 对话

#### 模型看到的内容

Claude 模型看到的是 Claude Code 发送给它的内容：Claude Code 的系统提示、它的工具、该文件夹的 CLAUDE.md 文件与技能，以及 Claude Code 维护的对话。它从 Aeven 对话中只接收用户写下的消息及其图片；Aeven 的系统提示、Aeven 工具以及 Aeven 插件添加的上下文都不会到达它。每张图片以附件服务的请求版本发送，受 `requestImagePixelBudget` 与 `requestImageMaxBytes` 约束。

#### Token 影响

上下文、压缩与 token 用量都由 Claude Code 负责，并适用其订阅额度。该路由不向 Aeven 报告 token 用量。

#### KV Cache 影响

Claude Code 管理自己的提示缓存。Aeven 一侧的提示或工具目录变化不会影响它，因为这些都不会进入请求。

### 镜像工具

#### 模型看到的内容

同一对话中其他路由的模型会看到 Claude Code 用过的每个镜像工具，其描述说明只有 Claude Code 可以调用它；调用它会返回错误。

#### Token 影响

对话用过的每个 Claude Code 工具名对应一个很小的 schema，且只出现在其他路由的请求中。

#### KV Cache 影响

每出现一个新工具名，注册镜像工具就会改变一次该对话的工具目录，其他路由的请求会把它视为一次目录变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **会话日志镜像 Claude Code 的对话，但不重建模型请求。** Claude Code 的系统提示、其工具定义以及它构建的上下文都留在 Claude Code 内部。日志保存对话所显示的每条消息、工具调用与工具结果，以及用于继续它的 Claude 会话 id。
- **Claude Code 的子代理在视野之外运行。** 一次 `Task` 调用显示为一张带有子代理最终报告的工具卡片；子代理自己的消息不会显示。
- **用量读取依赖一个实验性的 SDK 方法。** Anthropic 将结构化用量方法标记为实验性；它失败时，卡片回退到 `/usage` 文本，并把重置时间按本地日期读取。模型名称由解析后的模型 id 推导。
- **把对话切换到其他路由后，其镜像工具仍保持注册**，直到对话结束；它们会拒绝每次调用。
- **对话需要本设备上的一个项目文件夹。** 没有项目文件夹的对话会以错误结束其第一个回合。
- **不支持 PTC 工具模式。** 在 `mode: ptc` 下，注册表会拒绝模型直接调用镜像工具。

<a id="开发备注"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
