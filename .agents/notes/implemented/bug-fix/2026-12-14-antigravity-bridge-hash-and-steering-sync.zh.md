# Agent Note: Antigravity 带哈希的 MCP 桥接名与重叠提示同步

Status: implemented

[English](2026-12-14-antigravity-bridge-hash-and-steering-sync.md) | 中文

## Problem

在 Antigravity（`agy acp`）会话中，`agy` 会为每个会话的 MCP 服务器名称附加十六进制哈希后缀（例如 `aeven_b640157f`）。`unwrapBridgeCall` 原本只匹配字面量 `aeven`，导致 `skill` 等桥接工具调用被误判为 Antigravity 自身工具：`handlePermission` 会弹出多余的审批，`bridge.expect()` 从未被调用，HTTP MCP 的 `tools/call` 死锁直到触发 `agy` 的 3 分钟超时。此外，当用户在轮次未结束时发送中途引导消息，`AntigravitySession` 仅用单个布尔值 `turnOpen` 跟踪状态，第一个提示一完成就推入 `turn-end`，导致 Aeven 以 `content: []` 提前结束轮次，把第二个提示的事件与过期的 `turn-end` 留在队列里，使后续每轮都永久错位。同时，`agy acp` 会无分隔符拼接相邻的文本提示块，而已缓冲的并行工具调用被拆成了每步一次。

## Decision

`@aeven/llm-antigravity` 中的 `unwrapBridgeCall` 现同时匹配 `aeven` 与 `aeven_<hex>`（以及 `mcp__aeven_<hex>__<tool>`），并支持省略 `name`、仅在 `rawInput` 中携带 `ServerName`/`ToolName` 的权限请求。`AntigravitySession` 改为按在途 `session/prompt` 计数（`activePrompts`），仅在最后一个在途提示结束时发出 `turn-end`；`readStep` 通过 `AsyncQueue.peek()` 将已缓冲的并行 `tool-call` 合并为单一步骤。`AntigravityRuntime` 通过 `joinPromptTextBlocks` 用 `\n\n` 连接相邻文本提示块，并对同一 `sessionId:toolCallId` 的并发 `handlePermission` 请求去重。

## Alternatives considered

**在发送引导提示前先取消在途的 `session/prompt`。** 未采用，因为 `agy acp` 会在当前提示结束后顺序执行引导提示，强行取消会不必要地丢弃进行中的工作。

**匹配任意 `aeven_*` 前缀的服务器名。** 未采用，因为用户可能配置其他以 `aeven_` 开头的无关 MCP 服务器；限定为十六进制后缀既能匹配 `agy` 的会话别名格式，又不会误伤其他服务器。

## Consequences

桥接的 Aeven 工具（`skill`、连接器、`preview_*`）会正常走 Aeven 工具管线而不再卡死 3 分钟，中途引导消息不会再让后续轮次失步并返回空 `content: []`，并行 Antigravity 工具调用也会在同一 Aeven 步骤中一起呈现。
