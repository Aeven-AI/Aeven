---
description: "avn Web 客户端的共享 Workspace 浏览器与选择器插件：按 Workspace 或按状态分组的会话行、添加/重命名/重排序、搜索、fork、归档，以及目录流选取子 slot。"
kind: "package-reference"
---

# @aeven/client-ui-workspace

[English](README.md) | 中文

## 概述

`avn-client-ui-workspace` 是 avn Web 客户端的共享 Workspace 浏览器与选择器：用户在侧边栏浏览按 Workspace 或按状态分组的 Session 行，在 Session Intent 主视觉区为新会话选择 Workspace，并可用添加、重命名、重排序、搜索、fork 与归档操作管理 Workspace 与 Session；两个界面共用同一套 Workspace 菜单与添加流程。待处理的用户交互以琥珀色警告点呈现，活动 Schedule projection 会在普通行与搜索结果中显示不可交互的闹钟，共享侧边栏投影还会隐藏 subagent 来源的会话。不同的规范化路径仍作为由 id 区分的独立 Workspace；添加文件夹走目录流子 slot，由组合的选择器包 client half 填充。

**安装 Git？**对话框在安装 Git 期间保持打开，完成后关闭，失败后提供**重试**。文件有两个版本的 Workspace 在菜单中提供**比较版本**，打开每个文件的 diff，并提供**保留这台电脑的**和**保留另一个**。克隆后安装依赖时显示**正在安装依赖**，使用电池时的大型首次下载显示**使用电池时已暂停**。在管理账户存储的 Host 上（例如 Æven Cloud），设置 → 同步 → 文件在同步开关下方提供**管理存储**，带一句简短说明和解释其所列内容的信息按钮：对话框按类别各显示一张卡片（旧文件版本、已安装的软件包和缓存，以及该 Host 不再使用的项目副本），整张卡片有一个复选框，每个文件夹显示其名称及其所在位置（项目副本以其 Workspace 的标题命名）、大小和复选框；**将 {size} 移到废纸篓**把勾选的项移入废纸篓，废纸篓视图提供**恢复**、**删除**和**清倒废纸篓**，并显示每项的删除日期。

Workspace 与 Session 行遵循 Aeven 菜单的整行 40px 几何、响应式 24px/16px 内边距、直角、连续节奏，以及透明 hover 与选中状态，同时保留所有原有状态与操作图标。选择 Session 会导航到其 `/c/<id>` SPA 路径；地址栏、浏览器历史与 Session Controller 始终保持同步。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

用侧边栏浏览 Workspace 及其 Session、重排它们并新建会话；在 Session Intent 主视觉区用选择器为新会话选择 Workspace。打开的 Workspace 默认显示五条非空白 Session，并在首条提示词落地前把当前选中的空白**新会话**作为一条临时额外行。**展开其余**会显示隐藏条目；关闭再打开 Workspace 会恢复该折叠投影。

### Session 导航

每个选中的 Session 都有一个 URL 安全的 `/c/<id>` 路径，Host 的 `session-` id 前缀在生成时去掉、解析时补回。普通选择会压入一条浏览器历史记录，初始 baseline 协调会替换启动记录，后退或前进则重新打开恢复路径所指的 Session。直接加载有效 Session 路径时，会在 Session 与 Workspace baseline 就绪后选中它。若 Session id 未知，现有最近 Workspace 回退运行前会先从地址栏移除它。每次选择都会展现其行，因此通过地址到达的 Session 会像搜索结果一样被展开并滚动到可见区域。对话只拥有 `/`、`/c` 与 `/c/…`：在其他界面的地址上（例如 Imagine 的 `/i/<id>`），它不读取 Session、不写入地址，后退或前进到该地址也不会开启新会话。在桌面应用中，侧边栏搜索控件旁的后退与前进控件按同一历史记录逐条移动，到达一端时对应控件禁用；浏览器标签页保留自己的工具栏，不显示这两个控件。

### 分组、重排序与视图选项

分组方式提供两种呈现。**按工作区**为每个 Workspace 列出一段，Ungrouped 排在最后；**按状态**跨所有 Workspace 列出**需要输入**、**进行中**、**已完成的工作**三个固定分组。状态归属由 Session 的实时状态派生，因此当 Agent 开始工作、等待用户或归于停顿时，行会自行移动到对应分组；正在等待用户处理的 Session 即使 Agent 仍在运行也排在前面。状态分组默认展开其行，每个分组按时间从新到旧排序，超过五行时折叠为**显示全部**；用户折叠的分组会保持折叠，选择操作不会将其重新展开；这些行不可拖拽，且在状态呈现下不显示排序选项，因为顺序由活动决定。临时的新会话空白行在发出第一条消息前停留在**需要输入**，因此在该视图中开始的新会话不会消失。

在工作区呈现下，视图选项把分组方式与每个记账各自的一份浏览器持久化 Session 顺序放在一起：**手动排序**和**最近更新**在此生效。进入最近更新时会执行一次完整的时间排序，后续 user prompt 或 steer 会将对应 Session 置顶一次；进入手动排序则保留所有当前位置并停用后续置顶。临时的 **New Session** 行在两种模式下都位于其分组最前；它的首个 prompt 从发送那一刻起就算作最近更新，因此在其他 Session 收到 prompt 之前它始终排在第一，即使该轮在另一台设备上运行，或在 Host 记录该 prompt 之前还要等待 pre-step 链。两种排序模式下的拖拽都会编辑当前顺序；真实 Workspace 在手动模式下的拖拽还会更新 Host Session 记账，而 Ungrouped 的顺序始终只保存在浏览器本地。折叠分组的拖拽边界按渲染行确定，并把来源行放在中间隐藏行之前，因此拖拽不会隐藏来源行。分组顺序同样跟随该模式：两种模式都把由插件托管的内置 Workspace（例如 **Runs**）放在最前。最近更新随后放置内置的 **Chats** Workspace，并按各自最新 Session 排序其余分组，因此刚添加的 Workspace 紧跟在 Chats 之下；手动排序则显示拖拽写入的既持久 Workspace 顺序。

### 搜索

折叠搜索是视图和添加操作旁的一枚区头按钮：激活后输入框会扩展并占据区头。非空白查询会以单一扁平结果列表替代任一浏览模式——不区分大小写的标题和 Workspace 子串匹配项会立即显示，经 250 ms 防抖的 Host 请求则会加入经过排序的当前对话内容匹配项及其摘要片段。每次新查询都会中止前一个请求；内容搜索被关闭时会引导用户前往设置，其他失败则报告搜索无法完成，两种情况都会保留元数据匹配项。列表最多显示 20 条结果。选择结果会清空并收起搜索、在匹配事件处打开 Session，并在当前浏览模式中将其行滚动到可见区域；工作区浏览还会按需展开所属 Workspace 和完整 Session 列表。

### 管理会话

Session 行不带操作菜单：重命名、分叉会话、移到回收站和归档会话位于对话的选项菜单（ui-conversation）中，该菜单通过 `requestSessionDialog` 请求的两个对话框由本浏览器持有。侧边栏“对话”链接通过 `requestWorkspaceChoice` 请求的对话框也由本浏览器持有：托管工作区之外的每个工作区按分组顺序各有一个链接，普通点击即在该工作区开始对话；只有内置工作区时对话立即开始。重命名对话框以 Session 的显示标题预填；确认未修改的标题是有意允许的——这会把当前自动标题钉住、不再被重新生成覆盖。标题仍在创建中的 Session——尚无持久化标题而会话正在工作——在标题落地前不提供重命名，因为没有可预填的名称，而一个名称已经在路上。归档不经确认对话框直接提交，归档集合回声落地后该行从所有分组界面消失；归档当前打开的 Session 会让它保持打开，在“取消归档”栏后只读。视图选项的“显示”部分可切换 Automations 等托管 Workspace（默认开启；关闭后在两种列表模式中隐藏其分组及其 Session），以及位于末尾、标题为“已归档的对话”的分组（默认关闭），按从新到旧列出所有已归档的 Session；其行以只读方式打开，位于“取消归档”栏后，该栏把 Session 恢复到其记录的 Workspace 位置。分叉在源会话最后一个已完成的回合处分叉，在客户端递增继承的持久化标题，然后打开子会话。Workspace 行的“移到回收站”与 Session 的“移到回收站”先打开一个确认框，说明该条目将移到“已删除的对话”，再通过 `workspace.trash` 与 `session.trash` 提交：该分组或行离开回收站以外的所有列表；带已发布应用的 Session 改为打开已发布应用对话框；移走当前打开的 Session 会在原处打开一个新会话。“显示”部分的“显示已删除”（默认关闭）会在末尾、“已归档的对话”之上加上标题为“已删除的对话”的分组：回收站中的 Workspace 以行列出，其菜单提供“恢复”与“永久删除”；回收站中的 Session 按最近移入在前列出，以只读方式打开，位于“恢复”栏后；分组行的菜单提供“清空回收站”，会先询问。对 Workspace 选择“永久删除”会打开说明保留边界的确认框；成功后移除该分组并归档其 Session。在对话的选项菜单中对 Session 选择“永久删除”会打开一个确认框，写明 Session 名称，并说明删除是永久的且会到达所有设备；Host 通过 `session.delete` 抹除 Session 期间对话框保持打开，删除当前 Session 会在原处打开一个新会话。

### 待处理交互

Session 行渲染运行时的实时 `pendingInteraction` 分类：审批显示**等待审批**，计划审阅显示**计划待审**，普通问题显示**等待回答**。每个待处理交互都使用一枚琥珀色警告点，优先级高于运行指示器。

文件会自动同步，因此 Workspace 行从不显示文件状态标记。行菜单在 Workspace 操作下方以菜单项字号的一行结束，显示文件在本设备上的状态：**正在同步文件**（首次下载的百分比位于右侧）、**正在安装 Git**、**正在等待连接**，或简短的失败原因，例如**无权访问该仓库**；磁盘空间不足只在“设置 → 同步 → 文件”中说明。等待 Git 的仓库会在每个窗口中打开一次**安装 Git？**对话框，**安装**会请 Host 安装 Git 并重试；**以后再说**会在菜单底部保留**安装 Git**项。

在链接到共享项目的工作区（`WorkspaceView.shared`）中，直接点按行上的新建会话链接会打开**新建对话**，让读者选择只有自己能看到、以 `private: true` 创建的**私人对话**，或项目成员共享的**共享对话**；链接的其他打开方式（例如在新标签页中打开）创建共享对话。在这样的工作区中，新建会话只复用本窗口以相同选择创建的空白对话，因为该工作区也列出其他成员的空白对话。

对话菜单的**分享对话…**请求 `share` 对话框，本浏览器将其作为标题为“分享对话”的“一起协作”对话框打开：邀请第一个人时调用 `projectOffer.shareChat`，它把对话以新的 id 移入对话自己的项目，浏览器随后打开该 id。会话列表标记为 `shared` 的对话属于某个项目，没有**移动到工作区**的目标。“一起协作”对话框先列出项目成员，每人带有读者角色允许的角色（所有者、管理员或成员）和移除操作：所有者和管理员管理管理员和成员，没有人能管理所有者，然后是所有者和管理员可见的待处理邀请，读者角色可管理所邀角色时每条带有**取消邀请**，最后是邀请输入框；移除成员或离开前会先询问，并说明此人发送的消息会保留。浏览器会预先读取每个共享工作区的项目，并为每个工作区和对话保留最近一次的结果，因此对话框打开时就显示最终的行，并在显示期间再次读取项目；首次打开会等读取完成后再显示。角色控件是不带胶囊背景的文字。工作区尚未共享且其中有读者的对话时，对话框在**同时分享这个项目中已有的对话**下列出这些对话（已归档和回收站中的除外），初始均未勾选，与发送副本列出对话记录的方式相同：标题的复选框可全选或全部取消，列表超过约六行时滚动。第一次邀请也会把勾选的对话以新的 id 原地变为项目的对话，打开着的对话保持打开。有其他成员的共享工作区的所有者会在其菜单中看到**转让**，其对话框选择接手项目的成员，而不是要求输入地址。

### 活动 Schedule 标识

按工作区与按状态分组的 Session 行以及搜索结果会在 `SessionSummary.projectionValues.schedule` 为非空数组时显示一枚轮廓闹钟。标识位于标题之后；普通行的更新时间仍位于标识之后，搜索结果则没有更新时间。它不是按钮，没有独立 pointer 行为或 Tab stop，点击所在区域仍会打开整行。本地化 tooltip 与同义读屏标签均为**有活动定时任务**。

对于 cold Session，该值有意采用尽力而为语义。身份匹配且可用的 projection-cache 行可以在不打开 Session 的情况下预热闹钟；cache 缺失或陈旧可能造成短暂漏显或残留。标识只表示当前列表值包含尚未 dispatch 或 delete 的 Schedule 记录，不表示 Schedule runtime 当前 live 或能够唤醒该 Session。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包是一条组合：两个目标 slot 都由其他插件声明，因此 `apply` 使用 `slots.inject()` 在各自的声明生命周期内完成注册，并在目标 slot 的声明恢复后重新注册。

### 目录流子 slot

每个注册各自声明一个**目录流子 slot**（`single` kind：`conversation.hero.workspace.directoryFlow`／`sidebar.header.action.directoryFlow`），由组合的选择器包 client half 填入其选取交互——`-native` 后端的无渲染 OS 选择器驱动，`-browse` 组合下则是应用内浏览对话框。平铺显示的**添加工作区…** 操作仅在当前界面的 slot 被占用时渲染；slot 为空意味着该组合没有目录选择能力。本包持有触发与接纳：占用方通过 slot 的属主交互约定（`open`/`busy`/`onPicked`/`onCancel`/`onError`）每次打开上报一个所选路径，owner 通过对象层接纳它，并等待 Workspace 列表投影刷新后才选中已提交的 Workspace。

### 视图状态

Workspace 列表基线就绪后，浏览器持久化的展开状态与 Session 顺序记录只保留当前 Workspace id、Ungrouped、已归档与三个状态分组。真实 Workspace 从 `WorkspaceView.sessionIds` 初始化，Ungrouped 则从最近更新时间顺序初始化。共享侧边栏投影会隐藏持久化 Session 摘要中带有 `origin: 'subagent'` 的行；每个可见普通行都会在经不间断的 subagent 谱系可达的任一后代运行时继承蓝色活动指示器。会话自身运行中的后台任务同样持有该进行中标记：任务会比启动它的轮次活得更久，因此 Agent 处于轮次之间的行会报告它仍在运行的任务，而不是读作空闲，只有任务结算后才把该位置交还给已完成提醒。同一份纯派生还会为工作区分组、状态分组与搜索节点读取列表 projection value 中的 Schedule key；本包只使用纯类型依赖 `@aeven/schedule/client`，不会导入 Schedule runtime。

### 悬浮卡片

Workspace 与 Session 悬浮卡片会复制对应行被截断的值：激活 Workspace 卡片会写入其完整目录路径，激活非空白 Session 卡片则会写入其完整显示标题。临时的空白「新会话」卡片保持只读，因为其本地化标签是占位文案，并非会话内容。

### 初始外壳数据

`uiWorkspace.whenInitialDataReady()` 会在第一份 Workspace 与 Session 列表到达且所选 Session 的第一页历史稳定后结束。Web boot kernel 用这次等待让静态预加载页挡住第一份侧边栏与会话载荷。后续导航不会重复该等待。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖侧边栏宿主、主视觉区界面与选取后端。

- [ui-sidebar](../ui-sidebar/README.zh.md)——承载 `sidebar.workspaces` 子 slot 的侧边栏外壳。
- [ui-conversation](../ui-conversation/README.zh.md)——承载 Session Intent 主视觉区选择器子 slot 的聊天界面。
- [directory-picker-native](../../host/directory-picker-native/README.zh.md)——填充目录流子 slot 的 OS 选择器后端。
- [Workspace Controller](../../api/workspace-controller/README.zh.md)——负责 Workspace 与排序的 Host 变更和框架无关 Client 投影。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义搜索深度、归档界面与选取载体；它们是当前包约束。

- **没有模糊内容搜索或事件深链接**：内容后端采用字面 token/短语匹配，选择结果会打开 Session，而不是匹配的事件。
- **待处理的用户交互不会聚合到折叠的分组上**：折叠分组内正在等待的行不会点亮分组头指示，只有展开该分组后才可见。
- **原生文件夹选择依赖本地 Host 载体**：在 `-native` 组合下，进程内部署或远程浏览器部署无法打开本地操作系统对话框；可远程的选取是 `-browse` 组合的应用内流程。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。这是纯消费插件，只注册展示组件和 locale dictionary；inject face 是无状态 RPC wrapper 加 create-and-open 调用，不发出事件或持有跨插件可变状态。
