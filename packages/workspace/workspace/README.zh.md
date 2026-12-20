---
description: "面向选择、挂载或排查持久 workspace 记录与会话头校验成员资格的宿主的 Workspace 实体注册表（ctx.workspaceRegistry）说明。"
kind: "package-reference"
---

# @aeven/workspace

[English](README.md) | 中文

## 概述

`avn-workspace` 为宿主提供一组持久 workspace：命名用户目录，每个目录带有在其中运行的会话，并在重启之间保持稳定顺序。借助它，UI 可以显示项目侧边栏、把会话附加到正确的项目、把会话从分组中隐藏而不丢失它，以及移除项目——移除绝不会删除文件夹或会话历史，这些会话会被归档。在需要持久项目分组的 GUI 或宿主组合中使用它；headless 与最小运行可以完全省略它。此包只面向宿主侧：模型、工具与 agent loop 永远不会看到它，因此不会增加任何 token、提示词或请求上下文。它需要会话存储与持久化后端一并挂载；设置只需几行组合配置。

`shared-projects.ts` 命名把账户的工作区与共享项目联系起来的同步文档：账户的 `workspace/shared-projects` 把工作区 id 映射到其项目 id，以及设备加入项目后的同步作用域；项目的 `project/members` 把每个成员账户映射到其角色；项目的 `file-sync/peers` 把每个成员设备的文件同步对等 id 映射到其成员账户。`@aeven/host-project-offer` 写入它们，`@aeven/workspace-file-sync` 读取它们。在服务多个账户的 Host 上，`placeManagedProject` 创建项目唯一的文件夹 `<managedRoot>/.projects/<项目 id>`，开头的点使它与账户文件夹区分开。

workspace 目录中有一个命名该 workspace 的 `.aeven-workspace` 标记（`writeMarker`），因此 `markedDirectory` 能识别本设备已有的副本。`registerConflicts` 让文件同步 Consumer 通过 `conflicts` 和 `resolveConflict` 列出并解决冲突版本，后者以另一个版本的文件（`copy`）指明冲突。`onBatteryPower` 和 `byRecentUse` 让 Consumer 在使用电池时推迟大型首次下载，并优先获取最近更改的 workspace。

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

使用此包为产品提供项目列表：用户工作的命名目录、每个目录中运行的会话、稳定顺序，以及在不丢失会话的前提下将其隐藏的能力。每项操作背后的 API 约定放在实现章节中。

### 何时使用

当产品展示持久 workspace 界面——侧边栏、会话分组或需要命名并排序目录的自动化——时使用它。它对模型不可见，因此不增加任何 token 或请求成本。没有分组界面时跳过它；harness 中没有其他包需要它。

### 设置

此包本身不声明任何配置；它需要会话存储、会话持久化后端，以及保存其记录的存储行。最小组合如下：

```yaml
- name: '@aeven/session'
- name: '@aeven/session-persistence-jsonl'
- name: '@aeven/storage'
- name: '@aeven/storage-json'
- name: '@aeven/storage-domain'
  config:
    backend: json
- name: '@aeven/workspace'
```

挂载这些行之后，创建项目会立即出现在列表中并在重启后保留；首次启动还会按会话运行的目录对既有会话分组。如果缺少某个必需依赖，workspace 功能会一直不可用，直到它被挂载。

### 创建与排序项目

从任何存在且完整限定的目录创建项目：`C:\` 等文件系统根目录和普通目录都有效。相对路径、`C:work` 等 Windows 盘符相对路径、不存在的路径和文件都会被拒绝，且不会创建项目；为已有项目的目录再次创建会原样返回现有项目。新项目落在内置 Chats workspace 的正下方，后者占据列表首位并拒绝任何移动、重命名与删除；其下的项目保持各自顺序。你可以随时重命名项目，并把它移动到首位以下的任意位置：

```text
// Host consumer code, after the composition above is loaded:
const project = await ctx.workspaceRegistry.create('/path/to/dir', 'My Project')
await project.setTitle('Renamed')
ctx.workspaceRegistry.list() // Chats first, then the project
```

插件可以通过 `ctx.workspaceRegistry.builtIn(key, title)` 声明自己的内置 workspace。它与 Chats 一样没有目录，所有账户都能看到，并拒绝任何移动、重命名与删除；该键在重启后绑定到同一条注册记录，新建的内置 workspace 落在 Chats 正下方。`@aeven/automations` 以这种方式声明 Automations workspace。

`ctx.workspaceRegistry.createVirtual(title, owner)` 以标题创建一个没有目录的项目。在服务多个账户的 Host 上，`managedRoot` 为账户拥有的每个项目提供一个文件夹：以标题创建的项目、从其他设备收到的无文件夹项目，以及此前保留下来的无文件夹项目，都会绑定到 `<managedRoot>/<owner>/.aeven-projects/<workspace id>`，因此每个项目都提供文件夹项目所提供的功能。此类项目在获得文件夹之前列出的会话没有记录目录，它们仍留在项目中，并在其文件夹中工作。

`ctx.workspaceRegistry.createHidden(path, owner)` 登记一个目录，只为让其文件在账户的各设备之间传递：该 workspace 与其他 workspace 一样同步和读取，其 `hidden` 为 `true`，任何 workspace 列表都不显示它。账户文档把它保存在 `records` 旁的 `hidden` 映射中，隐藏 workspace 出现之前的构建从不读取该映射。在任一设备上对其目录调用 `create` 会使它被列出。`create` 和 `createHidden` 的最后一个参数 `prepare(id)` 在任何读取者看到该 workspace 之前以其 id 运行；它被拒绝时不会创建 workspace。

### 将会话归入项目

会话加入它运行目录所在的项目：在项目目录中创建会话，它就会出现在该项目下，新到旧排列。一个会话只能属于一个项目。目录无法校验的会话——没有记录目录，或目录被移动、删除——无法加入，保持 Ungrouped。

### 隐藏会话与移除项目

当会话不应再出现在分组中时隐藏它：它会从可见列表中消失，但其会话、历史与在项目中的位置都保持不变。项目不再需要时移除它：它离开列表，而其文件夹、文件与会话历史绝不受影响——这些会话会被归档。之后再次添加同一目录会从空项目开始，不会带回旧会话。

用户删除会话或项目时，把它移到回收站：`trashSession(id)` 与 `trashWorkspace(id)` 让它离开回收站以外的所有列表，而其历史、文件夹与位置保持不变；`restoreSession(id)` 与 `restoreWorkspace(id)` 把它放回。经过 `trashDays`（默认 14 天）后，注册表会像 `delete(id)` 那样删除回收站中的项目，并通过 `workspace/trash-expired` 宣告回收站中的会话，由其消费方抹除；检查在启动时以及每隔 `trashSweepMs` 运行一次。启用同步的账户的项目要等到本设备已连接并同步到最新后才处理，因为另一台设备可能已在此期间恢复了其中一项。在账户文档无法打开期间所做的移入回收站、恢复、归档更改或移除，会在文档打开时以其发生时间发布。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释此功能背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **每个规范路径一条记录。** `fs.realpath` 是唯一的一套唯一性规范：路径以规范化形式存储，因此指向已被拥有目录的符号链接会与之冲突，唯一性即规范路径的字符串相等。
- **成员资格是所有权加实时 cwd 事实。** 记录的 `sessionIds` 顺序是所有权真源；启动时的头部索引校验它，`sessionIds` 在读取时过滤，下一次变更持久剪除。
- **仅读取头部。** 引导与 attach 校验只读取 `SessionHeader` 字段；事件正文绝不加载。
- **两次写入的变更带显式标记。** 创建与删除在记录/顺序对可能分叉之前先持久化 `pendingMutation` 标记，因此启动只补全被中断的操作，未标记的分叉作为损坏明确报错。
- **串行化写入。** 注册表操作跑在同一条操作链上；实体变更通过领域写链上的 `table.update` 执行，盖上 `updatedAt` 并在其链槽决定成员资格。

### API 行为

该 API 是一个由两个所有者构成的小家族：`WorkspaceRegistry` 负责创建、排序与删除项目并管理其会话记账；`Workspace` 实体暴露显示标题、目录状态与会话投影。`placeSession(sessionId)` 回答一个会话在*本机*所处的位置：记账它的 workspace、它正在等待的共享 workspace 名称，或什么都没有；`replicated(sessionId)` 说明它的日志是否来自另一台设备；`@aeven/working-directory` 读取这两者，从 workspace 绑定解析本地执行目录，而不是使用会话头部在别处记录的路径。各方法的精确约定在代码中，而非本 README——参见 [src/index.ts](src/index.ts) 与 [src/entity.ts](src/entity.ts)。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`WorkspaceRegistry` 服务、头部索引、引导、操作串行化 |
| [`src/entity.ts`](src/entity.ts) | 包私有 `Workspace` 实现及其唯一的 `mutate` 写入路径 |
| [`src/spec.ts`](src/spec.ts) | 领域声明：记录 schema、注册表状态、`defineDomain` 规范 |
| [`src/types.ts`](src/types.ts) | 公开 `Workspace` 接口与 `WorkspaceId` 品牌 |
| [`src/paths.ts`](src/paths.ts) | `realpath` 唯一性规范 |
| [`src/invariant.ts`](src/invariant.ts) | 不变式伴生插件：实体缓存镜像持久表 |

### 持久形态

注册表打开 `workspace` 领域（版本 2）：一张以 `WorkspaceId` 为键的 `workspaces` 表，加上一个持有 `workspaceIds`（权威显示顺序）、`archivedSessionIds`、`trashedSessions`（每个回收站会话移入的时间）与可选 `pendingMutation` 标记的全局状态。回收站中的 workspace 在自己的记录上记下 `trashedAt`。在 `archivedSessionIds` 或 `trashedSessions` 存在之前写入的记录会通过 schema 默认值解析为空集合。

该领域使用 `per-record` 布局，因此一次写入只重写它改动的那条记录。在此前的整单元布局下，每次写入都会重新发布写入进程的整个内存快照，因此共用一个 home 的两个 harness 进程会互相覆盖对方的 workspace 与归档集合。已存在的 `workspace.json` 会在首次打开时初始化 `per-record` 目录树（含全局值），并原样留在原处。

共用一个 home 的两个进程会收敛：各自通过领域层的[跨进程一致性](../../../.agents/notes/implemented/architecture/2026-09-16-cross-process-domain-coherence.zh.md)观察到对方的记录与全局写入。收敛是最终一致的，而非事务性的，因此对显示顺序或归档集合——两者都存放在单一的 `global.json` 中——的同时编辑，仍按最后写入者胜出裁决。

当账户同步为该账户服务时，该账户的 workspace 也会通过同步文档 `workspaces` 在其各设备之间传递：每个 workspace 的标题与时间戳，以及该账户的显示顺序。目录路径留在打开它的设备上，因此另一台设备收到的 workspace 不会带路径，而以 `remote` 形式列出，直到本机为其登记一个目录才可打开。每台设备还在该文档 `directories` 映射中自己的键下，声明它存放每个文件夹 workspace 的目录；`locateRecordedPath(owner, path)` 把任一设备记录的路径读作其在该设备上的目录包含此路径的 workspace 以及其内的各段，`wantFiles(id, signal)` 则通过 `workspace/files-wanted` 向同步 workspace 文件的消费方请求该 workspace。注册表只把收到的 workspace 记为列出它的文档所属账户，跳过字段无法读取的条目，并以创建所用的同一挂起标记写入每个新条目，因此在两次写入之间停止后注册表仍能启动。会话账本与归档集合留在本机，因为会话正文存在于实际运行之处；只有本机持有的行会与账户的行并列保留位置。删除会移除记录，但不会改动任何目录或会话日志。若在彼此不相通的设备上分别写入了标题与删除，或两个标题，则以较晚者为准；在一台设备上删除之后又在另一台设备上改名的项目会重新列出。在本机归档而账户没有标记的会话，要等账户的历史到达之后才会被标记，因此另一台设备取消归档的会话保持未归档。回收站也在同一文档中传递：每个会话与每个 workspace 最近一次移入回收站或恢复，在所有设备上胜出。

对注册表的每次已提交变更（包括从另一台设备收到的变更）都会发出 `workspace/changed`，因此像 `@aeven/workspace-file-sync` 这样的消费方无需轮询，即可对新建、绑定、重命名或删除的 workspace 作出反应。`workspace/session-files-missing` 是一个串行事件，消费方在使用某个对话的文件之前等待它：它应答最新文件尚未到达本机的那台设备；文件到齐后不应答任何内容。

文件同步消费方对从另一台设备到达的 workspace 文件使用同一套放置规则。`locationHint` 记录相对于主目录的目录，`hintedDirectory` 把提示还原为本机目录，并拒绝会离开主目录的提示。`placeWorkspace` 在提示所指目录空闲时创建该目录，否则在根目录下使用标题，名称被占用时加编号；空闲指不存在或为空。`fitsDisk` 按设有大小上限的磁盘剩余比例检查一次下载。

注册表还保存每个 workspace 在本设备上的文件状态，该状态从不持久化或同步：首次下载期间带可选进度比例的 `syncing`、`installing`、`waiting`、`git-needed`，或带原因（`access`、`network`、`disk`、`folder`、`git-install`、`unknown`）的 `failed`。文件同步消费方通过 `WorkspaceFileStatusReport` 上报状态；当 workspace 离开某个消费方或该消费方停止时，它会撤回该消费方上报的状态。状态变化时 `setFileStatus` 发出 `workspace/files`；没有状态表示文件已在本机且是最新的。用户要求立即获取某个 workspace 的文件（例如同意安装 Git）时，`requestFiles` 发出 `workspace/files-requested`。当本设备上的读取方（例如跟随某会话的客户端的文件资源管理器）需要该会话的工作区文件时，`wantSessionFiles` 发出并行事件 `workspace/session-files-wanted`；文件同步 Consumer 会像为本机轮次那样带来这些文件，调用在它们完成或读取方的信号中止后结束。`fitsDisk` 只按设有上限的磁盘剩余比例检查下载，不限制下载本身的大小。

同一条规则也适用于会话：同步会话的 `SessionHeader.cwd` 与其记录的 `session/cwd` 事件指向写入它们的设备上的目录，因此在这里都不是本机路径。需要目录的消费方会向 `placeSession` 询问会话所在的 workspace，并在*本机*的绑定中行动（[决定](../../../.agents/notes/implemented/architecture/2026-10-29-synced-session-directory-is-the-local-binding.zh.md)）。

### 生命周期

启动时，注册表打开领域、若存在标记则补全被标记的变更、校验已存状态——同一账户两次认领同一目录、重复会话账本与顺序漂移都会明确报错——并在尚未初始化时先凭持久化头部引导历史、最后写入已初始化标记，因此被中断的引导可以安全恢复。全新空注册表一旦初始化即为真，绝不会再次引导。

### 失败与恢复

创建或删除的第二次写入失败时，缓存与先前顺序会回滚；当操作与回滚都失败时，持久标记仍指明被中断的操作，下一次启动会补全或回滚它。已提交的删除即使标记清理失败仍报告成功，下一次启动会幂等地清除该标记。

### 不变式

`workspace-invariant` 伴生插件注册归属关系：`workspaces` 表的每个持久 `domain/changed` 都必须指向实体缓存已持有的记录——只有在注册表从缓存移除实体之后删除才有效，因此绕过注册表的写入路径会触发不变式失败。它还会把每条写入的文件夹记录的目录与同一账户的其他工作区比对（`directoryClaim`），这与启动校验采用的规则相同，因此会让下次启动失败的写入在写入时就失败。目录在每个账户内唯一，而不是在整个 Host 内唯一：在同时服务所有成员的 Host 上，共享项目每个成员的工作区都指向项目的同一个文件夹，启动时每个工作区只重新收纳自己账户的会话。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当本包的视角不够用时阅读以下页面：子系统参考是权威的功能约定，Agent Note 记录了项目为何从会话历史起步、以及移除为何是非破坏性的。

- [Workspace 子系统](../../../docs/subsystems/workspace.zh.md)——项目及其会话的功能约定，以及 workspace 服务的生成 API。
- [Workspace 包映射](../README.zh.md)——本组唯一的包及其仓库位置。
- [领域 KV 存储 Agent Note](../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.zh.md)——为什么项目记录使用领域数据形式。
- [Workspace UI 产品流 Agent Note](../../../.agents/notes/implemented/feature/2026-07-25-workspace-ui-product-flow.zh.md)——首次启动如何从会话历史构建项目，以及 GUI 如何排序。
- [删除 Workspace 注册记录决策](../../../.agents/notes/implemented/feature/2026-07-27-workspace-registration-deletion.zh.md)——为什么移除项目绝不会删除其文件夹或会话。

-----

<a id="model-experience"></a>
## 模型体验

### Workspace 记录与会话账本

#### 模型看到什么

没有。`ctx.workspaceRegistry` 只向宿主侧消费方提供 workspace 记录：此包不注册工具、不注入提示词、不写入会话事件，因此没有请求字段会携带此包数据。

#### Token 影响

每个请求的直接 token 为零。

#### KV Cache 影响

与实时请求无关：此包绝不触及请求前缀，因此不会使提供方缓存复用失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明项目列表何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是任务积压。

- **移除绝不删除数据**——无论通过 `delete(id)` 还是在回收站期满后移除项目，都会保留其文件夹、文件与会话历史；这些会话会被归档，但只要本机另一位成员的 workspace 仍关联该共享项目，其项目对话就不归档；一个会话同一时间只属于一个 workspace，把它放入第二个会抛出 `WorkspaceSessionHeldError`；文件夹移除尚未提供，会话删除则是独立的 `session.delete` 抹除，注册表在 `session-persistence/erased` 时忘记该会话（参见[决策记录](../../../.agents/notes/implemented/feature/2026-07-27-workspace-registration-deletion.zh.md)）。
- **收到的 workspace 需要本机绑定目录才能打开**——从另一台设备到达的 workspace 在本机没有路径，因此会以 `remote` 列出，直到存在路径绑定为止。
- **移动后的目录会重新链接，而不是重新归档**——再次选择 workspace 的文件夹（行菜单中的「链接 workspace」）会把它指向新目录，并把旧目录记录为锚点，因此记录在那里的会话仍然保持关联；该 workspace 只在本机保留这两种拼写。
- **只有带记录目录的会话才能加入**——只有记录中带有可解析为项目路径的目录的会话才属于项目；没有目录的会话保持 Ungrouped，来自其他目录的会话无法移入。
- **外部变更延迟可见**——如果另一进程删除或损坏目录，项目只能在下次刷新或重启后反映出来。
- **归档是单向的**——被隐藏的会话保留其历史与位置，但目前没有取消归档操作；归档集合是持久的显示过滤器。
- **重新添加目录从空开始**——移除后再次添加同一目录会创建空会话列表的新项目；旧会话不会自动回来。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放问题与尚未决定的探索方向。它明确不具权威性——已交付的行为、限制与既定理由以上文、包代码和相关 Agent Note 为准。

#### 开放：`create(path, title?)` 的 title 参数

网关的按名称创建分支移除后，`title` 参数已无生产调用方；代码中的 TODO 提议把该参数与其 `@param` 子句一并移除（参见[笔记](../../../.agents/notes/implemented/simplification/2026-07-31-one-route-to-add-a-workspace.zh.md)）。

</details>
