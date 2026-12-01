# Agent Note：agent 读取并重命名录音机保存的录音

Status: implemented

[English](2026-12-01-agent-reads-saved-recordings.md) | 中文

## 问题

录音机保存的会议，只有在用户打开录音弹窗、按下"添加到聊天"并发送粘贴的转录后，才能到达 agent。"根据今天上午的会议写笔记"这类请求无法在聊天中直接完成，agent 也不能按内容查找录音。

## 决定

`@aeven/tool-recordings` 为 agent 提供 `recording_list`（从新到旧，`query` 匹配标题与转录）、`recording_read`（每个短语一行 `[mm:ss] 说话人: 文本`）与 `recording_rename`。它从 aeven 预设按会话挂载，与 `tool-mail` 并列，并遵循同一规则：每一步之前，只在 `ctx.get('recordings')` 存在且 `recordings.has(owner)` 为真时注册这些工具。`has` 是 `ctx.recordings` 上的新方法，使该检查只读取内存中的条目，而不像 `list` 那样对音频文件执行 `stat`。所有者是会话的 `header.owner`，没有时为存储的 `localOwner`，与 speech Remote 保存时使用的键相同。本包只为类型导入 `@aeven/recordings`，作为可选 peer，因为 Python 运行时随附 aeven 预设但不含该存储，而该存储的 peer 包括 `@aeven/host-account-data` 及其客户端与会话依赖。结果是普通的 `tool/result` 事件，因此模型读到的内容留在日志中。

## 考虑过的替代方案

- **预设加载时总是注册这些工具。** 已否决：每个没有录音的账户，以及回放 aeven 预设的组合中的每个会话，都会为空存储携带三份 schema，已发布的快照也会在没有用户可见行为变化的情况下改变。
- **删除工具。** 已否决：删除会在账户的每台设备上移除录音及其音频且无法撤销；弹窗仍是唯一的删除入口。
- **从聊天开始与停止录音机。** 延期：录音机运行在桌面渲染进程中，因此需要宿主到客户端的命令通道以及采集的同意规则，这些是独立的决定。

## 影响

账户的工具集只在保存第一条录音或删除最后一条时变化一次，代价是工具 schema 之后的一段 KV 缓存前缀。长会议的转录整份返回，依赖部署的 spill 策略。进行中的录音在录音机保存之前仍不可见。
