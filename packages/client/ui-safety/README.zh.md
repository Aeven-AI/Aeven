---
description: "iPhone 与 iPad 应用中的举报与屏蔽：举报对话框、屏蔽确认、对话中的举报按钮，以及设置中已屏蔽的人。"
kind: "package-reference"
---

# @aeven/client-ui-safety

[English](README.md) | 中文

## 概述

iPhone 与 iPad 应用的读者可以举报回复、图片、某个人或其他成员的消息，也可以屏蔽某个人。本包负责两个对话框、其背后的调用以及已屏蔽的人列表。它在其他任何客户端中都不起作用：除非 `@aeven/client-store` 的 `clientApp()` 返回 `ios` 且已有账户登录，否则 `apply()` 立即返回；并且只有移动应用的名单列出它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

| 对象 | 操作所在位置 |
|---|---|
| Æven 的回复 | 回复操作行中的 `举报`，位于分享之后 |
| 共享对话中其他成员的消息 | 该消息操作行中的 `举报`；读者自己的消息上没有 |
| 生成的图片、视频或影片 | 对话中其画框角上的 `举报`，以及对话与“创作”页的全屏查看器中 |
| 共享对话或工作区的成员 | 成员对话框中其所在行 ⋯ 菜单里的 `举报` 与 `屏蔽` |
| 收到的邀请或提议的发送者 | 其通知与邀请对话框中 ⋯ 菜单里的 `举报` 与 `屏蔽` |
| 账户已屏蔽的人 | 设置“通用”中的 `已屏蔽的人`，“高级”之前的最后一行 |

举报要求选择原因，可附补充说明，并以确认结束。它发送到 `POST /api/reports`，带有可找到该内容的 id、被举报的文字，以及可读取且不超过 20 MiB 的被举报图片；否则举报不带图片发送。视频以其静帧举报。

屏蔽之前会先询问。之后被屏蔽者的消息会从共享对话中消失，Aeven API 也会停止其邀请、提议、提及与通知。

-----

<a id="understand-the-implementation"></a>
## 理解实现

`SafetyDesk`（`src/client/desk.ts`）持有正在显示的对话框、已屏蔽的人以及各项调用。插件通过 `@aeven/client-ui-primitives` 的 `publishSafetyActions()` 发布其操作；绘制图片、成员、邀请与消息的各个包用 `useSafetyActions()` 读取它们，在没有发布时得到 undefined，并绘制与没有本包时相同的内容。两个对话操作与设置行是 slot 注册。

列表保存在账户上。它在启动时、应用回到前台时以及账户的 socket 报告变化时读取；屏蔽或取消屏蔽之后，API 会把变化发送到该账户每个打开的页面。最近一次的列表按账户保存在 `localStorage` 中，因此没有连接时启动也会隐藏同样的人。

<a id="further-exploration"></a>
## 进一步探索

- [生成媒体的内容检查](../../media/media/README.zh.md)
- [对话界面](../ui-chat/README.zh.md)
- [移动应用](../../../mobile/README.zh.md)

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **屏蔽只在 iPhone 与 iPad 应用中可见**——同一账户在网页、桌面与 Android 上仍会看到此人的消息，那里也没有可用于取消屏蔽的列表。
- **只隐藏消息**——对话搜索结果、对话标题与 Æven 的回复中仍可能含有被屏蔽者的文字。
- **部分图片没有举报**——输入框中的附件，以及从文件面板、已产出文件行或文档内打开的图片。


### 开发备注

不发布 invariant 伴随模块：该包只持有一份从 Aeven API 读取的列表，没有其他可能与之不一致的观察。
