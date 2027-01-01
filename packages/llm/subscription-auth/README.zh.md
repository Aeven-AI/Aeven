---
description: "面向 Grok Build、ChatGPT Codex 与 GitHub Copilot 的编码订阅 OAuth：可逐个选择模型的模型路由、额度上报、图像与视频生成，以及提供方设置页中的一个分组。"
kind: "package-bundle"
---

# @aeven/subscription-auth

[English](README.md) | 中文

## 概述

`avn-subscription-auth` 让部署用操作者已经付费的编码订阅来驱动模型，而不是使用 API key。它通过 OAuth 登录 Grok Build、ChatGPT Codex 与 GitHub Copilot，把每个订阅发布为一条只提供用户所选模型的 LLM 路由，上报剩余额度，并通过它自己的工具以及 harness 的 media seam 提供图像与视频生成。提供方设置页中的「订阅」分组在浏览器中承载登录、额度与模型选择，每个订阅一张可展开的卡片。它属于 experimental：不进入正式发布，并且调用的是供应商未公开文档的私有端点，因此供应商的一次改动就可能在没有预告的情况下让某条路由失效。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

把这个包作为 bundle 加入某个 profile。它的 `cordis.patch.yml` 插入 `llm-grok-build-oauth` 行且不改变部署的默认模型；部署自己的 patch 层在其之后应用并优先生效。

### 何时选择它

当操作者持有 SuperGrok、ChatGPT Plus/Pro 或 GitHub Copilot 订阅，并希望在不配置 API key 的情况下使用这些模型时选择它。本包不提供 Claude OAuth 路由：Anthropic 将 Claude 订阅在其自家应用之外的 OAuth 使用计入用量积分而非套餐额度，这等同于换了一条路的 API key 计费。Claude 订阅改为通过 Claude Code 本身接入 Aeven：挂载 `avn-llm-claude-code` 时，该分组会在 GitHub Copilot 卡片上方显示一张 Claude 卡片，其登录、套餐用量与模型选择转发该包的 `claudeCodeAccount` 服务。不要用它把这些订阅提供给本部署之外的任何东西：各供应商的条款约束着一个订阅可以驱动什么，而这个包走的是各供应商自己的客户端路由，而非公开 API。

### 登录

每个供应商都在 设置 → 提供方 的「订阅」分组中登录：展开该供应商的卡片，在卡片底部选择 **登录**。在 harness 所在主机上，该按钮会在新标签页中打开供应商的登录页，并通过 harness 的本地回调完成，因此无需在设置页中输入任何内容。当浏览器不在 harness 所在主机上时，同一个按钮改为启动设备码流程，显示一个需要在供应商页面输入的代码，因为本地回调会到达错误的机器。Electron 通过连接器桥接打开默认浏览器；Web 应用打开独立标签页，设备码登录也采用此方式。登录完成后，GitHub Copilot 无论浏览器在哪里，都在 github.com 上用设备码登录。设置页会关闭它打开的供应商标签页；Grok 的授权页会自行确认 code 已送达，因为本地回调允许 `https://accounts.x.ai` 读取它的应答。凭据按供应商各存一个文件，位于 `${AVN_HOME}` 下，仅操作者可读，且从不在浏览器中呈现。

### 退出登录与失效的登录

退出登录会在模态框中请求确认。供应商拒绝已保存的刷新令牌时，其卡片显示为**尚未登录**并提供登录操作，而不是报告一个每个请求都会失败的已登录账户；没有可用凭据的用量读取以 HTTP 424 返回供应商的消息。

Codex 模型列表请求时会带上 npm 仓库中最新的 `@openai/codex` 版本号，每天最多读取一次，读取失败时回退到随包附带的版本，因为后端只列出该客户端版本支持的模型。

### 配置

| Key | Default | Meaning |
|---|---|---|
| `imagineTransport` | `auto` | `xai-api` 使用已配置的 `XAI_API_KEY`；`grok-build` 使用订阅的 OAuth token；`auto` 优先用 key，否则回落到订阅。 |
| `imagineApiTimeoutMs` | `180000` | Imagine API 请求上限。订阅路由经 Grok Build chat proxy 代理生成，比直连 xAI API 更慢。 |
| `capabilities.codexSearch` | `false` | 发布由 Codex 支撑的网页搜索，会消耗 Codex 额度。 |
| `capabilities.codexFast` | `false` | 当在线目录确认优先资格后发布 Codex Fast 路由。 |
| `capabilities.searchResults` | `5` | 该搜索返回结果数量的上限。 |
| `copilot` | `true` | 提供 GitHub Copilot 订阅：其卡片、登录、模型路由与额度。托管 bundle 设为 `false`，因此 Copilot 只在本地 Host 上提供；在托管版中，该卡片与 Claude 卡片一样显示托管模型目录所列、已开启并提供该订阅的账户桌面端名称，否则打开「可在 Aeven 桌面版中使用」弹窗。 |
| `modelSyncIntervalMs` | `1800000` | 对已登录订阅自动同步模型列表的间隔。启动时与每次登录后也会同步一次；`0` 表示只在这两个时刻同步。 |

图像与视频生成没有配置字段。每个订阅的图像模型出现在其卡片的模型列表中，并标为可生成图片；在那里关闭它，会把它从 harness 的图像模型列表中撤下，并撤下对应的生成工具。

### 模型

已登录且展开的卡片会列出该订阅提供的每个模型，每个模型一个复选框，另有 **全选** 或 **全部取消**。新模型默认选中。小图标标出可理解图片的模型与可生成图片的模型。改动立即生效：路由的模型列表、输入框的模型选择器与图像模型列表都会随之更新。选择保存在 `${AVN_HOME}/subscription-model-selection.json`，内容是用户关闭的模型 id，因此供应商之后新增的模型默认选中，被移除的模型直接消失，而不影响其他选择。

Codex 生成／编辑和 Grok Imagine 图片结果返回持久图片块，摘要说明图片已显示，不得在回复中重复或嵌入。工作区副本路径保留在类型化输出及可重放的展示元数据中，而非面向模型的摘要。

-----

<a id="understand-the-implementation"></a>
## 理解实现

Codex 与 Copilot 各是一个基于其凭据文件的 `OAuthProviderSession`，Grok 是一个 `GrokBuildSession`。两者都提供供应商的在线模型列表——Grok 的 `/v1/models`，以及 Codex 的 `/backend-api/codex/models`（去掉 Codex 隐藏的条目）——在首份列表到达前回落到内置目录。`src/model-sync.ts` 在启动时、每次登录后以及每隔 `modelSyncIntervalMs` 重新读取两份列表；最近一份列表缓存在 `${AVN_HOME}` 下并在启动时恢复。内置目录不认识的 Codex id 会继承目录中最新条目的传输方式与上限。Copilot 的列表是 GitHub 为该账户报告的选择器模型（pi-ai 在登录时以及每次刷新 token 时把它记录进凭据），再加上 GitHub 的基础模型 `gpt-4.1`：每个套餐都提供它且不消耗高级请求，本包把它加入 pi-ai 的目录。同步只保留该目录认识的 id，因为 Copilot 通过三种不同的 API 提供模型；同步还会向 `copilot_internal/user` 询问套餐是否包含高级请求：对不含高级请求的套餐（例如 Copilot Free），Copilot 会拒绝所有高级模型，尽管其列表把它们标为已启用，因此这类套餐只列出 `gpt-4.1`。Copilot 请求发往 token 指明的 API 主机（`api.individual.githubcopilot.com`、`api.business.githubcopilot.com` 等）。`createCodingOAuthAdapter` 把每个已登录供应商发布为一条只提供所选模型的 LLM 路由，并按请求解析一个已刷新的 access token。

额度上报把三份互不相同的供应商载荷归一到一个投影（`src/usage-view.ts`）：无论供应商怎么报，都化为每个窗口的剩余百分比与以秒为单位的重置时刻。Codex 在 `wham/usage` 返回已用百分比窗口与积分余额，Grok 在 `/billing?format=credits` 返回一个计费周期、按产品的拆分与预付分值余额，Copilot 在 `api.github.com/copilot_internal/user`（用 GitHub OAuth token 读取）返回每月高级请求额度，显示为剩余百分比与剩余请求数；不含高级请求的套餐改为显示每月对话额度，两者都不计量的套餐不报告额度。金额余额带有其 ISO 4217 币种，并以该币种的最小单位表示。每个 reader 对成功结果只做短暂缓存，对拒绝结果缓存得久得多，因为只有登录状态变化才能改变一次拒绝。

媒体生成通过这个包自己的 Imagine 与 Codex 工具到达模型，同时每个订阅的图像模型也以 `grok-subscription` 与 `codex-subscription` 注册进 harness 的 media seam（`src/media-providers.ts`），因此会出现在 harness 列出图像模型的任何地方。两者都以凭据就绪状态与模型的选择为准，而不是以某个设置为准——后端没有可用凭据、或其图像模型已被用户关闭的工具或媒体 provider 会被撤下，而不是先提供再失败。

在由 iPhone 或 iPad 应用发起的轮次中，Imagine 与 Codex 工具会在调用供应商之前以及返回结果之前询问 `ctx.media` 的审查方（`src/media-check.ts`），被拒绝或没有答复时失败。这类轮次启动的 Grok 视频任务会在内存中保留标记，直到 Host 重启。其他所有轮次直接调用供应商。

**运行时不变量：** 不发布 companion。OAuth 会话与凭据文件没有可供比较的、由本包独立持有的观察值；能力、路由和工具贡献则由各自的 registry 持有，并由生命周期测试覆盖。

-----

<a id="further-exploration"></a>
## 进一步探索

- [`packages/media`](../../media/README.zh.md) — 这些 provider 注册进入的 seam。
- [`packages/llm`](../../llm/README.zh.md) — adapter 在其上发布路由的 LLM capability。
- [Experimental subtree rules](../../AGENTS.md) — experimental 状态放宽了什么、没有放宽什么。

-----

<a id="model-experience"></a>
## 模型体验

### 订阅模型与媒体工具

#### 模型看到什么

已登录的供应商表现为普通的 LLM 路由，模型通过常规模型选择即可到达，不需要知道这个包的任何词汇。它可能额外看到的可选工具是 `codex_image_generate`、`codex_image_edit`、`grok_imagine_image`、`grok_imagine_video` 与 `grok_imagine_video_status`，每个仅在其后端持有凭据期间才对外暴露。生成类工具返回一段简短文本摘要以及图像附件引用；浏览器从工具结果渲染它们，因此回复不再用 markdown 重复一遍。

#### Token 影响

工具 schema 是唯一的常驻成本，且只对凭据使其可用的会话生效；撤下一个工具会把它的 schema 从目录中移除。额度读取从不进入模型请求。生成的图像以附件引用而非内联字节进入 transcript，因此其成本是引用与摘要行，而不是媒体本身。

#### KV Cache 影响

工具的对外暴露会改变工具目录，而目录属于被缓存的前缀：会话中途的登录或登出会撤下或加入一个工具，并从该点起使前缀失效。普通的额度刷新与能力读取不会，因为二者都不进入模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

本包的图片提供方拒绝 `guidanceScale`、`outputFormat` 与 `optimizePromptMode`；这些原生 Seedream 控制项由 Aeven 和 DeepInfra 提供方服务。

- **供应商端点是私有且无文档的。** 额度读取与 Grok Build 媒体路由调用的是各供应商自己的客户端端点。供应商可能在没有通知的情况下更改或撤除其中之一，失败表现为工具被拒绝，而不是构建错误。
- **Grok Imagine 的图像模型有两个名字。** 直连 xAI API 称其为 `grok-imagine-image-2.0`，Grok Build proxy 称其为 `grok-imagine-image-quality`。两种写法都被接受并归一到当前 transport，因此模型选择器提供任一 id 都能在任一凭据下工作。
- **Copilot 以 VS Code Copilot Chat 的身份登录。** pi-ai 的 Copilot 提供方使用该客户端的 OAuth 应用与编辑器请求头；GitHub 没有批准任何 Aeven 客户端，因此 GitHub 可能拒绝或标记这条路由。不提供 GitHub Enterprise Server 域名：登录时以 github.com 回答 pi-ai 的 Enterprise 域名问题，额度读取也只访问 `api.github.com`。
- **pi-ai 不认识的 Copilot 模型保持隐藏。** GitHub 新增的模型要等 pi-ai 某个版本把它加入 Copilot 目录后才会出现，因为目录记录了每个模型所用的 API。另一个基础模型 `gpt-4o-mini` 不提供：Copilot 把它的提示上限定为 12,288 个 token，低于一次 harness 请求。
- **未观察 Grok 的账单跳转设置。** 官方客户端会对 remote settings 带有 `usage_billing_redirect_url` 的账户隐藏额度。这个包不拉取 remote settings，因此这类账户会看到其供应商客户端本会拒绝展示的数字。
- **兼容性 BOM 现已冗余。** `compatibility/avn-bom.json` 与 `AVN_EXACT_BOM` 用于检测跨仓库版本漂移，而 workspace 解析已使之不可能发生。它们保留到这个包在 harness 中稳定下来，然后移除。
- **这个包横跨多个产品角色。** OAuth 会话、一个 LLM adapter、媒体工具与一个客户端 UI 都在同一个包里。预期它会在从 `experimental/` 提升之前按这些角色拆分。
- **凭据文件是唯一的持久状态。** 它们保存着 refresh token；移除某个供应商的最后一个账户会删除它的文档——这是一次完整登出，同时丢弃 refresh token，只能通过重新在浏览器中登录来恢复。

<a id="开发备注"></a>
### 开发备注

<details>
<summary>维护者的工作上下文 — 点击展开</summary>

无。

</details>
