---
description: "会话移交的 Service Definition（`ctx.sessionHandoff`）：在另一台设备编写的对话中输入、审批并接管。"
kind: "package-reference"
---

# @aeven/session-handoff

[English](README.md) | 中文

## 概述

`ctx.sessionHandoff` Service Definition。已同步账户的对话同一时刻只有一台设备在编写，而持有副本的其他设备仍然接收用户对它的输入：`forward` 把提示词、审批决定或取消发送给编写的设备，由它通过 `session-handoff/input` 作为自己的输入应用；`publishLive`/`liveOf` 把该设备的运行状态和队列传给其余设备；`lapsedLiveOf` 返回某设备停止确认却未清除的状态，例如在回合中途休眠的桌面端。`catalog` 在正文到达前列出账户的对话元数据，`fetch` 在打开时下载单个对话，`runnerOf` 指出正在编写的设备，`runElsewhere` 返回所有它能指出设备的会话，`turnElsewhere` 还会把共享索引标记为正在运行回合的设备算在内（用于只有运行中的回合才能应用的停止与队列编辑，当运行它的构建不发布实时 runner 时），`homeOf` 指出新回合的输入要转发到的设备：只有对话被移到的桌面设备（由用户选择，或因为只有该桌面设备提供它的模型）在线时才是它。输入在哪台设备上键入就在哪台设备上运行：在桌面设备上，即使上一回合由 Aeven Cloud 运行；在 Aeven Cloud 上，即使上一回合由桌面设备运行；桌面设备转发出去、在 `remoteFallbackMs` 内无设备接手的输入也由它自己运行，`endChange` 交还重命名或切换模型时取得的占用，让其他设备能立即接手下一回合，`placementOf` 报告本设备的 id、本设备是否始终在线、对话的归属设备以及账户的各台桌面设备及其当前是否在线（在始终在线设备上，尚未同步的对话也有，其归属设备是它的首个输入会去往的桌面），`moveTo` 在没有回合运行时把账户的任意设备设为对话的归属设备（在始终在线设备上，尚未同步的对话会把这一选择留给它的首个输入），移到另一台桌面设备会把对话固定在那里，在它在线期间其他每台设备都把输入转发给它，始终在线设备自己运行还没有设备运行过的对话，除非用户为它选择了桌面设备；它转发出去的输入在桌面设备未及时接手时由它自己运行，转发的输入可以携带发送者的会话 `credentials`，让接收设备以发送者的模型访问权限运行该回合，`claim` 在该设备没有轮次运行时把本机变为编写方，接管时会在停止编写的设备上发布 `session-handoff/released`。`publishesRoute` 说明本设备是否发布仅它提供的路由；标记为 `here` 的输入只在转发它的设备上运行，共享项目的对话用它在成员自己的桌面端运行该成员的回合。`publishJobs`/`jobsOf` 把每台设备在某对话中的后台 job 传给账户的其他设备，不论哪台设备在编写该对话，每台设备一份共享，设备关机或不再确认时失效，`session-handoff/jobs` 报告变化，`requestJob` 把针对某个 job 的请求（例如停止）发给运行它的设备，由其 `session-handoff/job-request` 监听器接收一次。由 `@aeven/session-sync` 提供。见[账户同步分组](../../sync/README.zh.md)。

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="model-experience"></a>
## 模型体验

本身没有，因为移交只在设备之间搬运输入，不向模型请求添加任何内容。转发的提示词会成为编写设备会话日志中普通的 `user/message`，因此模型看到的它与在本地输入完全相同。

#### KV Cache 影响

无。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **转发的输入会等待编写方** — 编写的设备在线、或在同一局域网上直接相连时，输入才会到达；否则它留在账户的收件箱流中。
- **接管需要完整的副本** — 设备只有导入编写方发布的全部事件后才会接管会话，因此对落后的副本调用 `claim` 会返回 `{ claimed: false }`。
- **与分组共享** — 账户同步的其余限制见[分组 README](../../sync/README.zh.md#known-limitations-and-deferred-work)。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>供维护者参考的工作上下文 — 点击展开</summary>

输入词汇属于转发并应用它的 Consumer；本 Service Definition 只把它作为操作名和 JSON 请求原样传递，因此新的控制（引导、工具回答）在这里无需改动。

</details>

**运行时 invariant：** 不发布 runtime invariant companion，因为交接状态就是持久化的对话本身，该 seam 没有第二份副本可供比较。
