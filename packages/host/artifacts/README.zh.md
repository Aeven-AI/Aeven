---
description: "Host 上账户的产物：artifacts Remote 列出 Aeven 在各个已存储 Session 中完成的文件，通过全文索引搜索它们，并把运行中 Session 变化后的列表作为 artifacts/change 发送。"
kind: "package-reference"
---

# @aeven/host-artifacts

[English](README.md) | 中文

## 概述

`@aeven/host-artifacts` 为 [`ui-artifacts`](../../client/ui-artifacts/README.zh.md) 的 Created 页面提供服务。它的 `artifacts` Remote 按最新 Session 优先，列出 Aeven 在当前操作用户可读的每个已存储 Session 中完成的文件——文档、幻灯片、PDF、页面、图片和视频，并按名称、标题、生成它们的对话以及文件自身的文本搜索它们。每个列表都从 Session 日志推导，并在每次读取时与本设备上的文件核对。在本 Host 上运行的 Session 还会把变化后的列表作为 `artifacts/change` 事件发送。该服务只读取持久化的历史，从不创建或恢复 Agent 或 Session。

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

[`avn-web-app` bundle](../../bundle/web-app/README.zh.md) 挂载它，并把两个文件都放在 Aeven 主目录下：

```yaml
- id: artifacts
  name: '@aeven/host-artifacts'
  config:
    cacheFile: !!js avnHomePath('artifacts', 'lists.json')
    searchFile: !!js avnHomePath('artifacts', 'search.sqlite')
```

该服务需要 `sessionPersistence` 和 `identityUsers`。存在时还会读取 `fs`（存在性检查、页面标题与文件文本）、`workspaceFiles`（没有工作目录的 Session 的相对路径）、`aevenFolder`（账户的另一台设备写入其 Aeven 文件夹的文件）、`attachments`（已存储的副本）、`documentExtract`（供搜索使用的 PDF、Word 及其他办公文件文本）和 `sessionQuery`（供搜索使用的对话匹配）。

### 配置

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `readsPerPage` | 20 | 一次 `list` 调用最多读取的 Session 日志数；列表已保留的 Session 不计入。 |
| `backgroundScanMs` | 0 | 在后台扫描本 Host 存储其 Session 的每个账户的间隔，每次以该账户的身份扫描，使其卡片图片被绘制、持有的文件被记录，而无需有人打开页面；0 表示只在请求时扫描。同一时间只运行一轮，逐个账户进行，每轮只为所有账户和所有页列出一次已存储的 Session，并且只读取有变化的 Session 日志。只有当某账户可访问的 Session 或其修订与上次扫描时不同，或上次扫描把副本留给了之后的扫描时，一轮才会再次扫描该账户；每个账户上次扫描所依据的内容保存在 `cacheFile` 中，因此重启后不会扫描 Session 没有变化的账户。托管与桌面 bundle 设为 30 分钟。 |
| `followDelayMs` | 2,000 | 另一台设备对某个对话或其所持文件的更改须暂停多久，本 Host 才为列表读取它们，因此在别处运行的轮次只在结束时读取一次。 |
| `cacheFile` | 缺省 | 跨重启保留推导列表和每个账户最近一次完整应答的 JSON 文件；缺省时只保留在内存中。 |
| `titleChars` | 65,536 | 在页面开头搜索其 `<title>` 时读取的字符数。 |
| `searchFile` | 缺省 | 搜索索引的 SQLite 数据库；缺省时索引驻留内存，重启后重建。 |
| `searchContentChars` | 20,000 | 索引保留的文件自身文本字符数。 |
| `searchContextChars` | 4,000 | 索引保留的文件对话上下文字符数。 |
| `searchExtractBytes` | 32 MiB | 为索引读取或提取文本的最大文件大小。 |
| `searchLimit` | 1,000 | 一次搜索最多返回的 id 数。 |
| `searchSessionLimit` | 50 | 会话搜索在一次搜索中最多贡献的对话数。 |
| `copyMaxBytes` | 0 | 当对话日志未记录文件当前版本的副本时，本 Host 为文件存储副本的最大字节数：文件是所列产物，或对话的轮次产出的任何其他文件（例如某轮次编辑的源文件），在本设备上、位于账户的 Aeven 文件夹之外，在共享项目的对话中还位于项目文件夹之外（项目的文件同步会把该文件夹带到每个成员的设备），且不是页面。副本写入 `ctx.attachments`，对话中的一条 `tool/result-file` 事件记录其路径与文件版本，因此会话同步会携带它，账户的其他设备在本设备关闭时也能打开。在本 Host 上运行的对话自行记录其副本；其他任何已存储的对话，包括账户的其他设备最后写入的对话，都通过 `ctx.sessionController.changeLog` 更改，它像重命名一样为本设备认领该对话。副本在对话最近一轮结束后才存储，因此反复改写文件的轮次只存储其最终版本。每个文件版本复制一次，文件变化后再次复制，除非其字节与最新副本相同；新副本的 `replaces` 指明它替换的副本，每台设备的附件存储随后移除那份副本；0 表示不存储。web bundle 设为 512 MiB，即 `/api/workspace-file` 能提供的上限。 |
| `copySessionsPerScan` | 10 | 一次扫描为记录副本而更改的已存储对话的最大数量；每个对话都会被认领并恢复其 Session，其余的在之后的扫描中进行。其他设备正在运行某一轮的对话，或无法打开以记录副本的对话，会在之后重试。 |

### Remote 方法与事件

`artifacts/list` 接受可选的 `cursor`，返回一页：按最新优先顺序接下来若干 Session 的产物、`nextCursor`（最后一个 Session 之后为 `null`）、至今已 `scanned` 的 Session 数，以及当前操作用户可读的 `total`。cursor 指向顺序中的一个位置，因此其 Session 被删除后分页仍可继续。第一页还会启动一次搜索索引更新。

`artifacts/search` 接受输入的 `query`：每个词都必须出现，最后一个词可以是某个词的开头。它返回当前操作用户可读的匹配产物 id（最佳匹配在前）以及 `complete`；索引更新仍在运行时该值为 false，之后的搜索可能找到更多。不含字母或数字的查询不返回任何 id。

`artifacts/change(sessionId, items)` 携带运行中 Session 的全部可显示产物（最新在前）；每当写入、编辑、生成或展示文件的调用结果、声明输出文件的结果、通过路径链接或指名文件的回复、新标题或回退改变了列表时发送。未变化的列表不会再次发送。`session-persistence/erased` 的 Session 会立即以空产物发送，此前它已从缓存、每个保留的应答和搜索索引中移除；它在账户 Aeven 文件夹中、没有其他已存储 Session 列出的文件会被删除，另一台设备仍为账户已抹除的 Session 记录的文件不会被列出。[`api-remotes`](../../api/remotes/README.zh.md) 把它转发给该 Session 的 Client。

### 什么算作产物

当 Session 的工具创建了某个文件，或某条命令把它声明为输出时，该文件计入；这些事实读自 [`session-turn-outline`](../../session/session-turn-outline/README.zh.md) 的 `turnDeliverables` fold，因此列表与聊天中的文件卡片指向相同的文件。类型由扩展名决定；源代码、配置文件和无扩展名的文件从不列出，草稿文件也不列出：隐藏文件，以及名称或所在文件夹以 `_` 开头的文件。之后对非本 Session 创建的文件所做的修改不计入，多次创建的路径只在其最近一次创建处列出一次，fork 继承的事件留给父 Session 列出。一台设备按绝对路径记录、另一台设备（例如在不同文件夹中运行同一聊天的 Aeven Cloud）按带文件夹的相对路径记录的同一文件，若绝对路径以该相对路径结尾，则只按相对路径列出一次，取较早的创建时间、任一记录的存储副本，以及两种路径下记录的编辑。

显式应用入口包括编辑过的 HTML 和任意 HTML 文件名的命令输出。即使回复链接或脚手架推断出参考页，“已创建”也不列出这些页面。

Session 制作的应用按其文件夹的 `index.html` 列出；该文件由项目脚手架写出，没有文件工具创建它。候选页面读自日志：当 Session 自己的某次 `bash` 或 `pwsh` 调用，或 Claude Code 的 `Bash` 调用，运行了包管理器的 `create` 或 `init`、某个 `create-*` 包、`aeven-new-app` 或 web-apps 技能的 `new-app.mjs` 时，从 Session 修改过的文件所在文件夹起、直到该次修改时生效的工作目录为止，每个文件夹的 `index.html` 都是候选；文件在该目录之外修改时（例如在 Aeven 文件夹中制作的应用），或在没有工作目录的 Session 中以绝对路径写入日志时，候选是离它最近的四个文件夹的 `index.html`；构建输出、已安装的包和隐藏文件夹除外；文件工具创建的 `package.json` 旁的 `index.html` 也是候选。运行过这样的命令时，Session 用 `sidebar_files` 的 `open` 操作显示的 `index.html` 也是候选，这覆盖了文件全由命令写出的应用；构建输出中的页面代表其上层应用的 `index.html`。相对路径按其写入日志时生效的工作目录解析，该目录跟随日志中的 `session/cwd` 事件，因此 Session 移入的项目能在其所在位置被找到。候选只有在本设备上是 [`appProjects.projectAt`](../app-preview/README.zh.md) 认可的项目的页面时才列出，即依赖 `vite` 且带 `dev` 脚本的 Vite、TanStack Router 等项目，并且其 `package.json` 写于 Session 开始之后；这样就排除了 Session 只是修改过的项目。其他设备依据本设备持有该页面的记录列出它。抹除操作从不删除候选页面。没有 `index.html` 的项目（如 TanStack Start 或 Expo 应用）在其文件夹是这样的项目时按同一路径列出，卡片跟随的版本取自其 `package.json`；只有回复指名该路径时也是如此。Session 没有工作目录时（例如在网页上），该路径相对于 Session 自己的文件夹，项目就是在那里找到其 `package.json` 的那个。已确认应用的文件夹会在 `ctx.workingDirectory` 已挂载时交给其 `adoptFolder`，后者把位于所有工作区和账户文件夹之外的文件夹登记为该账户的隐藏工作区，使其文件到达账户的其他设备，而任何工作区列表都不显示它。 如果应用的命令写出的是其他名称的页面（例如 `game/dist/index.html` 旁边的 `game/game.html`），则按聊天的应用卡片打开的页面或 Session 用 `sidebar_files` 展示过的页面列出，日志写有绝对路径时使用该绝对路径；其构建输出的 `index.html` 和 `src/index.html` 不会同时列出，即使另一台设备记录了它们也是如此。

另有四个来源会添加产物。`show_motion` 结果会添加一部作为 `video` 的 Motion 影片，路径是其文件夹 `renders/` 下的 MP4，该文件夹的场景页面不再单独列出，没有调用展示过的文件夹的场景页面同样不列出。调用存储了页面或什么都没存的影片带 `pending: true` 列出，没有存储副本，直到 `/api/motion/film-video` 为 `callId` 渲染其视频；调用之后由 `tool/result-file` 事件添加的视频作为该存储副本列出。`generate_image` 与 `generate_video` 生成的图片和短片是磁盘上没有文件的已存储副本（`stored: true`），以提示词作标题。回复链接一张图片，或通过本轮次某个工具调用提到过的路径指名一个完成的文件时，会添加该文件。`~/Decks/Pitch.key` 这样相对主目录的路径，按写入该 Session 的设备的主目录变为绝对路径，该主目录从其工作目录所在的用户文件夹读出，因此读取日志的每台设备都指向同一个文件。与同名导出文件并列的页面（例如 `deck.pdf` 旁的 `deck.html`）作为可发布版本列出。存放 skill 源文件 `cv.json` 或 `deck.json` 的文件夹中除图片和短片以外的文件，以及与同 stem 幻灯片文件并列的文件，带有 `family: 'resume'` 或 `family: 'deck'`。收到的项目副本的第一个对话会列出其 `project-offer/received` 事件写明的副本应用页面和文档，路径相对于该对话的文件夹（[`@aeven/host-project-offer`](../project-offer/README.zh.md)）。回退会丢弃被回退事件添加的产物。

### 读取时显示什么

每个产物在每次读取时都会核对，因为文件可能在其 Session 未变化的情况下被删除或移动。在本设备上找到的文件带有随文件变化的 `version` 令牌，声明了自身 `<title>` 的页面以它为标题。找不到文件但存在已存储副本时，以 `missing: true` 显示；页面除外，因为其副本缺少加载样式和图片所需的文件夹。每次完整扫描都会经 `artifactThumbs.publishPresent` 把本设备上找到的文件按列表显示的样子记录到账户的共享文件夹中，文件同步会把它带到账户的其他设备。找不到、但另一台设备记录为持有的文件，无论那台设备是否可达，都以 `missing: true` 并带着那台设备的卡片图片显示，因此每台设备列出相同的文件。另一台设备记录的文件，如果本机的 Session 日志没有提到它（例如本 Host 的日志副本滞后），就按那台设备的记录列出。在任何其他设备记录其文件之前，改为显示本设备主目录和账户 Aeven 文件夹之外的每个文件。其他找不到的文件不列出。文件夹的 `index.html` 带有 `edited`，即 Session 最近一次更改该文件夹中构建输出、已安装软件包和隐藏文件夹之外文件的时间，因此应用的卡片图片会跟随其源码的编辑。若 Session 同时列出应用的 `index.html` 及其构建写到 `dist`、`dist/client`、`.output/public` 或 `build` 下的 `index.html`，则该应用只以构建的页面列出，并带有应用文件夹的编辑时间。在本设备上找到的页面带有 `published`，表示其站点是否有已发布副本；它在挂载了 [`@aeven/host-app-preview`](../app-preview/README.zh.md) 的地方读自 `appProjects.published`，并且其文件夹会以预览可能打开它的每个路径交给 `appProjects.keepCopy`，使该账户的其他设备在本设备关闭时也能打开该页面；另一台设备持有的页面也从同一注册表带出 `published`。在挂载了 [`@aeven/host-artifact-previews`](../artifact-previews/README.zh.md) 的地方，每个显示的产物都带有 `thumb`，即其卡片图片的 id。生成的图片或视频片段带有其已存储副本的图片 id。没有 `fs` 时，推导出的列表不经核对直接返回。

### 可观察的失败

每次失败只影响一轮，并以 debug 级别记录在 `artifacts` 下。失败的实时更新不会发送，页面在下次访问时重新读取该 Session。无法读取的 Session 日志会被本次索引更新跳过，下次再试。会话搜索失败时保留文件自身的匹配。缺失、不可读或版本不同的缓存文件会从空缓存开始，缓存写入失败由下一次 `list` 调用重试。载体取消会中止 `list` 和 `search`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

### 推导列表与分页

`collectArtifacts` 把一个 Session 日志折叠为其产物。`list` 按存储修订版本保留每个 Session 的结果，存于内存和 `cacheFile`（经临时文件名写入，每次只写一个），其中包括扫描时在本设备上未找到的产出文件，因此只要该 Session 的日志没有变化，重启后就不会再次查找它们，并忘记已从存储中消失的 Session，同时保留其他账户的条目。一页在读取 `readsPerPage` 个日志后结束，因此冷扫描在较旧日志尚未读取时就能返回最初的卡片，热扫描一次调用即可返回。每个账户最近一次完整的应答保存在内存和 `cacheFile` 中：之后的首页调用（包括重启后的第一次）立即返回它，覆盖所有页的扫描在其后重新运行，产物有变化的每个 Session 以 `artifacts/change` 通告。在别处发生的三类更改无需访问即会通告：应用的发布、重命名或取消发布（`app-preview/published`）立即通告；另一台设备写入的对话（`session-handoff/imported`）以及另一台设备持有的文件（`artifact-previews/present`）在暂停 `followDelayMs` 后通告。后台扫描与刷新扫描逐页读取，页与页之间让出事件循环，读完最后一页后记录本设备持有的文件。存在性检查与扫描并行运行，每批 25 个 Session，批与批之间让出事件循环，每个文件夹只检查一次 skill 源文件。

### 搜索索引

`SearchIndex` 在独立的数据库中为每个产物保存一个 SQLite FTS5 文档：文件名与文件夹名、卡片标题、对话上下文（对话标题、读者附加的文件名，以及生成该文件的轮次中可读的消息，不含注入块和 trace 标记），以及文件自身的文本。排序时这些列的权重依次为 10、8、2 和 1。Markdown、文本和 HTML 文件直接读取，HTML 去除标记；其他文件在 `documentExtract` 接受时经它提取；图片和短片没有文本。既不在本设备上、也没有已存储副本的 Markdown 或文本文件，经 `@aeven/host-artifact-previews` 的 `rebuildTexts` 以其 Session 日志写入的文本建立索引，因此 Host 能按内容找到另一台设备上的笔记。每个文件版本的文本都会保留，因此未变化的文件不会被读取两次。Session 以加上列表格式版本前缀的存储修订版本建立索引，因此日志列出内容的变化会让每个 Session 重新建立索引，而无需再次读取任何文件的文本。

更新在第一页 `list` 和每次搜索时启动；更新期间到达新请求时，之后会再运行一次。它先忘记已从存储中消失的 Session，再按最新优先索引每个存储修订版本发生变化的 Session，每处理一个就让出事件循环。实时列表变化或另一台设备改动的已存储 Session 会指明它的 Session：一次更新完成之后，只从存储读取并索引该 Session，不再列出存储。schema 版本不同的数据库会被清空并从日志重建。搜索先返回自身匹配的文件，再返回会话搜索在每个当前线程的读者与助手消息中找到的最佳 `searchSessionLimit` 个对话的产物，范围限于当前操作用户的账户；每个命中都经 `identityUsers.mayReach` 过滤。

### 源码地图

| 文件 | 角色 |
|---|---|
| [`src/index.ts`](src/index.ts) | `ArtifactsService`：Remote 方法、实时推送、列表缓存、存在性检查、索引更新 |
| [`src/collect.ts`](src/collect.ts) | `collectArtifacts` 以及类型、名称和标题辅助函数 |
| [`src/search.ts`](src/search.ts) | `SearchIndex` 以及查询与消息文本辅助函数 |
| [`src/types.ts`](src/types.ts) | 请求、返回值与 `Artifact` 类型；`artifacts/change` 事件 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

需要了解列表所依据的事实及其调用的服务时，阅读以下内容。

- [Session turn outline](../../session/session-turn-outline/README.zh.md)——记录产出文件的 `turnDeliverables` fold。
- [Session persistence](../../session/session-persistence/README.zh.md)——每个列表所依据的快照与存储修订版本。
- [Session query](../../session-query/session-query/README.zh.md)——`artifacts/search` 所补充的对话搜索。
- [Document extract](../../document/document-extract/README.zh.md)——PDF、Word 及其他办公文件的文本。
- [Aeven folder sync](../../sync/aeven-folder-sync/README.zh.md)——在本设备上找到另一台设备文件的位置。

-----

<a id="model-experience"></a>
## 模型体验

无。该服务为 Created 页面读取已存储的 Session 日志和文件；它不向 Session 日志追加任何内容，也不改变任何模型请求。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **扩展名表是固定的**——无论 Session 生成了什么，电子表格、数据文件、压缩包、音频和源代码都不会列出。
- **由脚手架模式未涵盖的命令启动的应用不会列出**——例如用 `cp` 复制或用 `git` 克隆的模板，除非其 `package.json` 由文件工具创建。
- **未声明的命令输出只在指定情形下列出**——shell 命令写入但未声明的文件，只有当回复通过本轮次调用提到过的路径指名它，或它是本 Session 所写 skill 源文件旁的导出文件时，才会列出。
- **缺失的页面没有可显示的副本**——其已存储副本缺少加载所需的文件夹，因此即使日志存储了它，在本设备上被删除或移动的页面也会从列表中消失。
- **在另一台设备上删除的文件在本机仍被列出**——本设备无法区分已删除的文件与它从未持有的文件，因此只要图片还在，卡片就保留。
- **Host 启动后的第一次列表调用不从内存作答**——保存的应答不写入磁盘。
- **另一台设备上的删除通告较晚**——另一台设备持有的文件在其记录到达时通告，而该设备在扫描或轮次之后才写入记录，因此在那里于 Aeven 之外删除的文件会保留在列表中，直到该设备的下一次扫描。
- **搜索可能落后于新工作**——Session 只有在其日志存储后才会被索引；没有 `searchFile` 时每次重启都会重建索引，期间搜索返回 `complete: false`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布运行时不变式伴生入口，因为列表和搜索索引都从同一个来源推导——已存储的 Session 日志及其指名的文件——并从中重建；不存在可供比较的独立第二观察。
