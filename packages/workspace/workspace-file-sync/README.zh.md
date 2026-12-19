---
description: "工作区的文件同步 Consumer：文件夹工作区随账户同步到其他设备。"
kind: "package-reference"
---

# @aeven/workspace-file-sync

[English](README.md) | 中文

## 概述

在账户某台设备上打开的文件夹工作区，会作为一个 `ctx.fileSync` 文件夹与账户的其他设备同步。每台设备在账户的 `file-sync/peers` 文档中发布自己的文件传输对等 id，并只与 `ctx.sync` 列出且对等 id 已知的设备共享文件夹。每个文件夹工作区的文件夹 id、大小和位置提示（其目录相对于主目录的路径）通过 `file-sync/folders` 同步。收到没有目录的工作区的设备会在不询问的情况下为它分配目录：当提示所指的、位于本机主目录下的目录不存在或为空时使用该目录，否则在 `root` 下使用工作区标题，名称被占用时加编号；下载后仍保留 `minFreeDiskRatio` 比例的磁盘空间（无论磁盘多大，保留量最多为 `maxFreeDiskBytes`，默认 10 GiB）时立即下载，否则报告 `disk` 失败。Git 工作树不发布文件夹；仓库由 [`@aeven/workspace-git-sync`](../workspace-git-sync/README.zh.md) 同步。已在同步的文件夹之后变成 Git 工作树时，会继续作为文件夹同步，因为账户的其他设备持有的是不带 `.git` 的副本，并且 Git 同步不处理此处描述的任何工作区。另一台设备撤回的描述不会再次写入。文件夹出错的工作区（例如位于已断开的驱动器上）报告带 `folder` 原因的 `failed`，并在下一轮重试；其他工作区照常同步。工作区离开设备后，其文件夹停止同步，文件保留；工作区不再以其同步的文件夹（例如成为共享项目的文件夹后原来的账户文件夹）也是如此。设计见[工作区文件同步 Agent Note](../../../.agents/notes/proposed/architecture/2026-11-03-workspace-file-sync.zh.md)。每个文件夹的传输状态会成为其 workspace 的文件状态：文件夹首次拥有全部文件之前为带已到达比例的 `syncing`；之后的变化到达时为不带进度的 `syncing`；没有可到达的持有文件的设备时为 `waiting`；传输报告错误时为带 `folder` 原因的 `failed`；完整的文件夹仅在扫描时保持为最新。在创建描述符的设备清点该文件夹并将描述符标为已清点之后，文件夹拥有的文件数至少达到描述符记录的数量时，或由本设备创建描述符时，即视为完整；在清点之前，尚未收到任何内容的设备报告 `waiting`，空文件夹也是如此；`completeDirectory` 下的标记在重启后保留这一结论，且只有完整的文件夹才记录大小，因此尚未连上对等设备的空文件夹不会缩小描述符。

账户的 `workspace/shared-projects` 文档链接到共享项目的工作区改为在项目的同步作用域中同步。设备只为 `ctx.sync.projectMembers` 列出在该设备上同步该项目的账户共享链接的文件夹，每台这样的设备在项目的 `file-sync/peers` 中发布其对等 id 和其成员账户。文件夹在项目 `project/members` 文档列出的成员的设备之间双向传送。只有项目所有者在项目的 `file-sync/folders` 中按项目 id 描述该文件夹，并沿用它在所有者设备之间同步时的文件夹 id；在该描述到达之前，或者在成员的设备都尚未持有项目密钥、其工作区链接还没有作用域时，成员的设备不共享任何内容。共享文件夹不带工作区标记，因为每个成员的工作区都有自己的 id。服务多个账户的 Host 为每个项目的文件夹只保留一份副本 `<managedRoot>/.projects/<项目 id>`，并把每个成员账户链接的工作区绑定到那里；位于别处的工作区在项目文件夹除传输元数据外不含文件时先被复制进去（不包括已安装的 `node_modules`，但保留作为链接的 `node_modules`，例如应用指向 Host 共享应用模板的链接），其旧文件夹保留在原处。副本先在项目文件夹旁暂存，每个顶层条目整体移入，每个项目文件夹同一时间只进行一次复制；条目移入期间 `<项目 id>.seeding` 记录来源，之后的同步轮次从该来源完成中断的复制，该来源不存在时则从工作区的文件夹完成，已移入的条目不会被替换。工作树工作区不会被移动。该文件夹向绑定到它的每个成员工作区报告状态，直到最后一个成员工作区离开本 Host 才停止共享。传输按项目的作用域标识项目的文件夹；绑定到这些文件夹的每个成员账户都在本设备暂停了文件同步时，这些文件夹在本设备暂停；一个成员暂停时，副本仍为其他成员继续同步。本设备上最后一个成员账户离开项目时（`sync/project-left`），服务会关闭项目的文档并停止共享其文件夹，文件保留；重新加入时会重新打开文档。项目作用域中的变化只会协调链接了工作区的已打开账户，服务会在每个账户的链接变化时为它们建立索引。

每个共享文件夹都有一个 `.aeven-workspace` 标记，收到的 workspace 会绑定放置候选位置上带标记的副本，而不是再次下载。文件夹首次下载期间，读取尚未到达的文件会把它移到队列最前面并最多等待 `readWaitMs`，`bash`、`pwsh`、`grep` 和 `glob` 最多等待 `gateWaitMs`。文件夹到达之后，读取另一台设备此后更改过的文件，以及在仍缺少已公布更改时运行这些工具，最多等待 `staleWaitMs` 以取得较新版本；一次等待未能带来的内容，在有更多内容到达之前不再等待。在文件到齐之前运行的调用会在结果中带一条说明。文件夹同步到的设备都未连接时，两者都不等待。智能体读取或写入的文件会在 `scanDelayMs` 内汇总后立即扫描。超过 `batteryDeferBytes` 的首次下载在使用电池时报告 `paused`，接通电源后开始。存在冲突版本的最新文件夹报告带数量的 `conflict`，最多每 `conflictScanMs` 重新列出一次；列出失败时保留上次的数量。对比视图同时最多读取 `conflictReadConcurrency` 个文件的两个版本，每个最多 `conflictTextMaxBytes`。有本机无法存储的文件时报告带 `unstorable` 的 `failed`。

对话会先于其文件到达另一台设备。因此，运行可能更改文件的回合的设备会在文件夹所属账户或共享项目的 `file-sync/turns` 文档中声明这一点，并在回合结束后列出它留下的文件的版本；在 Files 窗格中的更改以同样方式声明。另一台设备在该对话于本机的回合首次调用工具之前，最多等待 `turnWaitMs` 以取得这些版本，并为即将使用这些文件的 Consumer（例如发布，或读取尚不存在的文件）应答 `workspace/session-files-missing`。持有这些文件的设备未连接时不等待，一次等待未能带来的内容也不再等待。这涵盖每个共享文件夹，包括没有工作区的对话所用的 Aeven 文件夹。该文档保留最近使用的 `turnsKept` 个对话。

服务多个账户的 Host 设置 `managedRoot`。此时账户的每个文件夹 workspace 无论大小都无需请求即会到达，使其文件在账户其他设备关闭时仍在该 Host 上；会话在该处运行的轮次，或该处的读取方（例如跟随该会话的客户端的资源管理器）通过 `workspace/session-files-wanted` 请求会话文件、或通过 `workspace/files-wanted` 请求该 workspace 本身时，会运行把尚未到达的 workspace 带来的那一轮处理。它落在账户的 `<managedRoot>/<owner>/.aeven-projects/<workspace id>` 中，且不搜索已有副本；读取会像在任何设备上一样等待所需文件。冲突只列出路径而不带任何版本的文本，因为这些文本位于账户命令可以写入的文件中。保留其中一个版本时，通过 `sandbox` 和 `subprocess` 能力在账户的监狱中运行 `mv` 或 `rm`，被停止的命令在 `stopGraceMs` 后结束。

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="model-experience"></a>
## 模型体验

无，因为工作区文件只通过原本就读取工作区目录的文件工具到达模型。

#### KV Cache 影响

无。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **与文件同步分组共享** — 文件同步的限制统一列在[账户同步分组 README](../../sync/README.zh.md#known-limitations-and-deferred-work)中。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时 invariant：** 不发布 runtime invariant companion，因为同步文档与提供方的文件夹在每次变化时都会重新协调，而不是被独立观察。
