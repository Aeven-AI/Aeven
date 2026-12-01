# Agent Note: 来自另一台设备的插话加入它看到正在运行的回合

Status: implemented

[English](2026-12-01-forwarded-steer-joins-the-shown-turn.md) | 中文

## Problem

2026-11-30，一个会话在桌面端运行，用户在 Aeven Web 上输入，输入框设为插话发送（运行中按 Enter 的默认行为）。在桌面端一个持续 5 分钟的回合中发送的四条消息都显示 `Queued`：桌面端日志记录每条消息先插入 `next-turn`，2–16 秒后用户点击立即发送时被取消并插入 `next-step`。在桌面端本机输入的插话会立即加入正在运行的回合。

自 [8b00f270c7](https://github.com/Aeven-AI/aeven/commit/8b00f270c7) 起，应用转发输入的设备把每个提示改写为 `mode: 'queue'`，因此转发的插话从不插话；[排队回显决策](2026-11-28-near-simultaneous-sends-show-queued.zh.md)随之把发送端的插话回显移入队列。只要 `runnerOf` 指向另一台设备，发送端 Host 就报告 `queued`，即使该设备发布的实时状态表明没有回合在运行。

## Decision

转发的插话只在它是发送设备当时显示的回合时才加入正在运行的回合。发送端 Host 在转发插话时附上 `turn`，即运行设备实时状态中的回合号（与转发的停止操作相同）；仅当该实时状态表明有回合在运行且提示未带 `turn` 时才报告 `queued`。应用端在 agent 正在运行且 `currentTurn` 等于 `turn` 时插话；其他所有转发提示，包括重新提出的提示（`resent`）和在其回合结束后才到达的插话，都作为自己的回合排队。此类插话在收件箱中等待时列为不带 `waiting` 的 `steering` 行，因此发送端的插话回显保持为插话。

## Alternatives considered

- **原样传递请求的模式。** 否决：在账户收件箱中等待过的插话（例如桌面端休眠期间）会加入应用时正在运行的任意回合，这正是 8b00f270c7 所防范的情况。
- **继续让转发的插话排队，只换一个标签。** 否决：用户选择了插话发送，而同一条消息在运行设备上输入时会插话。

## Consequences

从另一台设备发送的插话与本机插话一样并入正在运行回合的回答，因此该回合对两条消息只显示一个回答。排队发送、偏好插话时的 Cmd/Ctrl+Enter 组合键，以及没有显示回合时的任何发送，仍各自成为一个回合。`commands-handoff.host.spec.ts` 覆盖转发的 `turn`、回执，以及应用端的回合匹配。
