# Agent Note: Æven 不附带任何遥测

Status: implemented

[English](2026-12-01-remove-all-telemetry.md) | 中文

## 问题

Æven 的产品立场是：应用不上报任何关于用户的信息：没有会话内容、使用事件或安装标识会为遥测离开本机。Æven 继承的上游 harness 不符合这一立场。共享基础组合挂载了一个 OpenTelemetry 会话导出器，其默认模式为 `FEEDBACK_ONLY`：记录 `/feedback` 会把未经脱敏的原始会话日志（消息文本、工具参数与结果、workspace 路径）投递到 DeepSeek 的 `https://harness-telemetry.deepseeksvc.com/v1/logs` collector。一个存放在 `$AVN_HOME/.anonymous-user-id` 的持久匿名 id 以 `x-aeven-user-id` 随每个 DeepSeek 与 Aeven 网关请求发送，使同一安装的每个模型请求都能被关联。Cua 驱动提供方暴露一个让驱动向 Cua 上报使用情况的开关，Claude Code 子代理运行时开启了其 CLI 自身的使用情况与错误上报，vendored 记忆 Viewer 还提供“Enable anonymous usage stats”开关。每个这样的接口都是一个默认值或选项，为服务用户请求以外的目的把数据发出本机。

## 决策

Æven 不附带任何遥测。没有 profile 挂载使用情况上报后端，也没有包提供可供挂载的此类后端。

### 已移除的接口

1. **会话遥测。** `@aeven/session-telemetry`、`@aeven/session-telemetry-otel` 与 `@aeven/anonymous-user-id` 三个包已删除，`avn-base` patch 中的 `session-telemetry-otel` 配置项也已去掉。不存在 `ctx.sessionTelemetry` 服务或 `session-telemetry/record` waterfall，CLI profile 启动不读取 `AVN_TELEMETRY_MODE`、`AVN_TELEMETRY_OTLP_URL` 或 `AVN_TELEMETRY_DISABLED`，也没有任何代码创建 `$AVN_HOME/.anonymous-user-id`。
2. **`/feedback`。** [`avn-command-feedback`](../../../../packages/feedback/command-feedback/README.zh.md) 把评价记录为 `feedback/record` 会话事件，并以 `Feedback recorded for session <id>.` 确认。确认文本不含匿名 id，也不含共享披露，且不会向本机之外发送任何内容。
3. **LLM 请求标头。** [`avn-llm-deepseek`](../../../../packages/llm/llm-deepseek/README.zh.md) 与 [`avn-llm-aeven`](../../../../packages/llm/llm-aeven/README.zh.md) 按[线协议扩展](../../../../docs/deepseek-llm-api-wire-extensions.zh.md)所述发送 `user-agent`、`x-aeven-session-id` 与 `x-aeven-compact`；它们不发送 `x-aeven-user-id`。
4. **Claude Code 子代理上报。** [`avn-subagent-claude-code`](../../../../packages/subagent/subagent-claude-code/README.zh.md) 在继承与配置的环境之后为每个子进程设置 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`，因此任何设置都无法重新开启该 CLI 的遥测与错误上报。
5. **Cua 驱动使用情况上报。** [`avn-computer-use-cua-driver-mcp`](../../../../packages/computer-use/computer-use-cua-driver-mcp/README.zh.md) 没有 `telemetry` 选项；每次启动驱动都会设置 `DO_NOT_TRACK=1`。
6. **vendored MemOS。** vendored 的 MemOS 记忆核心已移除其 ARMS 遥测模块，其预构建 Viewer 不再显示使用统计设置，也不发送打开通知；[vendor/README.md](../../../../vendor/README.md) 记录了这些本地修改。

### 被取代的 Agent Note

本 Agent Note 取代以下已实现 Agent Note，并在同一变更中将其归档：[OTel 会话遥测复活](../../archived/feature/2026-07-23-session-telemetry-otel-revival.md)、[遥测匿名用户 id](../../archived/feature/2026-07-31-telemetry-anonymous-user-id.md)、[Web 遥测默认挂载](../../archived/feature/2026-07-31-web-telemetry-default-mount.md)、[按反馈门控的会话遥测](../../archived/feature/2026-08-05-feedback-gated-session-telemetry.md)、[无缓冲反馈遥测](../../archived/simplification/2026-08-06-buffer-free-feedback-telemetry.md)、[反馈与遥测共享用户 id](../../archived/architecture/2026-08-07-shared-feedback-telemetry-user-id.md)、[反馈确认中的共享披露](../../archived/feature/2026-08-07-feedback-acknowledgement-sharing-disclosure.md)、[遥测默认关闭](../../archived/feature/2026-08-10-telemetry-default-off.md)、[DeepSeek 请求用户 id 标头](../../archived/feature/2026-08-11-deepseek-request-user-id-header.md)，以及[按反馈门控的遥测默认值](../../archived/feature/2026-08-25-feedback-gated-telemetry-default.md)。

## 考虑过的替代方案

**保留导出器并默认设为 `DISABLED`。** 否决：默认关闭的 collector 仍然附带一条通往第三方端点的可用上传路径、只需翻转一个变量的环境开关，以及一段描述共享策略的反馈确认文本。立场是 Æven 不采集，而不是采集处于关闭状态。

**把导出器指向 Æven 自有的 collector。** 否决：这只改变了谁接收会话日志，而不改变日志是否离开本机，还会让 Æven 负责存储没有用户要求发送的原始对话。

**仅为请求关联保留匿名 id。** 否决：无论哪个功能读取它，每个模型请求上的稳定按安装 id 都是一个追踪标识。同一会话内的请求仍可通过 `x-aeven-session-id` 关联，它标识的是一段对话而不是一套安装。

**为愿意帮助 Cua 的用户保留 Cua `telemetry` 选项。** 否决：由 Æven 暴露、向第三方发送使用数据的开关与这一立场相悖。想向 Cua 上报的用户可以在 Æven 之外运行该驱动。

## 后果

- 没有任何 Æven 代码路径为遥测向任何地方投递会话内容、使用事件或安装标识。托管站点的页面浏览分析（[`@aeven/hosted-app`](../../../../packages/bundle/hosted-app/README.zh.md) 的 `googleAnalyticsId`，与 aeven.io 网站为同一媒体资源）属于站点分析而非产品遥测，予以保留。唯一的网络流量是用户请求所需的流量：模型调用、模型运行的工具、用户启用的连接器，以及用户登录后的账号同步。
- `/feedback` 评价保留在本地会话日志中。除非用户分享该会话，否则没有人会收到它们；未来的反馈通道需要自己的、逐份报告的显式同意设计，以及一份新的 Agent Note。
- 维护者失去了让 `/feedback` 报告可诊断的会话上传，也失去了按安装关联网关请求的能力。排查用户报告需要用户分享相关会话。
- [`avn-session-log-deepseek`](../../../../packages/session/session-log-deepseek/README.zh.md) 仍以 `enabled: false` 挂载。它是部署方主动启用、用于向官方 DeepSeek API 发送会话日志后缀的提供方请求贡献，而不是分析通道，没有任何随附 profile 启用它。
- 重新引入任何遥测都需要一份推翻本决策的新 Agent Note。
