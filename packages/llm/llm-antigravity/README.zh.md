---
description: "把 Google Antigravity 作为可选的 LLM 路由：按需检测或安装官方 agy CLI，并在用户的 Google 订阅上驱动 ACP 会话。"
kind: "package-reference"
---

# @aeven/llm-antigravity

[English](README.md) | 中文

## 概述

`avn-llm-antigravity` 注册一条 `antigravity` LLM 路由，其模型通过 Google 官方的 Antigravity CLI 运行。选用其中某个模型的对话会驱动属于自己的 `agy acp` 会话（该 CLI 基于 JSON-RPC stdio 的 Agent Client Protocol 服务器），使用用户本人的 Google 账号登录，并在该对话的项目文件夹中运行。Antigravity 自己的系统提示与工具都会生效；Aeven 为该对话提供的工具，例如已连接的账户、技能、应用内浏览器与待办面板，通过 `aeven` MCP 服务器到达它。文本与思考随到随显，Antigravity 发起的每个工具调用都显示为带有其返回结果的工具卡片，它提出的每个权限询问都通过审批提示交给用户。该 CLI 不属于 Aeven 安装包：路由会检测已安装的 `agy`，或在用户于设置中连接 Antigravity 时下载并校验官方二进制。当你希望用户在 Aeven 中使用 Google Antigravity 订阅时，选择它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

Web 应用 bundle 以 `llm-antigravity` 挂载该路由。CLI 安装并登录后，它的模型出现在模型选择器的 **Antigravity** 分组下，对话选择其中某个模型即切换到 Antigravity。选择器的“推理等级”一行提供 `agy models` 为所选模型列出的推理等级；选中的等级从下一次请求起作用于该对话的会话。托管 bundle 只在 `AVN_HOSTED_SANDBOX=1` 时挂载该路由，并设置 `accounts: true` 与 `sandboxed: true`：每个已登录账户拥有自己的登录、模型选择与会话，每个 `agy acp` 都在该账户的沙箱 jail 中运行。

### 安装与登录

该路由运行它找到的第一个 `agy`：配置了 `binaryPath` 时用它，其次是 Aeven 在 `managedDir` 中的托管副本，然后是 `~/.local/bin`（Windows 上为 `%LOCALAPPDATA%\agy\bin`）与 `PATH`。未安装时，订阅分组中由 `avn-subscription-auth` 绘制的 Antigravity 卡片会提供安装：路由从 `manifestBaseUrl` 获取该平台的 Google 发布清单，下载归档，校验其 SHA-512 摘要，并把二进制安装到 `managedDir`。卡片也可以再移除该托管副本；Aeven 之外安装的二进制不受影响。

卡片通过本包提供的 `antigravityAccount` 服务登录与退出。登录运行 `agy login`，它在默认浏览器中打开 Google 登录页；使用 `--no-browser` 时（托管 Host 总是如此），路由捕获 CLI 打印的 OAuth URL，卡片将其显示为链接，用户再把授权码粘贴回来。退出运行 `agy logout`。卡片还列出 `agy models` 报告的模型（每个模型一个复选框）以及 `agy usage --json` 报告的额度窗口；这两项读取都不会调用模型。CLI 尚未登录的对话会以指向 Antigravity 卡片的错误结束其回合。

在托管 Host 上，每个账户的 CLI 状态位于其自己的配置目录 `<accountsRoot>/<owner>/.aeven-cli/antigravity`，并作为 `HOME` 传给 CLI。二进制来自 `packages/sandbox/sandbox-jail/host/install-cli-providers.sh`，因此那里会拒绝安装与卸载。

### 配置

| 键 | 默认值 | 含义 |
|---|---|---|
| `route` | `antigravity` | 提供方路由名称。 |
| `displayName` | `Antigravity` | 在模型选择器与设置中显示的路由名称。 |
| `binaryPath` | 未设置 | 在托管目录与 `PATH` 检测之前使用的 `agy` 可执行文件。 |
| `managedDir` | Aeven home 中的 `antigravity/bin` | Aeven 托管 `agy` 的目录。 |
| `manifestBaseUrl` | Google 的 CLI 更新服务 | 提供 `/manifests/<platform>.json` 的基础 URL。 |
| `profileHome` | 未设置 | 单账户 Host 上 CLI 的 Google 登录与状态所用的隔离 `HOME`。 |
| `accounts` | `false` | 按已登录的 Aeven 账户分别保存登录、模型选择与会话。 |
| `accountsRoot` | 未设置 | 存放每个账户配置目录的沙箱账户根目录；未设置时配置位于各账户的 Aeven home 中。 |
| `sandboxed` | `false` | 把 `agy acp` 限制在对话账户的 `ctx.sandbox` jail 中，并通过 Unix socket 提供桥接。 |
| `bridgeRelayScript` | `/opt/aeven-sandbox/shim/aeven-mcp-relay.mjs` | `sandboxed` 为 true 时 jail 内可见的中继脚本。 |
| `bridgeNodePath` | `/opt/aeven-sandbox/bin/node` | `sandboxed` 为 true 时 jail 内可见的 Node.js 可执行文件。 |
| `modelSelectionFile` | Aeven home 中的 `antigravity-model-selection.json` | 保存在设置中被关闭的模型 id 的文件。 |
| `permissionMode` | `default` | 沙箱模式为 `read-only` 的对话所用的 ACP 模式：`default`、`accept-edits`、`auto` 或 `plan`。 |
| `workspaceWritePermissionMode` | `accept-edits` | 沙箱模式为 `workspace-write` 的对话所用的 ACP 模式；取值相同。 |
| `env` | `{}` | 叠加在每个 CLI 已清理的继承环境之上的条目。 |
| `disposeGraceMs` | `3000` | 终止 CLI 进程树之前的宽限时间。 |
| `idleTimeoutMs` | `120000` | 没有活动对话会话多久之后共享的 `agy acp` 进程退出。 |
| `disableTelemetry` | `true` | 以 `--disable-telemetry` 启动 `agy acp`。 |
| `requestImagePixelBudget` | `4194304` | 发送给 Antigravity 的每张图片的总像素预算。 |
| `requestImageMaxBytes` | `1048576` | 每张图片在 base64 展开之前的编码字节目标。 |
| `handoffMaxChars` | `200000` | Antigravity 从另一个模型接手对话时交给它的先前对话的字符数；最早的部分先被舍去。 |
| `handoffToolTextMaxChars` | `2000` | 该对话中每个工具调用参数与每个工具结果的字符数。 |
| `bridgeExcludedTools` | shell、文件、搜索、网页、子代理、计划模式、作业、worktree 与 git 工具 | 从不提供给 Antigravity 的 Aeven 工具，因为它有自己的同类工具，或这些工具服务于另一个模型的循环。 |

### 审批

沙箱模式为 `danger-full-access` 的对话运行 ACP 模式 `auto`。沙箱模式为 `workspace-write` 的对话运行 `workspaceWritePermissionMode`，其他对话运行 `permissionMode`。每次请求都会读取该模式，因此切换对话的权限预设会在下一条消息生效。`agy acp` 发来的每个 `session/request_permission` 都成为该对话的一次 `ctx.approval.request`，关联到它所涉及的工具调用，并提供范围为 `antigravity:<tool>` 的会话内批准。仅允许一次的回答选择 CLI 的 `allow_once` 选项；拒绝，或对话没有审批服务时，选择 `reject_once`。对桥接 Aeven 工具的调用无需询问即被允许，因为每当该工具需要审批时，Aeven 自己的工具流水线会询问用户。

-----

<a id="understand-the-implementation"></a>
## 理解实现

### 源码地图

| 文件 | 负责 |
|---|---|
| `src/index.ts` | 配置、路由的 adapter、按账户的注册表与插件生命周期。 |
| `src/account.ts` | 安装状态、登录、模型发现与选择，以及额度读取。 |
| `src/runtime-installer.ts` | 二进制检测与官方发布版本的校验下载。 |
| `src/acp-client.ts` | 由所有对话会话共享的单个 `agy acp` 进程的 JSON-RPC 客户端。 |
| `src/runtime.ts` | 每个对话一个 ACP 会话：输入选择、恢复、权限路由、桥接挂载、镜像工具、空闲关闭与一次性辅助回答。 |
| `src/session.ts` | 把 ACP `session/update` 通知转换为 Aeven 步骤。 |
| `src/bridge.ts` | MCP 服务器：向 Antigravity 提供 Aeven 的工具，并用 Aeven 循环记录的结果回答每次调用。 |
| `src/tools.ts` | 镜像工具及其卡片。 |
| `src/queue.ts` | ACP 读取器与消费它的请求之间的队列。 |

### 请求流程

第一次对话请求会为该路由（托管 Host 上为该账户）启动一个 `agy acp` 进程，每个对话在其上打开自己的 ACP 会话；在 `idleTimeoutMs` 内没有活动会话时，该进程退出。日志中已有本路由早先助手消息的对话会通过 `session/resume` 恢复那个 ACP 会话，每条消息都在其 replay state 中保存该会话 id；CLI 已不认识的会话会改为打开新会话。运行时只发送自上一条助手消息或工具结果以来用户写下的消息，因为 Antigravity 维护自己的对话。若自本路由上次回答以来另一条路由在该对话中回答过，则用户的消息之前会先发送一条交接消息：自本路由上次回答以来的对话，在 `handoffMaxChars` 内保留最新的部分。

`session/update` 通知以文本、推理与工具调用分片流出。步骤在每个工具调用处或提示回合结束时完成。Aeven 循环把对 Antigravity 自身工具的调用分派给该对话中同名的镜像工具，后者返回 Antigravity 报告的结果，下一次请求继续读取。镜像工具在 Antigravity 第一次使用某个工具名时注册到该对话的 agent scope 中，因此其他对话看不到它。

每个对话的 ACP 会话连接一个名为 `aeven` 的 MCP 服务器：一个使用每对话 bearer 令牌的回环 Streamable HTTP 服务器；在 `sandboxed` 下，则是 jail 内的 stdio 中继，转发到每对话的 Unix socket。它提供该对话的工具，包括延迟加载的 `mcp__*` 连接器与 `skill`，`bridgeExcludedTools` 与该对话的镜像工具除外，每次请求都会刷新。Antigravity 通过 `call_mcp_tool` 调用它们；调用以 Aeven 工具自己的名称流向 Aeven 循环，循环通过其常规流水线（包括审批与卡片）运行它，记录的结果回答该 MCP 调用，先按工具名与参数匹配，否则按工具名匹配。该对话向其他路由发出请求（记录为指名该路由的请求头）时会取消该回合。

辅助请求——会话标题与压缩——以请求的系统提示与对话记录运行一次 `agy -p`。

不发布运行时不变量伴随组件；本包不拥有任何可能被第二个观察结果反驳的关系：每个对话的 ACP 会话、桥接与镜像工具位于其 agent scope 中并随之结束，路由、工具与服务的注册由各自的注册表拥有。

-----

<a id="further-exploration"></a>
## 进一步探索

- [`avn-llm-claude-code`](../llm-claude-code/README.zh.md) — Claude Code 的同类路由；本包沿用其交接、桥接与镜像工具设计。
- [`avn-llm`](../llm/README.zh.md) — 本路由实现的 adapter 契约与流式词汇。
- [`avn-user-approval`](../../interaction/user-approval/README.zh.md) — 权限询问所经过的审批服务。

-----

<a id="model-experience"></a>
## 模型体验

### Antigravity 对话

#### 模型看到的内容

模型看到的是 Antigravity 发送给它的内容：Antigravity 的系统提示、它的工具，以及 `agy acp` 维护的对话。它从 Aeven 对话中接收用户写下的消息及其图片，以及从另一条路由接手对话时的一条交接消息，其中包含那条路由所进行的对话，并指出应用的工具位于 `aeven` MCP 服务器上。它还会收到对话的技能目录以及用户调用的每个技能，它们随用户的消息一起发送，并以一条说明开头：应用的工具（包括 `skill`）在 `aeven` MCP 服务器上调用；在一轮的两个步骤之间记录的目录，或由另一条路由回答的目录，会随用户的下一条消息发送。Aeven 的工具通过 `aeven` MCP 服务器到达它，其说明列出已连接的账户、技能、应用内浏览器、文件视图与待办面板；Aeven 的系统提示以及 Aeven 插件添加的其他上下文都不会到达它。每张图片以附件服务的请求版本发送，受 `requestImagePixelBudget` 与 `requestImageMaxBytes` 约束。

#### Token 影响

上下文与 token 用量由 Antigravity 负责，并适用其订阅额度。该路由不向 Aeven 报告 token 用量。从另一条路由接手对话会增加一条交接消息，其对话内容最多 `handoffMaxChars` 个字符。技能目录为对话发布的每份目录增加一条消息，每条技能消息带有一句说明。

#### KV Cache 影响

Antigravity 管理自己的提示缓存。Aeven 一侧的提示变化不会影响它，因为它们不会进入请求；对话所提供 Aeven 工具的变化会改变 `aeven` 服务器的工具列表。

### 镜像工具

#### 模型看到的内容

同一对话中其他路由的模型会看到 Antigravity 用过的每个镜像工具，其描述说明只有 Antigravity 可以调用它；调用它会立即返回错误。

#### Token 影响

对话用过的每个 Antigravity 工具名对应一个很小的 schema，且只出现在其他路由的请求中。

#### KV Cache 影响

每出现一个新工具名，注册镜像工具就会改变一次该对话的工具目录，其他路由的请求会把它视为一次目录变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **会话日志镜像 Antigravity 的对话，但不重建模型请求。** Antigravity 的系统提示、工具定义与上下文都留在 CLI 内部。日志保存对话所显示的每条消息、工具调用与工具结果，以及用于继续它的 ACP 会话 id。
- **模型来自 `agy models`。** 在 CLI 安装并登录之前，该路由不提供任何模型；模型与推理等级名称从该命令的文本输出中解析。
- **桥接结果按工具名与参数匹配。** ACP 工具调用不带 MCP 调用会重复的 id，因此没有精确匹配的调用会取同一工具名中最早的待处理调用，两个同时进行的相同调用按顺序得到回答。
- **托管账户需要沙箱 jail 与预置的二进制。** 没有 `AVN_HOSTED_SANDBOX=1` 时托管 bundle 不启用该路由，Host 上的 `agy`、Node.js 与中继脚本来自 `install-cli-providers.sh`。
- **对话需要本设备上的一个项目文件夹。** 没有项目文件夹的对话会以错误结束其第一个回合。
- **把对话切换到其他路由后，其镜像工具仍保持注册**，直到对话结束；它们会拒绝每一次并非来自 Antigravity 的调用。

<a id="开发备注"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
