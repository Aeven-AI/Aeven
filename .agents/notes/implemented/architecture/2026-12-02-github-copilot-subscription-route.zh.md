# Agent Note：GitHub Copilot 作为订阅路由

Status: implemented

[English](2026-12-02-github-copilot-subscription-route.md) | 中文

## 问题

为 GitHub Copilot 付费的人无法在 Aeven 中使用该套餐的模型；他们需要 API key 或另一个订阅。`avn-subscription-auth` 已经通过 pi-ai 的原生 OAuth 提供方提供 ChatGPT Codex，而 pi-ai 1.7.0 附带一个 `github-copilot` 提供方，带有设备码登录与按账户的模型过滤。

## 决定

`avn-subscription-auth` 在 Codex 定义旁新增 `COPILOT_OAUTH_PROVIDER`：路由 `copilot-oauth`，pi-ai 提供方 `github-copilot`，只用设备码登录，有自己的凭据与列表缓存文件，并在「订阅」分组中有一张卡片。Aeven 自己的 agent loop、记忆与工具不变；只有推理发往 Copilot。

- 登录通过定义的 `loginTextAnswer` 以空答案（github.com）回答 pi-ai 的 GitHub Enterprise 域名问题。
- 模型列表是 pi-ai 在登录时与每次刷新 token 时记录进凭据的账户选择器模型，只保留 pi-ai Copilot 目录认识的 id，因为目录记录了每个模型所用的 API（Anthropic Messages、OpenAI Responses 或 Chat Completions）。GitHub 的基础模型 `gpt-4.1` 每个套餐都提供且不消耗高级请求，它被加入该目录并始终列出。
- 不含高级请求的套餐（Copilot Free）只列出 `gpt-4.1`：2026-12-02 时，Copilot 以 `model_not_supported` 拒绝此类账户使用其他所有模型，尽管其 `/models` 列表把它们标为已启用。同步从 `copilot_internal/user` 读取高级请求额度。
- 凭据文件接受 pi-ai 的 Copilot 凭据额外带有的字段（`enterpriseUrl`、`availableModelIds`、`availableClassifierModelIds`）；更严格的检查曾拒绝这次登录。
- 插件的 `copilot` 设置（默认 `true`）决定是否提供 Copilot；托管 bundle 设为 `false`，因此 Copilot 与 Claude Code 一样只在本地 Host 上提供。关闭时不存在 Copilot 会话、路由、模型同步或额度 reader，浏览器窗口中的卡片只作为「可在 Aeven 桌面版中使用」弹窗的启动入口，与 Claude 相同。
- 请求从 token 的 `proxy-ep` 字段解析 API 主机，因此 Business 与 Enterprise 套餐会到达各自的主机。
- 额度用 GitHub OAuth token 读取 `api.github.com/copilot_internal/user`，并显示每月高级请求额度；不含高级请求的套餐改为显示每月对话额度。

每个 pi-ai 订阅的登录监视现在读取该订阅自己的状态；此前它对每个定义都读取 Codex 的状态。

## 考虑过的替代方案

**官方 Copilot SDK（`@microsoft/copilot-sdk`）。** 它通过 Aeven 自己的 OAuth 应用登录，是 GitHub 认可的途径，但它运行的是 Copilot 的 agent runtime 而不是 Aeven 的 loop，因此适合 `avn-llm-claude-code` 的形式而不是模型路由。所有者在 2026-12-02 选择了 pi-ai 路线。

## 后果

- 该路由以 VS Code Copilot Chat 的身份登录（其 OAuth client id 与编辑器请求头，由 pi-ai 设定）。GitHub 没有批准任何 Aeven 客户端，因此 GitHub 可能拒绝或标记它，与 Codex 路由一样。
- 不提供 GitHub Enterprise Server 域名。
- GitHub 新增的模型要等 pi-ai 把它加入 Copilot 目录后才会出现。
