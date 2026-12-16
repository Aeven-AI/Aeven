---
description: "向 Aeven API 报告对话何时需要其所有者关注，API 会通知所有者的设备，除非其中一台设备正在显示该对话。"
kind: "package-reference"
---

# @aeven/push-notify

[English](README.md) | 中文

## 概述

`@aeven/push-notify` 在此 Host 运行的对话需要其所有者关注时告知 Aeven API。它以对话所有者的 Aeven 凭据发送 `POST /api/cloud/push/notify`，附带对话 id、标题、预览和以下四种时刻之一：

- **finished**：一个以 `completed` 或 `max-tokens` 结束的轮次之后，agent 进入空闲；
- **failed**：一个以 `error` 或 `blocked` 结束的轮次之后，agent 进入空闲，或者一次机器人运行失败；
- **needs-input**：一个审批、问题或位置请求在 `inputGraceMs` 内无人回答；
- **bot-finished**：一次机器人运行成功并且有内容要报告。

预览是最多 `previewChars` 个字符的纯文本，去掉了 Markdown、代码块和图片：finished 和 bot-finished 取该轮最后一条回复的开头，needs-input 取第一个问题或审批的理由。failed 时刻和位置请求不带预览。

投递由 API 决定。它保存每台设备的推送注册，在所有者正在某台设备上查看该对话时暂不发送通知，并用所有者的语言围绕预览撰写通知显示的那一行。

## 目录

- [使用此包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

`avn-web-app` bundle 以来自 `AEVEN_API_URL` 的 `apiUrl` 挂载它，因此桌面 Host 以已登录账户的 `AEVEN_TOKEN` 报告。`avn-hosted-app` bundle 以 `credentialRefs: [AEVEN_REFRESH_TOKEN, AEVEN_TOKEN]` 重述该行，因此托管 Host 在账户最后一个页面关闭后仍能报告。

### 配置

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `apiUrl` | 必填 | 报告发往的 Aeven API 源。 |
| `credentialRefs` | `[AEVEN_TOKEN]` | 保存每个所有者 Aeven 会话的凭据，按顺序提交，直到 API 不再回答 `401`。没有凭据的所有者不会被报告。 |
| `inputGraceMs` | `3000` | 请求在报告 needs-input 之前保持无人回答的毫秒数。策略给出的回答会在此时间内完成。 |
| `requestTimeoutMs` | `10000` | 一次报告在被放弃之前可用的毫秒数。 |
| `previewChars` | `180` | 一次报告预览的最多字符数，含省略号；最多为 API 的 `300`。 |

### 不报告的情况

读者停止的轮次、崩溃后关闭的轮次、其他插件添加的轮次结束类型、没有内容要报告的机器人运行（`quiet`）以及被所有者停止的机器人运行都不报告。其他设备对话的副本和子 agent 对话从不报告：运行它们的设备或父级负责报告。机器人运行在某个对话中执行期间，该对话自身的空闲时刻交由运行的结算处理，因此一次运行只报告一次。

-----

<a id="model-experience"></a>
## 模型体验

None, as the plugin reports conversation moments to the Aeven API from session and agent events and registers no tool, schema, or prompt section.

#### KV Cache effect

无；本包既不组装也不发送提供方请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **报告不重试**：API 未在 `requestTimeoutMs` 内回答的报告会被丢弃并记录日志；该时刻不会再次报告。
- **needs-input 是时间规则**：一个由较慢的自动回答者在 `inputGraceMs` 之后才完成的请求，即使没有询问任何人，也会报告 needs-input。
- **不发布不变量配套** — 不发布不变量配套，因为该插件不保存其他观察者可能与之矛盾的状态：每次报告都由引发它的事件发送一次，投递由 Aeven API 负责。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

API 路由是 servers/node 上的 `/api/cloud/push/*`；客户端一侧是 `@aeven/client-ui-push`。设计：`.agents/notes/implemented/feature/2026-12-10-push-notifications.md`。

</details>
