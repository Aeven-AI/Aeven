---
description: "Target-neutral 对话装配与浏览器 shell：事件和视图注册表、逐会话 binding、输入状态、slot 与临时 composer takeover。"
kind: "package-reference"
---

# @aeven/client-ui-conversation

[English](README.md) | 中文

## 概述

`ui-conversation` 拥有与 target 无关的 Conversation 组装和共享浏览器 shell。它消费 Session Controller 的 `SessionEventLikeEntry` feed，通过 `ctx.uiConversation` 暴露不依赖 React 的 registry 与逐 Session binding，并通过 `ctx.uiSession` 提供 `useConversation`、`useInput` 和 `inputActions` 标准 props。它还拥有按会话的持久化图片 URL 缓存：`ctx.uiConversation.imageUrl(sessionId, attachment)` 为每个附件解析一个经会话授权的浏览器 URL，并随 Session binding 释放而撤销，因此所有 Conversation target 共享一次 `session.attachment` 读取。Chat 等具体 target 位于独立 package，由各自 package 注册 Definition、snapshot builder、View 和 renderer。

浏览器 shell 使用集中定义的 Aeven 1024px 阅读轴、响应式内边距和 30px 平面 composer 表面。blank Session 会让 Hero composer 组在对话栏中居中；active Session 则把同一个 composer 停靠在底部且不重新挂载，View tab 会保留选择。在该 composer 之上，Hero 指称产品名，并以 Aeven 自身的时段用语、按认证 gate 在页面上声明的名字问候读者。

输入框选项在图像模型和视频模型行旁打开选择器，与 `/image-model` 和 `/video-model` 使用相同的选择器。

增补菜单中的照片打开一个只收图片与片段的选择框：在手机上是相册，在电脑上是只列出图片与片段的文件窗口。增补菜单中的相机在弹窗里打开设备：取景器上的图标胶囊在静帧与片段之间切换，快门默认等待三秒再拍静帧（旁边的计时圆盘可以关掉这段倒计时，再按一次快门则中途取消），片段则直接录制媒体流本身——含声音——成为一个 WebM 文件，读者回放确认后由 `使用` 交给文件输入。两种拍摄都不会自行进入草稿：弹窗保持打开，并提供 `重拍` 与 `使用`。媒体流属于弹窗并随其关闭而停止，切换到另一枚摄像头时也一样；麦克风被拒绝只损失声音，不损失画面。 文件上传与移除使用页面经过身份验证的 Host transport，包括账号凭据续期；浏览器账号 cookie 仅授权读取。文件上传期间显示旋转指示器，直到 Host 暂存完成。

## 目录

- [Conversation 组装](#conversation-assembly)
- [Shell 与标准 props](#shell-and-standard-props)
- [临时 composer entry](#temporary-composer-entries)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="conversation-assembly"></a>
## Conversation 组装

`UiConversation.events` 是 event Definition 的唯一 registry，`UiConversation.views` 是 target snapshot builder 的唯一 registry。两者都拒绝重复 key、保持注册顺序、返回幂等 disposer，并在 contribution roster 变化时重建现有 binding。`UiConversation.binding(bindingOrSessionId)` 为当前 Session Controller binding 返回 identity 稳定的 Conversation binding，不会另开 event source。

adapter 把每个 `SessionEventLikeEntry` 直接交给 assembler。外层 `type` 区分 scalar 与 packed record，内部 `event` 则统一公开 `type`、`seq`、`time` 与 `data`；Definition 接收这个内部 `SessionEventLike`。历史 replace 与 prepend 接受两种 entry，实时 append 只接受 `SessionLiveEventEntry`。`pack` 变更把已组装的实时 delta 在 assembler 的 inputs、各所属 Context 的 matches 以及 Location index 中换成对应的打包 row；Context 的 state、node 与 view snapshot 保持不变，也不发布任何内容，因此长 turn 不会为每个 token 保留一条 input、一个 match 和一个 Location。两种 event 都使用 Definition 的同一组 `match` 与 `update` 方法，`start` 则只接收标准 event，assembler 会拒绝 packed start。不消费 Assistant delta 的 Definition 对 packed tag 返回 `null`。replace window 或 revision 断档从完整已加载窗口重建；连续 revision 的 append 和 prepend 使用增量组装，并且不展开 packed member。assembler 拥有 Context 匹配、Turn/Step location、target node 物化、target activity 和稳定 target source。`ConversationSnapshot` 只包含与 target 无关的 View 与 active-target 事实；Session lifecycle 状态仍属于 `SessionSnapshot`。

assembler 隐藏已加载的 `session/rewind` 丢弃的事件，以及已加载的移除通知所替换的消息：即来源为 `removal`、`surfaceOp` 替换该消息的 `user/message`。二者无论实时到达还是在较早的页面中到达，都会在不含这些事件的情况下重建窗口。

shell 选择解析出 target 或 target source 收到首个 subscriber 时，该 target 进入 active 状态。assembler 从当前 Context 对它执行一次 replace，并使它参与后续增量 flush；创建 source 不会激活 target，取消订阅也不会停用 target。

target package 通过 declaration merge 扩展 snapshot 与 Location data map，再调用 `ctx.uiConversation.events.register(...)` 和 `ctx.uiConversation.views.register(...)`。target 通过 `ctx.uiConversation.binding(binding).target(targetId)` 读取其 Session-owned source。注册属于 Cordis effect，返回的 disposer 从同一个 registry 移除 contribution。

<a id="shell-and-standard-props"></a>
## Shell 与标准 props

注册的起始地址选择按键分派的 `conversation.start` 页面，空白会话保留普通输入框。每个地址拥有一个页面，因此 `/inspiration` 和 `/automations` 不会渲染彼此的内容。声明的 `page` 指定另一个起始地址，由它的页面显示该地址，因此在两者之间切换时该页面保持挂载。

本包注册 optional-Session `conversation` shell、strict Session header/body、常驻导航条及其 utilities、View list、composer chain 与 bar、输入区域、Hero 区域、queue dock、草稿持久化和 phase 计算。`ctx.uiSession.provide()` 从同一个 Session binding 物化 Conversation 与 input source，并将 `inputActions` 作为稳定标准 prop 提供。

View 选择规则固定：有效且已注册的持久化选择优先，其次是已注册的 `chat`，否则不渲染 View；绝不选择第一个已注册 View。Shell phase 只组合 Session lifecycle 与 active-target set，不读取任何 target-specific snapshot。会话栏在所选 Session 视图完成绘制前用转轮覆盖 transcript；session header 与 composer 不被覆盖，并保持原位，包括 `conversation.session` 在该 overlay 下重新挂载期间。`#avn-preloader` 仍在且尚未 `.screen-hidden` 时不显示该 overlay。

Session 首次绑定或缓存的 Session 成为 current 时，shell 会在渲染前读取持久化 View 偏好，激活已注册的偏好 View 或 Chat fallback，并在后续 tab 或 focus 选择写入 store 前先激活对应 target。导航条——其栏体、背景与右对齐 utilities——是常驻而非 Session 所有的，因此冷启动时就在那里；Session 一旦存在才会出现标题栏自身的内容，此后它在 blank Hero 与活跃对话中始终可见。blank Session 仍不渲染 `conversation.view` slot，因此未选中的 target 不会激活。

常驻 composer 在无 Session 与有 Session 之间保持挂载。无 Session 时，同一个编辑器表面保持 inert，Workspace picker 连接 blank Session。该表面是 shell 所有的 Lexical 编辑器：引用 chip 是携带 owner 序列化身份的原子 decorator 节点（提交时经 owner codec 展开），已认领的 slash command 保持为带样式的行首文本，文件夹文本引用以图标前缀携带文件夹图形，草稿的剪贴板投影镜像到逐 Session Conversation store。Queue 操作通过 scoped `ctx.conversation` service 寻址准确的 queue occurrence；queue 预览经 `ui-primitives` 的共享行内引用投影渲染已发送文本（wire 会话形式折叠为其标签），并把本地图片预览或持久化图片部分显示为缩略图，编辑态则展示字面发送文本。持久化缩略图通过会话图片 URL 缓存解析。繁忙时 Enter 行为保存在 Host-backed `ui-conversation` settings namespace。链接留在 `sessionStorage` 中的消息（由 `avn-client-web` 的启动从 `#q=` 移入）会在会话列表报告所选 Session 为 blank 时成为草稿并被发送；所选 Session 已有历史时，它保留在存储中。

默认发送采用乐观提交：Enter 在同一事务里清空草稿、occurrence 表和撤销历史，composer 保持 `plain`，发送作为 detached attempt 运行，发送期间可以继续输入和提交。`sendSession` 在序列化之前用投递模式注册 Session 提交回显（`session.beginSubmission`）；Session 根据该模式与当前运行状态推导位置，因此空闲发送进入 transcript，繁忙时 Queue 进入 QueueDock，繁忙时 Steer 进入 pending-steering 区域。即使运行状态尚未到达，普通 Enter 也按 busy-Enter 偏好发送，因为投递窗口由 Host 决定：没有活动 turn 的 steer 会开始一个普通 turn。随后让出一帧，图片经浏览器原生 `FileReader` data-URL 路径编码。多个并发发送失败时，在用户编辑还原内容之前按提交顺序合并还原；命令提交保持冻结的 `submitting` 阶段。Detached attempt 持有图片 id，直到 admission 完成或 Session scope 销毁。回显以 observed 退休时，durable 图片缓存立即公开预览 URL，同时读取 admitted 附件，随后用规范化 URL 替换预览，并在两个 URL 各自停止使用后撤销。直接 subagent continuation 不创建本地回显，因为其 transport 不保留浏览器 request id。

普通 composer 运行时，如果草稿为空或输入不可用，主指针操作保持为 Stop。可提交的文字或附件会把同一位置切换为 Send；清空或成功提交草稿后恢复 Stop。Send 与普通 Enter 按繁忙态 Enter 设置的 Queue 或 Steer 操作投递，Cmd/Ctrl 组合键使用另一种（[决策](../../../.agents/notes/implemented/bug-fix/2026-11-19-pointer-send-follows-busy-enter.zh.md)）。可继续 subagent 保留独立的 Send 与 Stop 操作（[决策](../../../.agents/notes/implemented/bug-fix/2026-08-20-running-draft-primary-send.zh.md)）。

轮次完成后，空的 composer 会用 [`session-next-prompt`](../../session/session-next-prompt/README.zh.md) 的 `nextPrompt` 投影替换占位文字。按 Tab 或右方向键，或在草稿已获得焦点时点按它，即可填入；草稿没有焦点时，点按只会让草稿获得焦点。不会发送任何内容。草稿非空、轮次运行中，或账户在“设置 › 外观”的“高级”下关闭建议时，它不显示。 在粗指针（触摸）屏幕上发送后，输入区交还焦点，屏幕键盘随之收起；在精确指针设备上保持焦点。因这样的发送而失去焦点的草稿，在再次获得焦点之前，对下一次点按建议而言仍算有焦点：点按一次即可填入针对该次发送的回复给出的建议。

在手机上，Æven 的回复文字流入屏幕上的对话时会轻触，每 90 毫秒最多一次；前提是设置 › 外观中的 **振动** 开关打开，在读者于该设备上关闭之前它一直打开。移动应用通过其 `haptics` 能力播放系统的选择触感。Android 浏览器通过 Vibration API 振动。iPhone 上的 WebKit 没有 Vibration API，因此轻触会切换一个隐藏的 `<input type="checkbox" switch>`，由它播放系统的选择触感。不具备任何这些途径的设备不显示该行（[决策](../../../.agents/notes/implemented/feature/2026-12-10-reply-haptics.zh.md)）。

<a id="temporary-composer-entries"></a>

`ConversationRoot` 把输入区测得的高度发布为 `--avn-composer-seat-height`。高度变化期间（例如待办折叠），只有输入区上方的图层接收它；根元素的值会让整个对话记录重新计算样式，因此它在输入区保持同一高度 120 毫秒后才接收（[决策](../../../.agents/notes/implemented/bug-fix/2026-12-25-a-moving-composer-height-reaches-the-root-once-it-rests.zh.md)）。

## 临时 composer entry

`conversation.composer` 是通用 chain，其完整 owner currency 为：

```ts type-equiv
/** Owner values used to elect a composer takeover. */
interface ComposerChainProps {
  /** Current Session identity used by temporary business-owned entries. */
  sessionId: SessionId | undefined
  /** Current Session lifecycle state, absent without a selected Session. */
  session: SessionSnapshot | undefined
  /** Effective business-owned interaction awaiting the user in this Session. */
  pendingInteraction: SessionPendingInteraction | undefined
}
```

业务 package 可仅在一个 Remote waterfall request pending 期间安装 entry：

```tsx
import type { ComposerChainProps } from '@aeven/client-ui-conversation/client'
import type { ChainSelect, PropsRuntime } from '@aeven/client-ui-slots'
import type { SessionId } from '@aeven/session/types'

interface Request {
  readonly sessionId: SessionId
}

type RequestComposerProps =
  PropsRuntime<'conversation.composer'> & { matched: Request }

const select: ChainSelect<ComposerChainProps, Request> = owner =>
  owner.sessionId === request.sessionId ? request : null

const dispose = ctx.slots.register(
  { name: 'conversation.composer', select },
  RequestComposer,
)

try {
  return await request.result
} finally {
  dispose()
}
```

selector 必须是 owner currency 的纯函数。非 null 返回值作为 `matched` 传给组件；`PropsRuntime<'conversation.composer'>` 提供标准 Session 与 global props。Chain 顺序仍按 `priority` 升序，再按注册顺序；首个返回非 null 的 selector 获选。Shell 会在 takeover 下保持默认 composer 挂载。Request 状态、listener、response encoding 和任何 request-specific child slot 都属于业务 package，不进入 `SessionSnapshot`，也不由 core package 声明。

<a id="model-experience"></a>
## 模型体验

无，因为本包渲染浏览器状态，并通过 Session Controller API 发送用户确认提交的输入，而不构造模型请求。

#### KV Cache 影响

无；Conversation 组装和浏览器输入状态不会改变提供方侧的 prompt cache。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **只有已注册 target 可以渲染**——除已注册的 `chat` 偏好外，shell 刻意不提供隐式 fallback target。
- **片段以事实而非画面到达**——`@aeven/document-extract-video` 声明这些视频格式，使文件输入接受录制结果，并随片段存储一句包含时长、画面尺寸、编码、容器与大小的描述。没有任何东西观看画面或转录声音，因此模型知道存在一个片段以及它是什么，但不知道它展示了什么。


<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。Conversation Definition、target builder 与 View 已由其所属注册表和 Slot ledger 校验。
