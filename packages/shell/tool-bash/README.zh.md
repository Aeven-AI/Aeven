---
description: "面向模型的 bash 工具，供选择、配置或排查一次性命令执行、后台任务与沙箱升权的使用者与维护者阅读。"
kind: "package-reference"
---

# @aeven/tool-bash

[English](README.md) | 中文

## 概述

`avn-tool-bash` 为 agent 提供 `bash` 工具，通过已挂载的 shell 执行器运行命令并返回 stdout、stderr 与退出标记。每次调用都运行在全新 shell 中——cwd、变量或函数都不会保留——而 `run_in_background` 把长时间运行的命令变成后台任务，agent 用 `job_output` 收集、用 `job_kill` 停止；前台调用超过 `detachAfterMs` 后也会自行变成这样的任务，因此没有任何命令会占住对话。每次调用都运行在来自 `avn-shell-env` 的受管 `AVN_*` 环境中；在沙箱执行器下，被拒绝的命令可以携带更宽的 `sandbox_permissions` 模式和一句 `justification`，经用户审批后在同一轮次内重试一次。非零退出只会被报告、不会失败，因此由 agent 决定如何应对。请与 `avn-bash-local` 或 `avn-bash-sandbox` 等执行器提供方以及 `avn-shell-env` 插件一起挂载。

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

在 agent 需要运行 bash 命令的任何组合中加载本插件：一旦挂载执行器提供方与 `avn-shell-env` 注册表，它就注册 `bash` 工具，并在 `tools`、`shell`、`systemPrompt` 与 `shellEnv` 服务就绪之前保持等待。

### 最小配置

常用路径是执行器提供方、环境注册表与本工具；当 agent 需要后台运行命令时，再添加任务运行时。

```yaml
- name: '@aeven/bash-local'
- name: '@aeven/shell-env'
- name: '@aeven/tool-bash'

# Optional: background jobs
- name: '@aeven/jobs-local'
- name: '@aeven/tool-jobs'
```

两个配置字段覆盖后台支持。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enableRunInBackground` | `true` | 暴露 `run_in_background`；为 `false` 时拒绝强制后台调用，前台调用始终等待 |
| `detachAfterMs` | `20000` | 前台命令在被交还为后台任务之前允许运行多久 |
| `shareOutputFiles` | `false` | 将工作区内生成的 `output_files` 存为附件并在调用处展示，以相对于工作区的路径记录它们，并拒绝工作区之外的声明路径；需要 `ctx.attachments` |
| `detectOutputExtensions` | PDF、办公、iWork、图片、HTML、音频、视频 | 未声明 `output_files` 的前台命令会检查的文档扩展名（不含点）；为空则关闭该检查 |
| `detectDocumentExtensions` | PDF、Office、iWork、ePub | 不带点的扩展名；即使命令文本未提到，该检查也会在命令工作的文件夹中关注这些类型；为空时关闭这一部分 |
| `detectOutputMaxEntries` | `5000` | 该检查在命令前后最多访问的条目数 |
| `detectAppBuildOutputs` | `dist`、`build` | 相对于应用文件夹的文件夹，构建会把 `index.html` 写入其中；命令在含有 `index.html` 的文件夹中，或在没有该文件但 `ctx.appProjects` 可运行的项目（如 TanStack Start 或 Expo 应用）中工作，并使其中某个构建页面新建或变化时，会把该文件夹自身的 `index.html` 记录为已修改，不保存副本；这类命令在该文件夹中，或在会话工作区之下由命令文本提到的应用文件夹中（隐藏文件夹、`node_modules` 与这些构建文件夹除外）新建或修改的文件会以 `source: true` 记录为应用的源文件，同样不保存副本，因此应用卡片会把它们列入已更改的文件；为空则关闭此检查 |
| `copyOutputFiles` | `false` | 将生成的每个 `output_files` 文件（含图片）（无论是否在工作区内）复制一份存为附件，只记录在其 `producedFiles` 条目上，供账户的其他设备打开；调用处不展示，模型看到的结果不变。需要 `ctx.attachments`，使用单次调用和单个对话的上限，不能与 `shareOutputFiles` 同时启用 |
| `escalationSkillScripts` | `[]` | 无需询问即可按请求提升沙箱权限运行的技能脚本：`{ skill, script, finalArgs }`。只有完全符合 `[cd <dir> && ] node <script> <arg> <arg> <final>` 的命令才符合条件：各个记号为普通或双引号字符串（不含 `$`、反引号或反斜杠），脚本解析为来源为 `custom` 或 `bundled` 的技能资源目录中的该文件，且最后一个参数在允许范围内；其他任何权限提升仍会询问。桌面组合列出了简历和演示文稿导出器的 Pages 与 Keynote 转换 |
| `shareMaxFiles` | `10` | 单次调用最多共享的生成文件数 |
| `shareMaxBytes` | `104857600` | 单次调用最多共享的字节数 |
| `shareMaxSessionBytes` | `524288000` | 一个对话在所有调用中最多共享的字节数，按其日志统计 |
| `shareLedgerDirectory` | 无 | 存放按账户每日共享总量的 Host 目录，受限命令无法访问 |
| `shareMaxAccountBytesPerDay` | `2147483648` | 一个账户每个 UTC 日在其所有对话中最多共享的字节数；需要 `shareLedgerDirectory` |

生成的[配置目录](../../../docs/config-catalog.zh.md#aeventool-bash)是每个受支持字段及其 JSDoc 的穷尽式真源；生成的[工具目录](../../../docs/tool-catalog.zh.md#aeventool-bash)携带完整参数 schema。

### 运行命令

工具执行 `bash -c <command>` 并返回合并后的输出。命令每次调用都运行在全新 shell 中，因此状态从不保留——请传 `workdir` 而不是 `cd`。非零退出以 `[exit code: N]` 报告给 agent 解读，而不是作为工具错误抛出。主动语态的 `description`（5–10 个词）在 UI 中标注该调用；`timeoutMs` 覆盖执行器的默认值与上限。超出执行器流上限的输出会被截断为尾部，完整输出保存到 spill 文件并报告其路径。

生成交付文件的命令声明 `output_files`，路径相对于 `workdir` 解析。文件系统提供者在前台命令执行前后检查每个路径；新建或修改的普通文件连同创建状态进入持久的 `producedFiles` 结果元数据；命令执行前为空的文件（例如之前失败的写入留下的文件）算作新建。命令对应用自身代码的更改按 `detectAppBuildOutputs` 所述的方式找出，以 `source: true` 记录在声明的文件旁。已创建／已编辑文件块消费这些元数据，不按扩展名过滤，覆盖 PDF、Microsoft Office、OpenDocument 和 iWork 文件。缺失或未变化的路径不列出。声明输出会禁用自动转为后台任务，也不能与 `run_in_background` 同用；命令保留正常超时。使用该参数的组合必须挂载文件系统提供者。启用 `shareOutputFiles` 时，会话工作区之外的声明路径在任何查找之前即被拒绝，工作区内生成的每个文件都存为附件，其 `producedFiles` 条目记录附件 id：图片在调用处内联显示，其他文件在调用处供下载，结果文本告知模型用户已能看到它们，并列出未共享的文件及原因。启用 `copyOutputFiles` 时，每个生成的文件（含图片）无论是否在工作区内都存为文件附件，其 `producedFiles` 条目记录附件 id，并以 `copy` 记录完整引用；会话同步把该附件带到账户的其他设备，由于日志引用了它，这些设备的附件路由会提供它。超出上限的文件不保留副本。桌面组合通过 `avn-web-app` 启用该选项，Aeven Web 的生成文件列表从这份副本下载文档。

对于 HTML 输出，将 `app_entry` 设为最终预览路径，并在 `reference_files` 中列出参考页或源页面。每条路径必须与 `output_files` 中的条目完全一致，且两者不能重叠。只有经验证的新建或修改文件才会在结果中携带 `appEntry`。

未声明 `output_files` 的前台命令，会被视为声明了它新建或修改的每个受关注类型的文件。受关注的位置有两处。会话工作区按广度优先列出，最多 `detectOutputMaxEntries` 个条目，跳过隐藏目录和 `node_modules`，关注命令文本提到的 `detectOutputExtensions` 扩展名。命令工作的文件夹——它的 `workdir`、命令中每个 `cd` 进入的目录，以及命令以受关注扩展名提到的每个路径所在的文件夹（展开 `~`、`$HOME` 和 `$PWD`）——只列出一层，关注这些提到的扩展名以及所有 `detectDocumentExtensions` 扩展名。这些文件夹在工作区之外也计入，但 `shareOutputFiles` 除外，因为其读者不得了解 Host 的其他文件夹；系统临时文件夹和工作区内隐藏文件夹下的文件夹从不关注，而本身位于隐藏文件夹下的工作区（如共享项目的文件夹）照常关注。未提到的非文档类型文件（例如为检查 PDF 而渲染的页面预览）不计入。这覆盖了模型在会话旁的项目文件夹中把 `letter.html` 打印成 `letter.pdf`，或导出脚本在 `deck.html` 旁写出 `deck.pptx`，却没有列出输出的情况：它们进入 `producedFiles`，并像声明的文件一样被存储，因此已创建文件块显示它们，而不是文件工具写出的 HTML。命令直接在其 `workdir` 或所进入的目录中新建或修改的网页，以及该目录不是应用时其中某个 `detectAppBuildOutputs` 文件夹的 `index.html`，在命令既未提到它也未写出文档时，会以 `built: true` 记录，不存副本，因此由自身脚本从 `src/` 构建 `game.html` 的项目仍能指明其页面；读者只用它来选择应用卡片的预览。检测保留自动转入后台：通过 `run_in_background` 或因超过 `detachAfterMs` 而交给后台作业的命令同样受到监视，命令退出后，其作业的结果列出它写出的文件，只有路径，不存副本。没有生成受关注文件的命令，结果保持不变。

### 后台运行长时间命令

传入 `run_in_background: true` 会立即返回 job id，不应用超时；命令继续运行，agent 同时处理其他事情。agent 用 `job_output` 读取输出（除非 `wait: true`，否则非阻塞）、用 `job_list` 列出任务、用 `job_kill` 停止任务；完成的任务会在会话内通知拥有它的 agent。命令写出的文件（按上文的监视找出），例如后台构建写出的应用页面，随结算后第一次读取一起交出，因此已产出文件行和应用卡片随那次读取显示它们。后台支持需要挂载通用任务运行时（`avn-jobs-local`）及其控制工具（`avn-tool-jobs`）。

### 超过阈值的前台调用

挂载任务运行时后，前台调用同样携带 `detachAfterMs`。到点仍在运行的命令按与显式后台启动完全相同的方式交还：工具返回 `kind: 'background'`，带 `detached: true` 与已耗阈值，把实时进程注册到 `ctx.jobs`，模型继续本轮工作而不再等待。交接前的输出不会丢失——执行器从不消费它收集的内容，因此 `job_output` 从第一个字节就能读到。

执行器超时的语义保持不变，先到者生效：阈值先到则交还进程且之后不再有超时；`timeoutMs`（或调用方 abort）先到则照旧杀掉命令并报告 `timedOut`。没有任务运行时就不会请求阈值，前台行为保持不变。

### 沙箱执行与升权

当已挂载的执行器约束命令（例如 `avn-bash-sandbox`）时，被阻止的文件操作会报告为 `[sandbox: file access denied under <mode> mode]`——这是策略拒绝，不是命令失败。模型随后可以在同一轮次中用 `sandbox_permissions`（满足需要的最窄更宽模式）与一句 `justification` 重试完全相同的命令一次；该重试引发的审批提示就是用户同意的方式。升权绝不能预先推测：没有真实拒绝依据的请求，或没有严格宽于当前模式的请求，会在不运行任何东西的情况下失败关闭，被拒绝的升权对该命令即为最终结果。

### 可能出什么问题

没有执行器提供方的组合永远不会激活该工具。没有任务运行时的后台调用会以 `background jobs unavailable: load @aeven/jobs and @aeven/tool-jobs` 失败；没有沙箱执行器时的 `sandbox_permissions` 会以 `sandbox_permissions is not available in this composition (no sandboxing executor to escalate)` 失败。`enableRunInBackground: false` 会移除该参数，并在执行时拒绝强制后台调用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释工具背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **shell seam 的模型侧消费方。** 本工具是 bash 能力的 Consumer 角色：它注册 `bash` schema、渲染结果并解析每次调用的策略，进程机制归执行器 seam 所有。
- **请求只来自命名参数。** 工具从不暴露 `stdin`、`env` 或 `stdoutMaxBytes`；它只用命令／workdir／超时／信号字段加上注册表收集的 `avnEnv` 构建每个请求，因此模型提供的键无法替换受管值（[bash stdin/env Agent Note](../../../.agents/notes/implemented/architecture/2026-06-30-bash-stdin-env-trusted-plugin-api.zh.md)）。
- **非零退出只报告、不失败。** 只有基础设施故障（spawn 错误、中止）才会作为工具错误暴露；模型解读退出码与标记。
- **后台工作归任务运行时。** 后台调用把进程句柄注册到 `ctx.jobs`；job id、所有权、完成通知与释放都是运行时的职责，本工具只把 bash 退出与沙箱事实映射为任务输出。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：工具注册、提示词区段、参数校验、升权、请求组装 |
| [`src/background.ts`](src/background.ts) | 把已结算的后台进程映射为通用任务结果词汇 |
| [`src/render.ts`](src/render.ts) | 模型侧结果文本：流、标记、截断通知 |
| — | 不发布运行时不变式伴生入口；执行关系归能力 seam 所有。 |

### 请求解析

工具在 `ctx.shell.resolve()` 运行前解析 workdir：显式的相对 `workdir` 相对会话 cwd 解析，沙箱策略的规范化 workspace root 优先，使约束与启动使用同一身份。沙箱策略通过 `ctx.sandboxPolicy` 按调用解析；升权请求在任何执行前经由 `ctx.approval`，若执行器会约束命令却没有挂载策略服务，工具在加载时失败。

### 渲染故事

结果文本为 stdout，然后是带标记的 `[stderr]` 区段，再是条件标记：截断通知、沙箱拒绝（组合声明升权时附带同轮次升权提示）、超时、信号与退出码——每个占一行。退出标记同时充当 UI 卡片的退出状态 pill：`avn-shell` 共享的 `parseExitStatus` 会从输出体中消费它，因此回放显示 pill 而不重复标记。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从 shell 家族逐步进入执行器 seam、任务运行时，以及行为背后的决策笔记。

- [shell 包映射](../README.zh.md)——bash 能力家族及其角色。
- [Bash 执行器子系统](../../../docs/subsystems/shell.zh.md)——请求／spec 词汇、结果与后台进程。
- [shell-env](../shell-env/README.zh.md)——每次调用都会收到的受管 `AVN_*` 环境。
- [tool-jobs](../../jobs/tool-jobs/README.zh.md)——后台运行的 `job_output`、`job_list` 与 `job_kill` 控制。
- [bash stdin/env Agent Note](../../../.agents/notes/implemented/architecture/2026-06-30-bash-stdin-env-trusted-plugin-api.zh.md)——为什么工具不暴露 stdin 或 env。
- [沙箱 Agent Note](../../../.agents/notes/implemented/feature/2026-07-06-sandbox.zh.md)——升权与模式切换的理由。
- [生成的工具目录](../../../docs/tool-catalog.zh.md#aeventool-bash)——`bash` 参数 schema 的确切内容。
- [生成的配置目录](../../../docs/config-catalog.zh.md#aeventool-bash)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词

#### 模型看到什么

该插件注册 scope 中的每次请求都在 first-party 顺序 1000 处包含以下 bash 指引。策略归属方通过其缓存安全的运行时上下文贡献当前沙箱状态，而不修改本区段。按 scope 限制工具可以隐藏 schema，却不会移除这个独立注册的区段。

##### Bash 指引

```markdown
Check the [exit code: N] marker on every bash result; investigate failures before moving on.
```

#### Token 影响

插件激活期间，每次请求都会产生少量固定的输入 token 开销，不随沙箱模式或模式切换而变。

#### KV Cache 影响

只要注册 scope 与提示词文本不变，前缀就保持稳定。插件激活或释放可能使从该提示词区段起的复用失效；沙箱模式切换不会。

### 工具 schema

#### 模型看到什么

模型会看到生成的 [`bash` schema](../../../docs/tool-catalog.zh.md#aeventool-bash)。仅当本生产方启用 `run_in_background` 时，该字段才会出现；仅当已挂载执行器声明支持沙箱时，`sandbox_permissions` 和 `justification` 才会出现。按 agent（智能体）scope 限制工具可以移除该 agent 的定义。

#### Token 影响

工具可见的每个请求都会产生固定 schema 开销；沙箱支持会增加升权字段及其条件说明段落。

#### KV Cache 影响

只要可见性、后台支持与执行器沙箱能力不变，前缀就保持稳定。限制、配置或执行器发生变化时，可能从首个变化的工具定义开始使复用失效。

### 前台结果

#### 模型看到什么

renderer 输出依数据而定的 stdout 尾部，再输出可选的 `[stderr]` 和 stderr 尾部。没有输出时，它精确输出 `(no output)`。条件行精确为 `[output truncated; full output: <path-or-(unavailable)>]`、`[sandbox: file access denied under <mode> mode]`、`[timed out after <timeoutMs>ms]`、`[killed by signal: <signal>]` 与 `[exit code: <exitCode>]`；沙箱升权与 runner 故障行原文列于 [`avn-bash-sandbox`](../bash-sandbox/README.zh.md)。启用 `shareOutputFiles` 时，声明或检测到的输出被共享的调用会追加 `Shared <n> produced file(s) with the user at this call (images inline, other files as downloads); do not repeat or embed them in your reply.`，并为每个未共享的文件追加一行 `Not shared: <path> — <reason>`。

#### Token 影响

调用前的结果 token 为零。输出按流设界，而每行已发出的内容在压缩（compaction）前保留于历史。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 后台任务上下文与结果

#### 模型看到什么

启动会精确返回 `started background job <jobId>`。本生产方会向通用任务运行时提供增量进程输出、可选的 `[some output was dropped from memory; full output: <paths-or-(unavailable)>]`、命令被沙箱拒绝时与前台结果相同的拒绝行和升权行（在其输出之后给出一次），以及 `exit code: <exitCode>` 或 `signal: <signal>` 等终止详情。[`avn-tool-jobs`](../../jobs/tool-jobs/README.zh.md) 负责模型可见的状态行、完成通知、列表和取消响应。

#### Token 影响

启动确认很小且会被保留；收集到的输出依数据而定，受执行器流缓冲设界。消费性读取不会重复先前输出。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

### 工具错误

#### 模型看到什么

验证与策略失败统一为 `Error: <message>`。本包的稳定消息包括 `invalid command: expected a non-empty string`、`invalid description: expected a non-empty string`、`invalid timeoutMs: expected a positive number, got <value>`、升权配对失败、`run_in_background is disabled for this deployment (enableRunInBackground: false)`、`background jobs unavailable: load @aeven/jobs and @aeven/tool-jobs`、`sandbox_permissions is not available in this composition (no sandboxing executor to escalate)`、审批不可用／拒绝／取消变体，以及 `tool call aborted`。

#### Token 影响

只有失败调用会增加这些保留 token；升权被拒时命令不会运行，因此不会添加命令输出。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使现有 KV-cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明工具何时不合适或需要特别小心。它们是当前包约束，不是任务积压。

- **回放的退出 pill 从结果文本解析**——输出最后一行恰好是 `[exit code: N]` / `[killed by signal: …]` 时，会话回放会显示错误的 pill 并从卡片正文丢失该行，因为解析把它当作要消费的标记；这是仅影响显示的已知残留。
- **`bash` 工具不参与 `timeout-policy` 预算**——它保留执行器自有的 `BASH_TIMEOUT` 路径，见[工具调用超时策略 Agent Note](../../../.agents/notes/implemented/architecture/2026-07-07-tool-call-timeout-policy.zh.md)。
- **后台进程没有执行器超时**——工作不再需要时，调用方必须使用 `job_kill`，或依赖持有者／服务的释放。被交接的前台进程归入同一类：释放工具调用的 deadline 正是它能继续运行的原因。
- **阈值只通过 `runDetachable` 生效**——`ctx.shell.run` 对所有既有调用方保持“已结算结果”的约定，因此想要交接的调用方必须按名称请求它；否则两种行为只能合为一个方法，并把 `run` 的类型对所有调用方放宽。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
