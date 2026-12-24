---
description: "面向部署方与维护者的 SQLite FTS5 会话历史全文搜索后端，用于选择、配置或排查查询服务之上的全文搜索。"
kind: "package-reference"
---

# @aeven/session-query-sqlite

[English](README.md) | 中文

## 概述

`avn-session-query-sqlite` 用 SQLite FTS5 索引搜索会话历史，返回按会话分组或会话内排序、游标分页的结果。与 `avn-session-query` 一起挂载，即可同时获得全文搜索与完整查询表面——精确读取、过滤与追踪。实时会话从内存索引，持久化会话从专用派生索引数据库索引，因此结果始终反映最新状态，且不触碰会话持久化存储。已发布组合以 `openAt: first-search` 启用搜索，使 SQLite 在首次使用内容搜索前保持未打开；`openAt` 也可以改为启动时打开或关闭全文搜索。设置与用法在前；实现内部细节放在下方可折叠的开发者章节中。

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

当组合需要对会话历史进行排序后的全文搜索时——例如 Web 内容搜索或 `/resume` 既往工作检索——挂载本包。常用路径是显式的：挂载插件、给它一个专用数据库路径，然后从代码调用 `ctx.sessionQuery.searchSessions` 或 `searchEvents`。

### 何时选择

当你想对既往会话进行带排序与分页的全文召回时选择它。它与 `avn-session-query` 和会话服务一起使用；持久化后端可选但建议挂载，这样重启后持久化历史仍可搜索。不要把 `path` 指向 session-persistence 数据库——本包拥有独立的派生索引。

### 最小配置

```yaml
- name: '@aeven/session'
- name: '@aeven/session-query-sqlite'
  config:
    path: /absolute/path/to/session-search.db
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `path` | 必填 | 专用派生索引 SQLite 路径，或 `:memory:`；POSIX 上缺失的路径会以仅所有者可访问的方式创建 |
| `openAt` | `startup` | `startup` 在激活时打开；`first-search` 把 SQLite 模块推迟到首次搜索；`never` 关闭全文搜索，继承的读取保持可用 |
| `warmAfter` | 未设置 | 激活后多少毫秒在后台打开并对账索引；未设置时由首次搜索完成该工作 |
| `journalMode` | `wal` | `wal`、`delete`、`truncate` 或 `persist`。索引始终以 `synchronous = NORMAL` 运行，因为它可以从会话日志重建，无需每次提交都 fsync |
| `busyTimeout` | `5000` | 共享索引文件时，语句等待其他进程写锁的毫秒数 |
| `defaultLimit` | `20` | 请求省略 `limit` 时的分页大小 |
| `maxLimit` | `100` | 接受的最大请求分页大小 |
| `snippetChars` | `240` | 按 Unicode 码点计算的最大 snippet 长度 |
| `prefixMinChars` | `3` | 最后一个查询 token 也按前缀匹配所需的最少字符数；`0` 关闭前缀匹配 |
| `readWindowMax` | `50` | 继承的 `readEvent()` 的 `before`/`after` 原始事件数上限 |
| `persistedInspectConcurrency` | `4` | 继承批量读取的并发持久化日志检查数 |
| `compactAfterDeletedShare` | `0.25` | 自上次压实以来被删除的已索引持久化文档（含会话改写）所占比例，达到后索引在后台合并其全文段；`0` 关闭压实 |

生成的[配置目录](../../../docs/config-catalog.zh.md#aevensession-query-sqlite)是每个受支持字段及其 JSDoc 的穷尽式真源。

### 搜索行为

`searchSessions` 搜索整个语料库，并按每个会话匹配最强的事件分组结果；`searchEvents` 搜索一个逻辑会话。查询匹配包含其全部 token 的文档，顺序不限；最后一个 token 达到 `prefixMinChars` 个字符后，也匹配以它开头的更长 token，因此用户输入 `rele` 时就能找到 `release`。首尾空白会被移除、内部空白会被规范化，引号、`OR`、`NEAR` 和 `*` 等 FTS5 语法被视为数据，绝不作为可执行查询语法：每个 token 都被单独加引号。元数据过滤器（会话 id、cwd、创建时间、父级、可用性、事件 seq/时间/类型/表层）在排序前缩小结果。默认搜索全部 `current`、`shadowed` 与 `log-only` 事件；传入表层过滤器可缩小范围。

排序是确定性的，并在同一尺度上比较实时文档与持久化文档：完全短语 span（token 相邻且按顺序）更多的在前，然后 token 命中更多的在前，再然后文档更短的在前，事件时间、会话 id 与 seq 打破平局。不使用 FTS5 `bm25()`，因为它的分数依赖各表自身的统计，无法在持久化表与实时表之间比较。结果携带按 `snippetChars` 个 Unicode 码点截断的纯文本摘录，没有提供方专用数值分数。分页通过不透明 `SessionSearchCursor` 延续，游标绑定到规范化后的确切请求；相关语料库变化时游标变为陈旧（`SESSION_QUERY_STALE_CURSOR`），会话内游标可在不相关会话变化后延续，跨会话游标则不能。

`unicode61` tokenizer 匹配 token 与短语，而非任意子字符串：`AI` 不匹配 token `BRAID`。汉字、假名与韩文字符按每个字符一个 token 索引，查询中每段连续的此类字符按短语匹配，因此 `记忆` 能找到 `长期记忆系统`，但找不到这两个字符分开出现的文本。需要执行字面、空白灵活的字符串子串扫描时，使用带 `text` 子句的 `ctx.sessionQuery.filterEvents()`。

### 何时推迟或关闭搜索

使用 `openAt: first-search` 时，服务在不导入 `node:sqlite`、不打开索引的情况下激活，把 SQLite 的实验性警告推迟到首次实际搜索；无效数据库让首次搜索失败，而不是服务激活失败。`warmAfter` 把首次打开与对账移到激活后指定毫秒数的后台过程；其间到达的搜索等待该过程而不重复它，关闭服务会在其下一步取消它，失败的过程会记录日志并留给下一次搜索。使用 `openAt: never` 时，全文搜索对该部署关闭：`searchSessions` 与 `searchEvents` 在任何请求规范化之前就以 `SESSION_QUERY_SEARCH_DISABLED` 失败，而继承的全部精确读取、过滤与追踪保持可用。设置服务存在时，提供方注册 `session-query-sqlite` 并实时应用 `openAt` 变化：`never` 会阻止新的搜索，但不会关闭已经打开的索引；`first-search` 会启用下一次搜索。请求超过编译谓词预算（跨会话 14 个组合谓词、会话内 13 个）或 SQLite 可移植的 32,766 绑定上限时，会在准备语句前以 `SESSION_QUERY_INVALID_FILTER` 失败。

### 失败与恢复

带类型的 `SessionQueryError` 失败携带稳定代码：搜索配置为关闭时 `SESSION_QUERY_SEARCH_DISABLED`；索引无法打开或对账时 `SESSION_QUERY_INDEX_FAILED`；搜索目标不存在时 `SESSION_QUERY_SESSION_NOT_FOUND`；语料库在分页之间变化时 `SESSION_QUERY_STALE_CURSOR`——请重试完整的搜索调用；游标不属于该请求时 `SESSION_QUERY_INVALID_CURSOR`。取消在索引操作之间被尊重；已在索引线程上运行的操作会先运行完毕。该线程意外停止时，它持有的搜索以 `SESSION_QUERY_INDEX_FAILED` 失败，下一次搜索会重新打开索引。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释后端背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本后端建立在一个分离与四项承诺之上：

- **派生索引，绝不动源存储。** FTS 行存放在专用可丢弃数据库中；这里的代码从不打开 session-persistence 数据库。
- **实时优先的观察。** 一个串行化状态机比较持久化快照修订，只检查新增或已更改日志，并在一个事务中对账，因此搜索反映最新的稳定状态。如果会话在重试期间持续变化（例如在服务多个账户的 Host 上），搜索会以最后一次尝试作答——它截至其第一次列举时是正确的——而不是失败。
- **一个线程持有数据库。** 每条 SQLite 语句都在服务打开索引时启动的工作线程上运行，因此搜索、为长日志建立索引以及压实步骤都不会占住 Host 的事件循环。构建文档并把它们复制到该线程在 Host 上按几毫秒的步骤进行。
- **世代绑定的游标。** 每次语料库变化都会递增世代；游标携带其创建时的世代，宁可陈旧失败也不返回偏移后的页面。
- **token 即数据。** 调用方查询的每个 token，或作为一个短语的每段 CJK 字符，都被加引号，查询语法保持惰性；保留的高亮标记与 CJK 分隔符在索引前从文档中剥离。

设计历史记录在 [SQLite FTS5 会话搜索笔记](../../../.agents/notes/implemented/feature/2026-07-10-sqlite-session-query-provider.zh.md)与[统一服务决策](../../../.agents/notes/archived/architecture/2026-07-23-unified-session-query-service.md)中。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务：配置、openAt 生命周期、串行化对账、游标 |
| [`src/index-worker.ts`](src/index-worker.ts)、[`src/worker.ts`](src/worker.ts) | 索引线程的 Host 侧，以及该线程的入口与两者之间的消息 |
| [`src/index-database.ts`](src/index-database.ts) | 数据库连接：索引写入、匹配计数、排序、高亮、压实步骤 |
| [`src/query.ts`](src/query.ts) | 请求规范化、参数化谓词、谓词与绑定预算 |
| [`src/text.ts`](src/text.ts) | 保留字符、CJK 分隔、匹配表达式、摘录 |
| [`src/schema.ts`](src/schema.ts) | 数据库 schema、application id 归属、原地重置、仅所有者文件创建 |
| — | 不发布运行时不变式伴生入口；边界在每次串行化查询时校验。 |

### 索引生命周期

持久化 FTS 行存放在专用派生数据库中并跨重启保留；实时会话使用连接本地 TEMP 表，遮蔽同一会话的持久化基库，并在实时所有者脱离后再次显示基库。两类表都在数字 `seed_length` 中保留精确继承切点；重建的 header 只公开 `isSeeded`。实时 fingerprint 由 header 与该继承切点组成，实时行记录其已索引的日志长度；持久化行保留其来源修订。未变化的实时会话不会被再次读取，增长后的会话只索引追加的事件，并改写被追加重新分类的较早事件的表层。持久化文档的索引文本以 deflate 压缩存放在 `persisted_doc_texts` 中，约为纯文本的 1/2.3；`persisted_docs` 是外部内容 FTS5 表，只在高亮或删除某些行时，通过以连接的 `session_query_inflate` 函数解压的 `persisted_doc_content` 视图读取这些文本。按会话删除与过滤通过带索引的元数据表按 rowid 定位文档。FTS5 在段合并之前会保留已删除文档的条目，而增长中的会话每次变化都会被改写，因此自上次压实以来的删除数达到已索引文档的 `compactAfterDeletedShare` 时，索引按有界步骤合并其段，每一步都是一次串行化操作，其后先运行等待中的搜索，并在 FTS5 报告无可合并内容时重置计数。匹配数取自词元位置、按 FTS5 高亮规则合并后的区段；多词元短语把后续每个词元的位置一次读入带键的 TEMP 表，再由首个词元的位置查找，并且只对一页返回的行调用 `highlight()`。每次搜索执行一次串行化观察：列出持久化快照、把逐会话修订与已索引行比较、只检查新增或已更改日志并在读取时各自以独立事务提交，然后在运行查询前于一个事务中提交实时会话与删除变更。重复查询与不变的重新打开不会检查任何内容；切换存储或观察到新增、已更改、已删除或经外部修复的来源时，会在下次稳定观察时对账。未通过校验的存储日志不进入索引，每个修订只警告一次，因此其他会话仍可搜索；其修订变化后会被重新读取。中止或失败的搜索保留其已提交的每个持久化日志，下一次搜索从该处继续。

### Schema 归属

数据库携带 application id 与 schema 版本 13。打开时拒绝其他应用程序拥有的文件或规范数据库，拒绝未知用户表；只有已识别的不兼容派生 schema 才会原地重置——因此不相关或 session-persistence 数据库绝不会被触碰。在 POSIX 文件系统上，缺失的目录与数据库文件以仅所有者可访问的方式创建（进程 umask 前为 `0700` 与 `0600`）。索引同一会话存储的多个进程可以共享一个派生索引路径：行按来源修订作键，写入者彼此最多等待 `busyTimeout`，存储的世代在写事务内推进，跨会话游标包含存储的世代。TEMP 遮蔽状态由连接持有。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享查询服务逐步进入类型级约定与设计证据。

- [会话查询子系统参考](../../../docs/subsystems/session-query.zh.md)——本后端实现的完整类型级约定。
- [avn-session-query](../session-query/README.zh.md)——服务定义：本后端继承的精确读取、过滤与追踪。
- [avn-tool-session-query](../tool-session-query/README.zh.md)——调用这些搜索方法的面向模型消费方。
- [SQLite FTS5 会话搜索](../../../.agents/notes/implemented/feature/2026-07-10-sqlite-session-query-provider.zh.md)——搜索语义、对账与 tokenizer 决策。
- [JSONL 会话持久化](../../session/session-persistence-jsonl/README.zh.md)——本可丢弃索引观察的权威 Session store；其 root 必须与本包的数据库路径分开。

-----

<a id="model-experience"></a>
## 模型体验

无，因为该搜索后端只向调用方返回命中，且不注册任何面向模型的内容。

#### KV Cache 影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本包何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是通用 SQLite 对比或任务积压。

- **无调用方授权**——这是上下文范围内的可信服务；模型工具或 UI 必须强制执行自己的访问策略。
- **一次一个操作**——搜索、索引与压实步骤共用一个线程和一个连接，因此搜索会等待它之前的操作，且已在运行的语句无法被中断。
- **Token 召回，而非任意子字符串**——`unicode61` tokenizer 不会匹配更大 token 中的子字符串；对字面扫描使用 `filterEvents()`。CJK 文本按构造是例外：每个字符都是一个 token。
- **schema 升级会重置共享索引**——更新 schema 版本的构建会原地重置该文件，仍在共享它的旧进程在重启前搜索失败；共享同一路径的进程还必须索引同一会话存储。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放设计问题与尚未决定的探索方向。它明确不具权威性——已交付的行为、限制与既定理由以上文、包代码和相关 Agent Note 为准。

#### 未来：其他 tokenizer 与搜索提供方

`unicode61` tokenizer 的选择以索引体积与双字符 token 支持换取子字符串召回；trigram 备选方案曾被测量并否决。切换 tokenizer 或增加另一个搜索后端会改变索引召回，并需要各自的对账与世代方案。

</details>
