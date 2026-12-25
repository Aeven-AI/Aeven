---
description: "会话工作目录与工作区根作为被记录的能力：头部 cwd 被可重放的 session/cwd 变更覆盖，并由每个文件、搜索、shell 与沙箱消费方解析为本设备为该工作区做的绑定。"
kind: "package-reference"
---

# @aeven/working-directory

[English](README.md) | 中文

会话的工作目录作为一个被记录的能力。每个解析相对路径的工具都向该服务询问，而不是读取会话头部。

## 概述

`@aeven/working-directory` 为整个 harness 回答两个问题：这个会话现在在哪个目录里工作，以及它可以写入哪个工作区？会话在记录于不可变头部元数据的目录中创建，但工作会移动——进入子目录、新的检出、worktree——因此服务把最后记录的 `session/cwd` 折叠到该头部之上，并相对于结果解析相对路径。文件、搜索、shell 与 LSP 工具向它询问工作目录，沙箱策略向它询问工作区根，`@aeven/tool-working-directory` 把目录暴露给模型。凡是会话目录必须变化、并且要在恢复、fork 与重放之后仍然成立的地方，都使用它。

这些记录的路径指向写入它的那台设备上的目录。同步账户的会话会到达其他设备，其中的路径可能并不存在，也可能指向拼写相同的无关目录，因此服务改为对照本地工作区注册表解析：可移植的事实是共享的工作区身份，目录只是本设备为它做的绑定（[决定](../../../.agents/notes/implemented/architecture/2026-10-29-synced-session-directory-is-the-local-binding.zh.md)）。

## 目录

- [约定](#contract)
- [操作](#operations)
- [消费方](#consumers)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="contract"></a>
## 约定

会话在某个目录中创建，而该创建路径是不可变的头部元数据（`SessionHeader.cwd`）。工作会移动：进入子目录、进入新的检出、进入 worktree。因此生效的目录是

```
recorded = last logged session/cwd ?? session.header.cwd        // written where the session ran
service.local(session) = local binding for the session's workspace, when this device has one
```

`session/cwd` 携带绝对目录，会话移入另一个工作区时还携带其 `root`。它只进日志、非 surface，每个字段按最后一条重放，因此恢复与 fork 都会还原日志记录的内容。切换到子目录不改变根，因此永远不会缩小会话可写的范围。

解析读取两个事实：记录下来的目录与其根，以及 `ctx.workspaceRegistry.placeSession(sessionId)` 说出的会话在本机所处的位置。由本设备写入的会话保留其记录的目录，因为那正是它的工作所在：子目录、检出或 worktree。从另一台设备复制过来的会话，在本机为其工作区所做的绑定中行动，因为记录的路径属于写入它的机器。工作区到达本设备但没有目录、或尚未到达的会话，解析不出目录，并会说明原因；记录路径绝不会顶替缺失的绑定。完全没有记录目录的会话（没有工作区的对话）在这里也没有目录，`of()` 返回 `undefined` 而不是凭空造一个。

当本设备写入的会话在其账户的任何工作区和账户文件夹都不包含的文件夹中工作时，在 `change` 之后、该会话被加载时，或其文件的读取方通过 `observed` 解析其目录时，以及其他插件通过 `adoptFolder` 指明文件夹时（如 Created 列表对会话创建的应用所做的），本服务会为其账户登记一个隐藏工作区（任何工作区列表都不显示它）：从工作目录向上、最近的含有 `package.json` 或 `.git` 的文件夹，否则就是工作目录本身，使工作区同步把在那里产生的文件带到账户的其他设备。会话仍留在它所归属的工作区中。主目录及其上级文件夹、文件系统根、系统临时文件夹、包含某个工作区或账户文件夹的文件夹不会被登记，设置了 `folders: false` 的 Host 上也不会登记。

Chats 等虚拟工作区没有文件夹绑定。由本设备写入的聊天使用其记录的目录；导入的聊天使用本进程明确进入的目录，否则拒绝使用来自其他设备的记录路径。

服务多个账户的 Host 设置 `folders: false`，因此会话绝不会在其他设备记录的文件夹中操作。服务以 `folders` 公布该设置；在这样的 Host 上，`session.create` 拒绝调用方指定的 `cwd`，因为该目录会成为会话的工作区。同时设置 `managedRoot` 时，Host 为每个账户的会话提供一个由它自己创建的文件夹：归入文件夹工作区的会话为 `<managedRoot>/<owner>/.aeven-projects/<workspace id>`，文件同步不携带它，因为该工作区的文件经由工作区传输；否则为 `<managedRoot>/<owner>/chats`。有自己文件夹的 Host 给未记录目录、或位于没有文件夹的工作区（如 Chats）中的会话，使用 `working-directory/account-folder` 监听者给出的账户文件夹下的 `chats`；每台设备都用自己的 id 命名这类工作区，因此它们共用这一个 `chats` 文件夹；桌面的 [Aeven 文件夹](../../sync/aeven-folder-sync/README.zh.md)会回答它，因此这类聊天制作的文件会传到账户的其他设备，而另一台设备运行的对话也会在文件同步带到本机的副本中解析其相对路径。没有回答时，会话照旧不记录目录。在没有自己文件夹的 Host 上，一旦工作区同步在那里绑定了文件夹工作区，其会话就在该目录中工作，而不是在其外部的已记录目录中（例如工作区到达之前记录的占位目录），也不再没有目录。没有所有者，或所有者、工作区 id 不是普通路径分量的会话不获得文件夹。

当 `session-persistence/erased` 宣告某个会话被抹除时，服务会移除该会话在本机账户 `chats` 文件夹中创建的文件，再移除因此变空的目录。被创建的文件来自日志的 `turnDeliverables` 折叠，包括文件工具写入和声明的命令输出，也包括被回退丢弃的轮次。相对路径按记录的目录解析；没有记录目录、且未归档或位于没有文件夹的工作区中的会话，则按 `chats` 文件夹解析。只有父目录解析到 `chats` 内部的普通文件和链接会被移除；会话只编辑过的文件、工作区的文件以及 `chats` 之外的所有路径都会保留。另一台设备记录的路径在本机不指向任何文件，由文件同步传递那台设备自己的移除。`working-directory/erased-folders` 的监听者给出整个移除的文件夹，例如带有依赖包和构建产物的应用项目文件夹，路径相对于会话的工作区根；只有解析到 `chats` 内部、不是 `chats` 本身、且日志记录该会话在其中产出过文件的文件夹才会被移除。

`workingDirectory` 投影单元为客户端折叠同一批事件。其值还列出 `session/cwd` 事件记录过的每个工作区根（`roots`），运行过该会话的每台设备各一个，因此 Host 可以在自己的根下找到其中任一设备写下的路径。当本机目录生效时，服务在每次请求前添加一行运行时上下文：`Current working directory: "<path>". Relative paths in file, search, and shell calls resolve against it.`；该目录已不存在时则改为说明这一点的一行。本机无法承担该会话的工作区时，该行会说明这一点，并请模型自己选定一个文件夹，而不是猜测。

<a id="operations"></a>
## 操作

- `local(session)` —— 本机目录与根；本机没有该会话工作区的文件夹时返回 `{ state: 'unresolved', reason }`（`workspace-unbound`、`workspace-not-here`），会话没有记录目录时返回 `{ state: 'absent' }`。不访问文件系统。
- `observed(header, projection)` —— 对本进程未持有 Session 对象的会话（空闲或副本），依据其存储的头与折叠的 `workingDirectory` 投影，给出与 `local` 相同的结果。
- `of(session)` / `rootOf(session)` —— 本机目录与工作区根，或 `undefined`；读 `local()` 可区分拒绝与会话本身没有记录。
- `resolve(session, path)` —— 绝对路径做规范化；相对路径相对于本机目录解析。工作区在本机没有文件夹的会话会抛出 `WorkingDirectoryUnavailableError`，而不是相对于进程目录解析。不访问文件系统。
- `change(session, target)` —— 解析、要求目标存在且是目录、追加 `session/cwd`、返回绝对路径。空目标、缺失路径或普通文件会抛错，错误信息点出该路径。目标已在生效状态时不追加任何事件。
- `enter(session, target)` —— 与 `change` 相同，并且该目录同时成为工作区根。`enterVerified(session, path)` 在子级创建窗口内，对调用方刚创建的目录同步地做同样的事。
- `inherit(child, parent)` —— 把父级记录的目录与根复制到子级日志上，使委派的子级从父级所在的位置开始。通过本机绑定工作的父级不记录任何内容：子级自己的头部已指向本机的目录，复制父级记录的路径只会把另一台机器的拼写带进子级的同步日志。

<a id="consumers"></a>
## 消费方

消费方调用两个导出辅助函数之一，而绝不直接读取头部：

- `sessionDirectory(ctx, session)` —— 文件、搜索、shell、LSP、媒体、终端、钩子或 subagent 调用所在的目录。
- `sessionWorkspaceRoot(ctx, session)` —— 限制写入的工作区根，由 `@aeven/sandbox-policy`、工作区文件浏览器与 `@` 文件引用使用。
- `observedSessionDirectory(ctx, header, logged)` —— 对本进程未持有 Session 对象的已存储会话（空闲会话或同步副本）给出相同的答案，依据其头信息与折叠后的投影；由工作区文件浏览器与桌面终端使用。

两者都会在会话的工作区没有本地文件夹时抛出 `WorkingDirectoryUnavailableError`，且只在本插件根本没有被组合时回退到头部：这种组合没有工作区注册表，因此也没有同步会话。shell 工具（`tool-bash`、`tool-bash-persistent`、`tool-pwsh`、`tool-pwsh-persistent`）、文件工具（`tool-fs`）、`glob`/`grep`（`tool-fs-search`）、`tool-lsp`、`tool-media`、`bash-edit-guard`、终端面板、工作区文件浏览器、项目指令发现、项目上下文、钩子与 Codex subagent 提供方都通过它们解析目录。在另一个目录中启动的持久 shell 会在下一条命令时重启。

本包还导出 `workingDirectoryProjectionDefinition`，即投影单元本身：在磁盘上保存折叠值的使用方（例如工作区文件浏览器的 `placesFile`）依据其 `stateVersion` 与 `wire.viewSchema` 校验这些值。

`@aeven/tool-working-directory` 把同一能力以 `working_directory` 暴露给模型；`@aeven/worktrees` 用 `enter()` 移动会话，`@aeven/subagent` 用 `inherit()` 安置子级。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **重新链接的工作区按锚点转换记录路径。** 工作区的文件夹移动且工作区被重新链接后，记录在旧目录下的会话会解析到新目录中的同一位置；不在任何锚点之内的记录目录按原样使用，因此本机从未得知的移动仍会解析到陈旧的路径。
- **复制的会话在其工作区根处运行。** 把会话在工作区内的具体位置记录为工作区相对路径尚未实现，因此从另一台设备复制来的会话在本机绑定本身中行动，而不是它上次使用的子目录。
- **本机迁移不可移植。** worktree，或会话在其工作区之外进入的目录，属于本机自身；这一移动对复制的会话存在于本进程，对由本设备写入的会话则存在于日志。
- **身份读取仍留在头部。** 会话分组、会话引用排序、ACP 会话元数据、程序性记忆范围，以及工作区注册表自身的 cwd 校验，比较的是记录的目录而不是在其中行动，因此它们刻意继续读取 `session.header.cwd`。
- **被抹除的聊天文件通过日志查找。** 命令写入但未声明为输出的文件不会被记录，因此其会话被抹除后它仍留在 `chats` 中；没有记录目录的会话在抹除被宣告时读取其归属，因此工作区注册表先遗忘的会话会被当作 `chats` 会话。
- 没有目录栈：`change` 是一个最后写入者胜的单一值，离开目录的模型通过指出上一个路径返回。
- `change` 校验目标存在，但不把它限制在沙箱根内。受限组合必须在拥有限制的策略中拒绝根外目标。

<a id="dev-note"></a>
## 开发备注

不发布 invariant 配套文件，因为它唯一拥有的关系——投影与 `of()` 一致——在单元规格里对真实会话日志进行观察，不存在可能与之偏离的独立观察。

`of()` 返回 `undefined`，而不是回退到进程目录，因此没有 `cwd` 创建的会话是明确未定的，而不是悄悄继承宿主恰好启动的位置。`resolve()` 对同一情形同样拒绝，而不是相对于进程目录解析相对路径。

消费方使用 `ctx.get('workingDirectory')` 而非声明的注入，因为该插件在组合中是可选的：没有它的 profile 保持头部行为，而不是加载失败。
