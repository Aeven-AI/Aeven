# Agent Note：把 Claude Code 作为对话路由

Status: implemented

[English](2026-12-02-claude-code-chat-route.md) | 中文

## Problem

为 Claude 订阅付费的用户希望在 Aeven 中使用它。用订阅的 OAuth token 调用 Claude API 行不通：Anthropic 将其自家应用之外的这类使用计入用量积分而非套餐额度，这正是 `avn-subscription-auth` 去掉其 Claude 路由的原因。Claude Code 本身使用的是套餐。Aeven 此前只能通过 `avn-subagent-claude-code` 把一次性任务委托给它，而用户只能看到最终答案。

t3code 之类的工具把用户已安装的 Claude Code 当作整个对话的 agent 来运行。这里的问题是这样的引擎应接入 Aeven 的哪个位置，使运行在 Claude Code 上的对话仍能像其他对话一样渲染、记录、审批与恢复。

## Decision

`avn-llm-claude-code` 注册一条 `claude-code` LLM 路由。选用其模型的每个对话都获得一个长期运行的 Claude Code CLI，通过官方 Agent SDK 以流式输入模式驱动，而回合仍由 Aeven 的 agent 循环驱动：

- 一次请求只转发自上一条助手消息或工具结果以来用户写下的消息。对话由 Claude Code 维护，上下文由它自行构建。
- 一个 Claude API 响应就是一个 Aeven 步骤。内容由 SDK 的部分消息事件以文本、推理与工具调用分片流出。调用了工具的响应以 `tool-calls` 结束步骤；没有工具调用的响应在回合结果时结束。
- Claude Code 自己运行工具。对它用到的每个工具名，运行时在该对话的 agent scope 中注册一个镜像工具。循环把已记录的调用分派给这个镜像，镜像等待 Claude Code 的工具产生的结果并返回，于是调用与结果进入会话日志，UI 绘制对应卡片。
- Claude Code 的权限回调以 tool-use id 作为 `callId`，为该对话调用 `ctx.approval.request`，因此询问出现在审批提示中，紧挨它所涉及的调用。
- 每个完成的步骤都把 Claude 会话 id 保存到助手消息的 replay state 中。重启之后，第一次请求恢复那个 Claude 会话。
- 该路由从不重试，因为重试会再次发送用户的消息。

Web 应用 bundle 挂载该路由。托管 bundle 将其禁用，因为持有某一个人 Claude 登录与一块磁盘的 CLI 无法为共享 Host 上的每个账户服务。

## Alternatives considered

**每个对话选择的第二个 agent 工厂或循环。** `Agent` 接口可以替换，但 `ctx.agents` 为 Host 只保存一个工厂。按会话选择引擎会改变每个对话的核心生命周期代码、SDK 投影与会话日志语义。路由不需要其中任何一项：现有循环已经记录步骤、分派工具调用、打开审批提示并处理取消。它只需要每个 Claude 响应以一个模型步骤的形式到达。

**复制 t3code 的 Claude adapter。** 那个 adapter 是 t3code 基于 Effect 的编排与事件模型中的一个 700 KB 文件。可以借鉴的只有其映射思路：部分消息流式传输、权限桥接，以及按 Claude 会话 id 恢复。

**用订阅的 OAuth token 调用 Messages API。** 出于 Problem 一节所述的计费原因被否决：它不使用套餐额度。

**全局注册镜像工具或使用带前缀的名称。** 全局注册会把 Claude Code 的工具 schema 放进每个对话的目录。加前缀会改变卡片与审批提示中显示的名称。按 scope 注册让二者都只限于使用 Claude Code 的对话。

**把 Claude 的工具活动折叠进助手文本。** 这样不需要镜像工具，但用户会失去工具卡片与审批上下文，日志也会失去结构化的工具调用与结果。

## Consequences

Claude Code 对话与其他所有对话走相同的路径渲染、记录、审批与恢复。用户的 Claude Code 设置、CLAUDE.md 文件与技能保持原样生效。

对话的模型请求无法从会话日志重建。日志镜像的是 Claude Code 的对话：用户看到的每条消息、工具调用与工具结果，加上 Claude 会话 id。Claude Code 自己的系统提示、工具定义与上下文都留在 Claude Code 内部。这是对"模型可见 ⟺ 已记录"的有意例外，仅限于这条路由。

该路由不报告 token 用量，因此 Aeven 的上下文测量不反映 Claude Code 的上下文。登录、套餐用量与模型选择位于订阅分组的 Claude 卡片上，它通过 CLI 自己的 `auth` 命令、以 `/usage` 为回退的 SDK 用量读取以及 `supportedModels()` 读取这些信息，它们都不会调用模型。其余限制列在包的 README 中。
