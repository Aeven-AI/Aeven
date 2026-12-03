# Agent Note：Claude Code 从另一个模型接手对话

Status: implemented

[English](2026-12-03-claude-code-takeover.md) | 中文

## 问题

一个对话一直运行在 Codex 上，直到 ChatGPT 套餐的用量上限使其停止；随后用户选择了 Claude Code（Opus）并写下“continue”。[Claude Code 对话路由](2026-12-02-claude-code-chat-route.zh.md)的四个缺陷使该对话无法继续工作：

- **没有历史。** 新的 Claude Code 会话只收到最新一条用户消息，因此 Claude 回答“I can't see our earlier conversation”，并在磁盘上搜寻该对话原本的任务。
- **完全访问拒绝了一切。** 用户运行了 `/permission danger-full-access`，它设置 `never` 审批策略。该预设下 Aeven 自己的工具无需询问即可运行，但 Claude Code 在其 `default` 模式下仍然询问，而 `never` 在 0 ms 内拒绝了每个询问。拒绝写着“The person declined this action”，而用户并没有这样做。
- **没有 Aeven 工具。** 该任务用 `preview_*` 工具驱动应用内浏览器，并维护一个目标与一份待办清单。Claude Code 一个都没有，因此无法继续搜索，也无法清除用户要求它移除的待办。
- **无从解释的失败。** 之后的询问在任何人被询问之前就失败了，拒绝只写着“The approval request failed”，原因只在一条用户看不到的日志中。

## 决定

- **交接消息。** 当自 Claude Code 上次回答以来另一条路由在该对话中回答过时，请求会在用户输入之前发送一条消息：自 Claude Code 上次回答以来的对话，包括用户消息、助手文本、工具调用与工具结果，在 `handoffMaxChars` 内保留最新的部分，每段工具文本不超过 `handoffToolTextMaxChars`。它只由已记录的消息生成，因此模型可见的输入仍可由会话日志重建。
- **权限模式跟随沙箱模式。** 沙箱模式为 `danger-full-access` 的对话运行 `bypassPermissions`；更窄的模式运行配置的 `permissionMode`。每次请求都读取该模式，并通过 `setPermissionMode` 切换正在运行的 CLI，因此预设的变更在下一条消息生效。每个 CLI 都以 `allowDangerouslySkipPermissions` 启动，以便接受该切换。
- **Aeven 的工具到达 Claude Code。** 每个对话的 Claude Code 会话连接一个进程内 MCP 服务器 `aeven`，它提供该对话请求中的工具，`bridgeExcludedTools`（Claude Code 有自己同类工具的，以及服务于另一个模型循环的工具）与该对话的镜像工具除外。对 `mcp__aeven__<name>` 的调用以对 `<name>` 的调用流向 Aeven 循环，因此该 Aeven 工具通过常规流水线连同其审批与卡片运行，循环记录的结果回答该 MCP 调用，并按 Claude Code 在调用 `_meta`（`claudecode/toolUseId`）中发送的 tool-use id 匹配。提供 `todo_write` 时会去掉 Claude Code 自己的计划工具，使待办面板保持为对话唯一的计划。
- **拒绝写明原因。** `never` 策略下的拒绝说明是策略拒绝了它、没有人被询问；失败的请求附带错误信息。

## 考虑过的替代方案

- **在 `never` 下改为询问而不是拒绝。** 否决：`never` 是无人值守运行的严格立场，而完全访问预设已经表明了用户的意图。
- **权限变更时重启 CLI。** 否决：这会丢掉正在运行的 Claude 回合，而 `setPermissionMode` 可切换运行中的进程。
- **在 MCP 处理函数内运行 Aeven 工具。** 否决：这会绕过循环的工具流水线，使审批、沙箱解析与工具卡片与其他所有路由不同。
- **传递另一个模型的原始消息。** 否决：Claude Code 自行构建请求，另一个提供方的工具调用 id 对它没有意义；文本记录即可承载内容。

## 影响

Claude Code 与查找其他 MCP 工具一样，通过自己的工具搜索找到 Aeven 的工具；交接消息告诉它，先前模型对 Aeven 工具的调用是它可以用 `mcp__aeven__<name>` 发起的调用。Aeven 插件添加的上下文，例如运行时快照与记忆召回，仍不会到达它。所报告对话中第 16 回合“approval request failed”的原因仍未确认，因为没有留存相关的 Host 日志；下次出现时，其错误会显示在工具结果中。

## 验证

在一个运行于 Codex 或 DeepSeek 模型、已有几个回合的对话中，选择一个 Claude Code 模型并写下“continue”：Claude 的回复会提到先前的任务。运行 `/permission danger-full-access` 并请求一个 shell 命令：它无需审批提示即可运行。切换回 workspace-write 预设：下一个命令会再次询问。让 Claude 清除待办：它调用 `mcp__aeven__todo_write`，该调用显示为 Aeven 待办卡片，面板随之清空。让它在应用内浏览器中打开一个网站：它调用 `mcp__aeven__preview_navigate`，窗格随之跳转。
