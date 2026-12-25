---
description: "Host 与 Client 会话控制：创建、恢复、提示、跟随历史并投影实时会话状态。"
kind: "package-reference"
---
# Session Controller

[English](README.md) | 中文

## 概述

`@aeven/api-session-controller` 拥有 Host 的 `ctx.sessionController` 服务，以及生成的 Client `session`、`skills` 和 `fileReferences` Remote namespace。它提供 Session 生命周期与历史、Host generation 模型目录、工作区路径打开、用户可调用 skill 发现，以及面向 Agent 的文件引用 adapter。当 Client 需要按 Session 寻址的操作时，请通过 API Gateway 使用它。

## 目录

- [使用本包](#use-this-package)
- [配置](#configuration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

历史页与 follow opening snapshot 携带带判别字段的 `SessionHistoryRecord`。两个分支都使用 `{ type, event }`：`type: 'event'` 携带一个原始 `SessionWireEvent`，`type: 'chunks'` 则携带一个由连续且属于同一 block 的 `assistant/chunk` delta 组成的无损 `ChunkRowEvent`。两种内部值都公开 `type`、`seq`、`time` 与 `data`，因此 Client 无需逐 record 转换，就能把每条已接受 record 保留为一个 `SessionEventLikeEntry`。packed event 的 `seq` 与 `time` 表示首成员，`data` 保留 fragment 与 timestamp-gap 数组。实时 follow frame 继续携带单个 `event` record。工具参数、结果内容、失败信息和 `tool/result.data.meta` 原样通过；controller 不解析 Tool definition、不运行 presenter，也不附加 UI 数据。

每个 endpoint 都声明自己的激活策略。列表、搜索、附件、历史页、日志跟随、skill 发现和工作区路径打开可以在不激活 Agent 的情况下检查 persistence；`canOpenWorkspacePath()` 无需指定 Session 即可报告原生打开能力。queue 变更与取消要求 live 状态；模型、重命名、prompt、目标、命令和文件引用操作可以解析或恢复普通 Session。只有 create 与 fork 会直接创建新 Agent。create 恢复一个已归入其他工作区的 Session 时会让它留在原处。共享项目对话的 fork 属于调用者，并加入调用者自己关联该项目的工作区；它从第一个事件起复制日志，因此读不到该对话早先历史的成员得到 `session/fork-unavailable`。delete 会停止正在运行的轮次与该 Session 的 live 子代理，然后通过 `sessionPersistence.erase` 抹除子代理对话与该 Session；它拒绝删除子代理自身的对话，每台设备的 controller 都把 `session-persistence/erased` 转发为 `api-session/removed`。move 把日志写入目标工作区中的新 Session，并以指向它的 `replacedBy` 抹除源 Session，从而把源会话从账户的每台设备移除，并保留新 Session 所用的记录。skill 目录则优先使用已有 live Agent，否则使用所记录 preset 的常驻 scope，因此列表查询绝不会启动 Agent。

`list()` 的行携带部分投影提示。它们省略 `imageLimits` 与 `fileIntake`：这两个值来自 Host 配置，对每个 Session 都相同；打开 Session 的历史快照会携带二者。指定了 `projections` 的请求，每行只收到这些键和 `sessionListMetadata`；指定了 `sessions` 的请求只列出这些 Session。Web 客户端用一次只请求 `title`、`schedule`、`subagentTiming` 与 `tokenUsage`（即各行读取的键）的请求绘制各行，并只为它打开的 Session 用指名这些 Session 的请求读取完整提示。该请求把 `title` 与 `schedule` 指名为 `rootProjections`，即非 subagent 的 Session 的行所绘制的键，因此只有 subagent 的行携带另外两个键。完整列表携带 `revision`，即其各行的摘要；请求的 `unlessRevision` 若等于它本应返回的各行的摘要，则得到不含任何行的 `unchanged` 应答。Web 客户端在重连之后的那次读取中发送它；页面加载时，这次读取紧跟在首次读取之后。为已列出的 Session 推送的投影值（运行中的 Session 每提交一个事件就推送一次）只替换该 Session 的行；列表中其他内容变化时才重建顺序与谱系。

在链接到共享项目的工作区（`workspace/shared-project`）中创建的会话会在其头部记录该项目，除非创建请求设置了 `private`；创建共享会话需要调用方是该项目的成员。每条命令都通过 `IdentityUsers.mayReach` 访问会话：项目的每位成员都可读取和驱动会话（提示、编辑、模型和队列变更、取消、分叉、移动，以及每个接受 Agent 的 Remote 方法），删除、移入回收站、恢复、移除他人的消息以及历史设置需要项目所有者或管理员（`IdentityUsers.mayManage`）。其他人得到 `session/not-found`。`follow` 在发送每个事件前再次检查调用方的访问权，因此被移出项目的成员读不到之后写入的任何内容，流以 `session/not-found` 结束。`api-session/removed` 无法到达已不能访问该会话的账户，新加入的成员也收不到项目早先对话的 `api-session/added`，因此每个 `workspace/sharing` 账户都作为 `api-session/reach` 转发，网关只把它投递给该账户。当公布的账户已不再是成员时，Host 丢弃该账户在本机运行的项目对话中排队的消息，并停止它发起的轮次，其他成员排队的消息保留；某一步也不会接收发送者已不再是成员的排队消息，因此不会有任何内容以前成员的账户运行。提示、移除和历史设置在等待结束后再次检查调用方的访问权或角色，因此期间被收回的权限会使它们被拒绝。

带 `shared: true` 的 `move` 把对话移入链接到共享项目的工作区，并在副本的头部记录该项目；工作区未链接任何项目时以 `not-shared` 拒绝。已属于某个项目的对话不能移动到任何地方（`shared-chat`），`list()` 把这种对话标记为 `shared`，以便 Client 不提供移动。`create` 指定的 id 若已由另一台设备发布、而本设备尚未存储，则以 `session/conflict` 返回已发布对话的 cwd，而不是在该 id 下写入第二份日志。`create` 指定的 id 若已被一次移动取代（移动之前的旧地址或通知仍会指向它），则不创建任何内容，返回持有该日志的对话，并在 `movedFrom` 中给出所请求的 id；若指定的是已删除对话的 id，则返回 `session/not-found`，因为账户同步不会再在账户的其他设备上列出已擦除的 id。

通过此 API 发送的用户消息会把发送它的已登录账户记录为来源的 `sender`，账户本身没有显示名或头像时附上 `IdentityUsers.profileOf` 给出的值，因此每个成员的 Chat 都能显示是谁写的。

在共享项目的聊天中，只有消息的作者能编辑它（否则为 `session/edit-unavailable`），每位成员的 Client 都会收到该轮次的审批和提问，最先给出的回答生效；通过该轮次成员自己已连接账户执行操作的审批除外，只发给该成员（`Session.actor`）。`removeMessage` 让项目所有者或管理员移除某人的消息：运行中的轮次结束后，一条来源为 `removal`、指明移除者的 `user/message` 在 surface 上替换它。`access` 告诉调用方它对会话可以 `write`，还是还能 `manage`。

共享项目的聊天是群聊：成员彼此交谈，Æven 只回答以 `@aeven`、`@Æven` 或 `@æven`（作为独立的词）呼叫它的消息（`callsAeven`）。这样的消息像任何提示一样排队或引导，但只有开启正在运行轮次的成员能引导它：另一成员的呼叫，无论以引导发送还是从队列引导，都会等待属于自己的轮次，因此每次呼叫的回答都会结束一个轮次（`joinsRunningTurn`）。其他消息立即记为仅日志的 `group/message`，因此在轮次运行时每个成员都能看到它，而不会改变该轮次。接收成员呼叫的步骤会先接收模型历史中尚缺的成员消息，作为来源为 `group` 的副本，并附注说明它们是上下文而非请求（`groupCopies`、`withSenderNotes`）。对 `group/message` 的 `edit` 记录一条 `group/edit`，不重新运行任何内容；对它的 `removeMessage` 记录一条 `group/delete`，除所有者或管理员外其作者也可执行；两者都会在没有轮次运行时替换模型历史中已有的副本。列表元数据把 `group/message` 算作提示，因此只有成员消息的聊天不是空白的。在桌面端，共享项目对话中对 Æven 的调用，若其所选路由由本桌面端发布（`ctx.sessionHandoff.publishesRoute`），例如成员的 Claude 订阅，就在本桌面端运行，而不是交给对话的常开主设备；当另一台设备正在运行该对话的回合时，它会带 `here` 转发并在本桌面端等待。该回合在共享项目对话的读取受限沙箱中运行。

在把会话限定给其所属账户的 Host 上，内容搜索只向搜索提供方请求调用者自己的会话（`owner` 过滤器），因此其他账户的匹配结果不会把调用者的结果挤出页面；每个命中仍会经过授权检查。对于在共享项目对话开始后才加入的成员，当对话隐藏较早历史时，命中会改为其加入之后的最佳匹配；这一部分从何处开始，对已存储的对话每个日志修订只从日志读取一次。没有工作目录的同步聊天通过会话运行租约在接收输入的设备上继续；缺少本地文件夹不会使它们固定在先前的写入设备上。最近一回合在始终在线设备（例如 Aeven Cloud）上运行的聊天是例外：在其他设备上输入的开启回合的输入，会连同本设备的会话凭据一起转发给该设备，因此它以发送者的模型访问权限运行。账户同步会注明在共享项目对话中转发输入的成员，本 Host 以该成员身份应用它；项目对话在本设备上为每位已登录成员释放。`goal` 与 `command` 是客户端变更目标和执行斜杠命令行的唯一入口，因此在本设备上只是只读副本的同步 Session 上也能使用：暂停、完成和清除目标会认领该 Session 并在本设备写入，或者像模型选择一样转发给正在运行其回合的设备；创建、编辑和恢复目标以及执行命令行可能开启回合，因此它们与 prompt 走同一路线，优先发往该 Session 的归属设备。每个回执都说明本设备是自行应用还是转发了该输入；已应用的目标变更返回目标的新修订，转发的命令不报告执行结果，由其记录的 `command/run` 与 `command/done` 事件呈现结果。`placement` 列出同步对话可以去的桌面设备，以及每台是否在线、是否为对话的归属设备：在始终在线 Host 上是账户的每台桌面设备，在桌面设备上先是本机（`self`），然后是其他桌面设备。`continueOn` 把空闲对话移到本设备（`here`）或列出的某台在线桌面设备（`desktop` 加其 `device`），以 `gateway/bad-request` 拒绝离线的桌面设备，回合运行期间以 `session/agent-busy` 拒绝。 在只有账户桌面端提供模型（例如 Claude Code）的对话中，若提供该模型的桌面端均未开启，在此输入的提示词会以 `session/desktop-away` 被拒绝，并注明最后提供它的桌面端。当运行本 Host 所显示回合的桌面端在回合中途停止确认时，客户端会收到原因为 `desktop-away`、带有该桌面端名称的 `api-session/input-failed` 通知。

Host 上的插件通过两个没有客户端入口的进程内方法读取和更改进行中 Agent 的模型选择：`modelSelectionOf(agent)` 返回其下一次请求使用的选择，`selectReasoningEffort(agent, effort)` 在同一供应商与模型上安装当前模型提供的推理强度。该推理强度像手动选择一样记录为 `model/selection` 事件，但不会保存为本设备新对话的默认值；`/megacook` 使用它。

经过身份验证的 `/api/file` 路由通过已组合的文件系统提供者提供绝对路径文件。每个文件响应都以文件版本作为 `ETag`，并带 `Cache-Control: private, no-cache`，因此浏览器重新显示未变化的图片时，经一次 `stat` 后得到空的 304，而每次加载仍需通过身份验证。对于无扩展名的栅格文件，包括持久化的附件对象，它会识别 PNG、JPEG、WebP 和 GIF 字节，使 Markdown 图片能够直接引用已存储的路径。`pathReads: false` 不注册该路由，适用于服务多个账号、其读者只能通过自己的 Session 访问文件的 Host。`/api/attachment-file` 只在 Session 日志引用某个已存储原件时才提供它：作为文件内容块，或作为工具结果在其元数据中记录的非图片文件引用，例如 `show_motion` 存储的影片。已存储原件以其内容摘要寻址，因此 `/api/attachment-file` 和 `/api/attachment-image` 返回 `Cache-Control: private, max-age=31536000, immutable`，浏览器对每份副本只读取一次。

`GET /api/attachment-file` 提供会话日志以文件、以图片（产出图片的副本，工具结果将其作为图片共享；或 `reply-images/stored` 记录的、回复所显示的本地图片的副本）或仅在工具结果的产出文件中以 id 引用的存储副本；后者的名称和媒体类型取自产出路径。对已加载日志的一次遍历即可回答一个对话的所有图片，之后的事件单独读取。响应体从附件存储以流的方式发送，`Range` 请求只读取自己的字节，因此播放器在大视频中跳转时 Host 不会载入整个文件；本设备没有的副本会先从账户取回。当 `canOpenWorkspacePath()` 报告 false 时，`openWorkspacePath` 以 `session/open-unavailable` 拒绝，因此没有桌面的 Host 绝不会为调用者运行原生打开器。原生打开器失败且该路径上什么都不存在时，它以 `session/path-missing` 及该路径拒绝，例如账户另一台设备写出的文件；其他失败为 `gateway/internal`，附带打开器的 stderr，而不是写出其 argv 的 `Command failed:` 那一行。在组合了 `storageDomain` 的地方，`workspacePathApplications` 把每个所列文件扩展名的默认应用保存到 `default_applications` 存储域中；在能于桌面打开文件的 Host 上，索引页面把保存的集合作为 `__AVN_DEFAULT_APPLICATIONS__` 全局变量携带，因此文件的打开按钮在桌面应答之前就显示其应用。

Client adapter 提供 `SessionEventStream`，即绑定到一个普通 Session 或 direct subagent address 的 Gateway `RemoteJournalStream`。它在读取首个 page 前打开 follow，同时通过一元 Remote `opening` 读取打开窗口；`opening` 的应答与 follow generation 的快照内容相同，并以同样方式激活已存储的 Session。先到达的窗口被发布，因此打开对话不必等待流载体。没有 `opening` 的 Host 仍由 follow 快照完成打开。`sessions.expectOpen(id)` 在 Session 被选中之前就开始这次读取：Workspace 导航在启动时为页面地址所指名的 Session 调用它，此时选中所等待的列表仍在加载；该 Session 的首次打开使用其应答，若先选中了别的 Session 则丢弃它。它只发布连续的 `replace`、`prepend` 和 `append` 变更，并通过 tail page 修复重连或 seq 缺口。当一条 `assistant/message` 结束一个 step，且自上次打包以来已积累 512 条或更多实时 `assistant/chunk` entry 时，窗口把它们的每一段连续 run 打包成 history page 所携带的 row，并发布一个列出新 row 的 `pack` 变更；窗口代表的事件不变，consumer 把自己持有的成员换成对应的 row。向后分页有两个动词：`loadOlder()` 拉一页 50 条 message，而 `loadThrough(seq)`——轮次跳转加载器——无论目标在多远之前，都只用一个往返安装一个锚定在目标 seq 上的 200 条 message 窗口；重复调用会加入进行中的那一趟并下调共享目标，已安装的窗口覆盖该目标时该趟即结束；忙碌状态复用同一个 `loadingOlder` 快照位。普通 record 覆盖 `[event.seq, event.seq]`，packed row 覆盖 `[event.seq, event.seq + memberCount - 1]`。业务、persistence 或无法恢复的连续性错误会终止 stream，只有物理载体断开才触发自动恢复。`SessionControlStream` 是 Gateway `RemoteSnapshotStream`；每代都以完整的进程本地 baseline 开始，因此重连会替换 queue、jobs 和 projection 状态，而不会把瞬态值当作 durable event。

Session 对象还承载本地提交回显：`session.beginSubmission` 在调用方序列化与 prompt 之前，同步把一条回显写入 `SessionSnapshot.pendingSubmissions`，会话 UI 因此能在点击提交的当帧显示消息。Session 根据当前运行状态与请求的投递模式推导每条回显的 `transcript`、`queued` 或 `steering` 位置，并在序列化期间保留该位置。prompt 的 `requestId` 是关联标识：Host 把它回显为 durable user source 的 `rpcId`，queue occurrence 也把它投影为 `SessionQueuedItem.rpcId`。账号同步因首次回答它的轮次从未进入账号历史而第二次提交的 prompt，会在该 source 上以及 `SessionQueuedItem.resent` 中带有 `resent: true`；只有转发的输入会设置它。回显在观察到其 durable event 或 queue occurrence 后延迟一个动画帧退休，该延迟保证替代内容就绪前回显仍可渲染；带标识的 prompt 失败或被放弃时立即退休，销毁时按 failed 退休；每次退休恰好触发一次注册的 `onRetire` 回调。回显只存在于 Client 内存；刷新与重连只从 durable event 重建会话。

提示重试按首次已提交入队记录中的请求标识去重，消息被领取或删除后仍然有效。异步附件准备结束后再次检查，因此并发重试只接受一条输入。接受确认入队，不代表执行或完成。

-----

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---:|---|
| `coldBlankProbeMaxBytes` | `1,024` | 可进行空白状态验证的冷 Session 工件最大物理大小；`0` 禁用探测 |
| `nativeOpen` | 平台探测 | 是否能把 Session 工作区路径交给原生桌面打开器；为 false 时，`openWorkspacePath` 拒绝所有请求 |
| `pathReads` | `true` | 是否注册 `/api/file` 路由 |

`modelCatalog()` 在每次调用时都从实时 LLM 注册表构建，因此某条路由自启动以来增长的模型列表——例如挂载之后才完成的 `catalogRefresh`——无需重启即可体现。提供方，以及每个提供方内部的模型，都按浏览器显示的标签排序，并以模型 id 作为并列时的次序依据，使同名条目在多次调用之间保持稳定顺序。比较是数字感知的，因此 `GLM 5.2` 先于 `GLM 5.3`，`GLM 5.3` 先于 `GLM 5.10`。提供方失败保持注册表顺序：该列表是诊断通道，而非供人扫视查找模型的列表。排序位于此处而非路由自身的目录中，后者对一切参与派发的用途保持配置顺序。

生成的[配置目录](../../../docs/config-catalog.zh.md#aevenapi-session-controller)是所有受支持字段及其 JSDoc 的完整来源。

-----

<a id="model-experience"></a>
## 模型体验

### 成员发送者行

#### 模型看到什么

在共享项目的会话中，每条用户消息之前会有一行隐藏的上下文，告诉模型是哪位成员发送的。其他会话没有这一行；本包调用的 Agent 命令拥有其余每一项模型可见效果，包括记录在已接纳用户消息上的资料名字。

##### 有名字的成员

```markdown
The next message is from "<name>", a member of this shared project.
```

##### 不知道名字的成员

```markdown
The next message is from another member of this shared project.
```

#### Token 影响

共享项目的会话中每条用户消息一行短文本，只要该消息仍在请求中就一直保留。

#### KV Cache 影响

这一行在请求步骤中由每条消息记录的 `sender` 推导，因此较早的行在各次请求间逐字节不变，前缀缓存保持有效；共享项目之外的会话不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- `list()` 从持久化投影缓存提供冷行，并在每次调用中最多从日志重新折叠 20 行：无标题的行，以及账号目录历史长于缓存行的空白行。因此，缓存完全不可读的 home（旧版本构建面对新版本写下的记录）在每次列表时只恢复一部分标题，而不是一次全部恢复；不过每次重新折叠都会把该行写回，所以反复列表会收敛。
- Control baseline 表示进程本地状态，因此 Host 重启后无法重建 jobs。
- follow 恢复失败会对调用方可见，而不会无限重试。
- 文件引用补全使用共享 Agent lookup，因此可能恢复冷 Session；`skills/list` 目录是不激活 Agent 的 skill 元数据读取路径。


<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。每个分页与帧都会对照其指向的持久 Session 校验。
