---
description: "对会话工作区的 Host Remote 读取：目录列举、文本预览以及有界的名称搜索。"
kind: "package-reference"
---

# @aeven/api-workspace-files

[English](README.md) | 中文

## 概述

`@aeven/api-workspace-files` 拥有 `workspaceFiles` Remote 命名空间，即右侧栏文件浏览器的 Host 半边。`list` 返回某目录的直接子项，`read` 返回 UTF-8 文本文件的起始一页，`open` 返回不超过 `maxEditBytes`（默认 64 MiB）的整个文本文件及其版本（其字节的 SHA-256）和保存能否修改它，`write` 保存工作区或账户 Aeven 文件夹内编辑过的文件，且只在文件仍处于编辑开始时的版本时保存，否则以 `workspace-file/conflict` 拒绝并附上磁盘上的当前版本，`search` 以广度优先遍历目录树，寻找名称包含查询串的条目。每次调用以 id 指明 Session。工作区根目录是本设备上该 Session 的文件夹，缺失时回退到沙箱策略的根目录：有活动 Agent 时通过 `sessionWorkspaceRoot` 解析，空闲的 Session 或副本则通过 `WorkingDirectoryService.observed` 从其存储的日志解析，因此浏览从不启动 Agent，也不会从另一台设备接管 Session。该日志按存储修订读取一次：日志未变时，之后的调用（例如“已创建”页面逐个检查对话所提文件是否存在）只需读取一次头部。设置 `placesFile` 时（web-app 与托管 bundle 设为 `avnHomePath('workspace-files', 'places.json')`），每个修订读取到的折叠目录状态会保存在磁盘上，因此重启后的 Host 只读取发生变化的日志；`workingDirectory` 状态版本不同的文件会被忽略。其他账户拥有的 Session 按不存在处理，但共享项目的对话除外，项目的每个成员都能访问它。列举与搜索不越出该根目录，但根目录之外的文件夹在 `read` 能到达之处也可列举与搜索，例如账户 Aeven 文件夹中某个应用的文件夹；根目录之外的路径以绝对路径返回。`createFile`、`createFolder`、`rename`、`duplicate` 与 `deleteEntry` 从浏览器修改它，`changes` 以流的形式报告其中的变化；只有当组合文件系统把工作区映射到 Host 自身的磁盘时它们才可用，写入还要求该 Session 的文件策略宽于只读（`access` 报告这两点，以及 `deleteEntry` 是移到系统废纸篓还是永久删除）。每次写入都在按列举方式解析的文件夹内指明条目，从不跟随符号链接。浏览器或编辑器做出的每项更改在完成后以 `workspace-files/changed` 发出，带有 Session id 和按列举方式命名的条目路径，重命名时为新路径，并在所有监听方完成后才应答；Agent 或命令做出的更改不发出。两侧读取的是与模型文件工具相同的组合文件系统，因此一次部署对浏览器与 Agent 只需要一套访问策略。

## 目录

- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)

-----

<a id="model-experience"></a>
## 模型体验

### 工作区文件读取

#### 模型看到什么

工具 `sidebar_files`，带 `action`，通过 `workspace-files/explorer` waterfall 发往显示该会话的各个窗口；每个窗口在应答 `status` 时附上读者最后一次点按、输入或把它调到前台的时间，最近使用的窗口胜出，其他操作只发往该窗口，因此同一对话的第二个窗口既不会替读者正在使用的窗口应答，也不会代替它被更改：`status` 为每个打开的 Files 标签返回一行，屏幕上的标签在前，写明其文件与显示方式（渲染页面、源码、Motion 影片、Markdown、文本、图片、视频、音频）、影片、视频或音频文件的播放位置、停靠的文件树，以及搜索词或已展开的文件夹；`open` 在此检查 `path`，在查看标签中显示文件，或将文件树展开到工作区内的文件夹，并且也会打开所在文件夹含有 `package.json` 的不存在的 `index.html`，即没有页面文件的项目（如 TanStack Start 应用）借以打开的页面；`close` 关闭 `path` 的查看器，未给 `path` 时关闭所有文件的查看器；`search` 用 `query` 填写名称搜索；`view` 通过 `html`、`tree`、`seconds` 与 `playing` 更改显示 `path` 的标签，或屏幕上的标签。`showPhoneApp(agent, window, signal)` 通过同一 waterfall 发送 `phone-app` 操作，为 app-preview 的 `phone_app` 工具打开手机应用的“安装”或“上架”窗口，并应答是否有窗口显示了它。每次更改返回一句说明所做之事的话；当路径不存在、文件夹位于工作区之外、文件没有查看器、没有标签显示所指文件、跳转或播放更改找不到正在播放的内容，或在 `showTimeoutMs` 内没有窗口应答时，工具失败。每轮的第一步也会向该窗口询问其 Files 标签，最多等待 `statusTimeoutMs`，并与后续 pre-step 监听器同时进行；至少有一个标签打开时，把同样的几行作为 `sidebar-files` 插件快照消息追加，会话日志会记录它。读者自上一轮以来在 Files 编辑器中保存或恢复过文件时，同一消息会带有列出这些文件的 `sidebar-files-edits` 段落（“Since your last turn, the user edited and saved these files themselves in the Files sidebar: … Read a file again before you change it, so their edits are kept.”）；第一个继续执行的步骤只报告一次，Host 重启会忘记尚未报告的保存。Remote 命名空间本身不注册提示词段落，因此模型对文件内容的读取仍归 `avn-tool-fs` 所有。

#### Token 影响

`sidebar_files` 调用及其结果；在有 Files 标签打开的轮次第一步，另有一条三行加每个打开标签一行的上下文消息；列举结果、预览页与搜索结果都只在浏览器中绘制，从不进入请求。

#### KV Cache 影响

仅追加：`sidebar_files` 结果与第一步上下文消息在用户消息之后加入对话，因此它们之前的缓存前缀不变。Remote 调用既不组装也不改变模型请求。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与待办

- **预览是文本文件的开头** —— `read` 最多返回 `maxLines` 行、最多 `maxBytes` 字节，较长的页面会在上限内最后一个完整字符处截断并报告未到 EOF，因此行很长的文件（例如内嵌图片的页面）会显示其开头；含 NUL 字节或文件系统拒绝作为文本的文件会报告为非文本而不解码。
- **特别长的行会被缩短，而不是被拒绝** —— 对于超过 `maxEditBytes` 的文件，或含有长于 `maxLineChars`（默认 10,000）的行的文件，`open` 返回所有行的只读视图，每个长行截到 `maxLineChars` 个字符，并在 `clipped` 中列出被省略的字符数；视图在 `maxViewBytes`（16 MiB）处停止并报告 `complete: false`。
- **保留早期版本** —— 设置了 `historyDir` 时（web-app 包和托管包都设置为 `avnHomePath('file-history')`），会按文件保留每次智能体文件工具写入或编辑（`fs/write-intent`、`fs/edit-intent`）以及每次编辑器保存之前的内容：同一作者在 `historyCoalesceMs` 内的一连串更改只保留一个版本，每个文件保留最新的 `historyMaxVersions` 个版本，超过 `historyMaxBytes` 的文件不保留。每一轮还会按该轮看到的样子，保留对话产出的、位于工作区内的最新 `historyTurnFiles`（200）个文件（按 `turnDeliverables` 投影所列）：保留从该轮第一步开始，该轮的每次工具调用都会等待它完成；自上次保留以来新鲜度标记未变的文件不会被读取，因此改动这类文件的 shell 命令会留下被替换的版本。`fileHistory` 列出与文件当前内容不同的版本，`historyVersion` 读取其中之一；对话从未产出的文件被命令或其他程序改动时不会留下版本。
- **恢复会写回文件夹** —— 读者恢复应用的早期版本时，`@aeven/host-app-preview` 调用 `restoreFiles`：它在每个文件旁写入并重命名覆盖该文件，创建缺失的文件夹，并删除该版本不含的文件，遵循与保存相同的写入规则；每个被替换或删除的文件把其内容保留为 `editor` 版本，标记为 `reported` 的文件像保存一样加入下一轮的 `sidebar-files-edits` 段落。
- **保存是原子的，且绝不覆盖未见过的更改** —— `write` 将文件当前字节与其所指版本比较，把新内容写入旁边的隐藏文件，再重命名覆盖原文件，保留其权限和任何字节顺序标记；它要求比只读更宽的策略，以及位于本 Host 自身文件系统上工作区内的文件，会把符号链接跟随到工作区内的目标，并把已删除的文件视为冲突而不重新创建。更大的文件不会整体打开，因此编辑器以只读方式显示其第一页。
- **搜索匹配名称而非内容** —— 它以广度优先遍历目录、按大小写不敏感比较条目名（查询含 `/` 时比较相对路径），在 `searchMaxDirectories` 或 `searchMaxHits` 处停止并报告截断，且从不深入 `searchSkip` 中的名称。
- **变更流从不进入 `searchSkip` 文件夹** —— 在 macOS 和 Windows 上由平台自身的递归监听负责工作区根目录，并丢弃这些文件夹内的事件；在其他平台上每个文件夹各有一个监听、文件没有监听，并在其他工作之间逐个文件夹打开，既不读取这些文件夹，也不读取符号链接的目标。Node 在这些平台上的递归监听启动时会同步遍历整棵树（包括 `node_modules`），在大型工作区上会让 Host 的事件循环停顿数秒。Host 无权读取的文件夹会被略过。被移动的文件夹以其自身路径报告，其中的一切在新位置报告为已创建。最后一个订阅者离开后，根目录仍会被监听 `watchKeepMs`（默认两分钟），因此在这段时间内回来的读取方（例如回到应用的手机）共用已打开的监听，而不必等待重新遍历工作区；没有订阅者的根目录不收集任何变更，`0` 则立即关闭监听。
- **预览默认遵循读取权限** —— 默认情况下，`read` 或 `sidebar_files` 的文件预览遵循文件工具的读取权限，可能到达工作区之外；`confineReads: true` 让预览、列表与搜索保持在工作区与账户的 Aeven 文件夹内，适用于其读者不得看到 Host 自身文件的 Host。`confinesReads` 把该设置告知其他读取会话所命名路径的读者：开启后，artifacts Host 只通过 `locateFile` 查找会话的文件。
- **另一台设备记录的路径从本机副本打开** —— 会话以运行它的设备上的绝对路径指称其文件。每次列表、预览、文件路由请求、`sidebar_files` 调用与资源管理器写入都按同一规则解析路径：位于会话日志在任一设备上记录的工作区根之下的路径（其头部的 `cwd` 与每个 `session/cwd` 根），指向本机工作区根下的同一条目；对于读取与文件路由，位于账户任一设备 Aeven 文件夹内的路径经 `ctx.aevenFolder` 读取该文件夹在本机的副本，而位于账户另一个工作区在任一设备上的目录内的路径（例如会话在自身工作区之外创建的项目文件夹），经 `WorkspaceRegistry.locateRecordedPath` 读取该工作区在本机的目录。打开资源管理器，或一次读取未找到任何内容时，会先像本机的一个轮次那样通过 `WorkspaceRegistry.wantSessionFiles` 向工作区同步请求该会话的工作区，对位于另一个工作区内的路径则通过 `WorkspaceRegistry.wantFiles` 请求该工作区，最多等待 `arrivalWaitMs`（默认 10 秒）以等到工作区，再等到文件，包括会话上一回合在另一台设备上留下的文件（`workspace/session-files-missing`）；之后仍不存在的文件报告为缺失。文件路由会先从会话日志为该文件存储的最新副本（指称同一路径的 `tool/result-file` 事件）打开本 Host 未持有的文件，从 `ctx.attachments` 读取并以副本 id 作为 `ETag`，会话的工作区在本机没有文件夹时也是如此。在共享项目的对话中，每个成员都能打开这些副本；对话隐藏较早历史时，后加入的成员只能打开自其加入起记录的副本。`HEAD` 请求根据文件的 stat 或存储副本的大小作答，不读取字节，因此客户端在打开查看器或标签页之前先询问文件能否打开。
- **`/api/workspace-file` 在内存中持有整个文件** —— 该路由按与预览相同的读取规则提供调用者自己 Session 中的一个文件；对于位于账户任一设备 Aeven 文件夹内的路径，则通过 `ctx.aevenFolder` 从本机的该文件夹提供，无论工作区是否包含它；上限为 `maxFileBytes`（默认 512 MiB）；每个请求，包括媒体播放器请求的每个字节范围，都会通过已组合的文件系统完整读取该文件。应答以文件的版本作为 `ETag`，并带有 `Cache-Control: private, no-cache`，且以 `X-Aeven-Entity-Tag` 重复该版本，因为 Cloudflare 会移除它转发的每个 HTML 应答的 `ETag`；`If-None-Match` 指明该版本的请求在读取文件之前即以 304 作答，因此持有该文件的缓存（例如 Aeven Web 的 service worker）只需一次很小的请求即可核对，文件变化后才会收到字节。列表条目带有每个文件的 `stamp`，即其文件系统版本与大小；`v` 等于文件当前 stamp 的请求以 `Cache-Control: private, max-age=31536000, immutable` 作答，因为文件变化后 stamp 也随之不同，所以 Files 面板中的媒体在之后查看时直接从浏览器的副本加载，不再发出请求。
- **`POST /api/workspace-file` 替换时不检查版本** —— 请求体成为指定 Session 的文件，内容不限，所在文件夹须已存在，遵循编辑器保存的写入规则，上限为 `maxUploadBytes`（默认 64 MiB）；已存在的文件无论版本如何都会被替换，其原有字节先保留为较早版本。新文件应答 `201`，被替换的文件应答 `200`，并以 JSON 返回 `{ path, version }`。
- **不变量省略** —— 不发布运行时不变量伴随模块，因为每次调用都从组合文件系统重新计算结果而不保留任何东西：工作区限定、条目与行数上限、字节拒绝都在构造该值的操作内强制执行，因此没有第二个观察可比对，也没有可在调用之间漂移的状态。

<a id="开发备注"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
