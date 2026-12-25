# Agent Note：长 turn 就地打包实时流 delta

Status: implemented

[English](2026-12-25-a-long-turn-packs-its-live-stream-deltas-in-place.md) | 中文

## Problem

一个 turn 逐 step 写出整份文件的对话让手机 app 变慢：turn 运行期间在 iPhone 模拟器上测得，进程占用一个核的 70% 到 97%，十五分钟内从 830 MB 增长到 1.2 GB。该 turn 处于第 108 个 step，每秒流出 300 到 500 条 `assistant/chunk` 事件。

每条实时 delta 都留在 Client 中，直到对话被重新打开：`MutableSessionEventSource` 中一个窗口节点和一个快照，`ConversationNodeAssembler` 中一条 input、一个 `contextsBySeq` 集合以及每个所属 Context 的一个 match，Location index 中一个坐标和一个 Location。history page 用少量打包 row 携带同样的事件，因此这项开销只出现在实时观看的 turn 上。

## Decision

当一条 `assistant/message` 结束一个 step，且已积累 512 条或更多实时 delta 时，`MutableSessionEventSource` 用 history page 所用的 `packChunkRuns` 打包每一段 run，并发布一个列出新 row 的 `pack` 变更。`ConversationNodeAssembler.pack` 在其 inputs、各所属 Context 的 matches 以及 Location index 中把成员换成对应的 row。Context 的 state、node 与 view snapshot 不变，也不发布任何内容。

低于阈值的回复保持流式到达时的形态。

## Alternatives considered

- **把打包后的窗口作为 `replace` 发布。** 最先实现的是这一方案。replace 会在每个长 step 结束时重新组装整个窗口并替换所有 view node，工作量与对话长度成正比，而就地替换只与该 step 成正比。
- **在 step 流式进行时打包。** assistant Context 在每条 delta 到达时把它折叠进自己的 state；在 step 结束时打包无需改动这条路径。

## Consequences

- 之后重放已打包的 Context 时读取的是 row，与重新打开对话后相同。
- 不持有窗口成员的 `SessionEventChange` consumer 忽略 `pack`。
