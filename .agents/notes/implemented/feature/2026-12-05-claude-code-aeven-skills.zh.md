# Agent Note：Claude Code 对话中的 Æven 技能

Status: implemented

[English](2026-12-05-claude-code-aeven-skills.md) | 中文

## 问题

一个使用 Claude Code 模型的对话被要求制作一段三秒的影片。该轮共 70 秒，模型花了其中 28 秒和十次往返在磁盘上搜索 motion 技能，而且只因为对话的文件夹正是本仓库才找到其文本。在 Æven 自己的循环中运行的模型一次调用就能加载该技能。[Claude Code 对话路由](2026-12-02-claude-code-chat-route.zh.md)的两个选择让每个 Æven 技能都有这一差别：

- **没有 `skill` 工具。** `bridgeExcludedTools` 扣下了 `skill`，因为 Claude Code 会加载它自己文件夹中的技能，但那些并不是 `ctx.skills` 持有的技能：内置的 `motion`、`cv` 与 `slides` 等、账户的技能以及连接器的技能。
- **没有目录。** 该路由只转发用户写下的消息，因此 `avn-tool-skill` 记录的目录，以及 `/name` 手势添加的 `<skill_content>` 消息，都从未到达 Claude Code。

## 决定

- **`skill` 以 `mcp__aeven__skill` 到达 Claude Code**：默认的 `bridgeExcludedTools` 不再列出它。
- **该路由随用户的消息转发技能消息。** `newPersonInput` 按日志顺序发送待处理消息中来源为 `skill-invocation` 的消息以及最新的待处理 `skill-catalog`。每条都以一条由路由持有的说明开头：消息或技能提到的应用工具以 `mcp__aeven__<name>` 调用，Claude Code 自己的 Skill 工具不会加载这些技能。目录的文本仍是每个模型读到的文本。
- **Claude Code 错过的目录随下一条消息发送。** 待处理输入之前最新的目录，只有在它与用户写下的消息记录在一起且随后由本路由回答时才算已收到。由另一条路由回答的目录，或在一轮的两个步骤之间记录的目录，会随用户的下一条消息最先发送。该规则只读取日志，因此重启的 Host 与恢复的 Claude Code 会话得到相同的答案。
- **一轮的步骤之间不发送任何内容。** Claude Code 的一轮是一个流；在其中变化的目录等待用户的下一条消息。
- **可写入其文件夹的对话在编辑文件前不再询问。** 同一次测试中，对话在等待“Claude Code wants to use Write”的审批，而在相同的 `workspace-write` 沙箱模式下，Æven 自己的 `write` 工具不经询问就写入了该文件夹。该路由现在让这样的对话运行 `workspaceWritePermissionMode`，默认为 Claude Code 的 `acceptEdits`；`read-only` 对话保留 `permissionMode`。

## 考虑过的替代方案

- **在路由内重新渲染目录，并在其文本中写入 `mcp__aeven__skill`。** 否决：路由会持有目录措辞的第二份副本，还必须解析 `avn-tool-skill` 的来源字段。
- **把目录放进 Claude Code 会话的系统提示。** 否决：提示在会话开始时就已固定，而目录随账户的技能变化。
- **在一轮的步骤之间发送变化的目录。** 否决：在 Claude Code 回答期间发送的输入会在其流中开始另一轮。

## 影响

Æven 插件添加的其他上下文，例如人设与召回的记忆，仍不会到达 Claude Code。Claude Code 的文件夹与 `ctx.skills` 同时持有的技能会出现在两个列表中。
