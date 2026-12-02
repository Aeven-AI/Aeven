# Agent Note：仅桌面端可用的模型通过桌面端到达托管 Web

Status: implemented

[English](2026-12-02-desktop-models-reach-the-hosted-web.md) | 中文

## 问题

Claude Code 只在用户登录过的电脑上运行，因此托管 bundle 关闭了 `llm-claude-code`。在 chat.aeven.io 上的用户即使桌面端开着，也无法在那里使用 Claude 订阅：托管模型选择器只列出托管 Host 自己服务的路由。

## 决定

账户同步已经会把 Web 对话的整个回合（包括模型请求）放到对话所移到的桌面端运行。本改动让这些桌面端路由可以从 Web 选择，而不是代理模型请求：

- `avn-session-sync` 在账户 `devices` 文档的 `models` 映射中发布 `publishedRoutes` 所列路由的模型，在启动时和 `llm/adapters-updated` 时发布。Web 应用 bundle 列出 `claude-code` 和 `copilot-oauth`；常开设备不发布。`HandoffDesktop.models` 列出每台桌面端的路由。
- 会话控制器的 `modelCatalog` 加入在线桌面端发布而 Host 不服务的每个路由，作为以路由和桌面端命名的分组，并设置 `desktop`。
- 选择这样的模型会把对话移到该桌面端（`moveTo`）并转发选择，由桌面端安装。使用这样模型的活动对话中的提示，在路由之前先移到那里。

提供该模型的桌面端均未开启时，托管 Host 以 `session/desktop-away` 拒绝在那里输入的提示词；它无法运行的转发输入（`session/model-unavailable`）在账户收件箱中等待，直到桌面端领取（[Web 上的桌面端在线状态](2026-12-02-desktop-only-models-follow-desktop-presence.zh.md)）。

## 后果

- 仅桌面端可用的模型只在其桌面端在线时出现在 Web 上，选中它的对话留在该桌面端。
- 在桌面端保存的、只有桌面端服务的默认模型，会让其他设备上的新对话缺少该模型，直到用户选择该设备服务的模型或桌面端领取该对话。

## 考虑过的替代方案

**在托管 Host 上建一个把每个请求转发到桌面端的远程 LLM 路由。** 它需要中转服务器上新的流式 RPC、拆分的镜像工具结果、跨 Host 的审批桥接，以及在一个共享路由内按账户路由，而这些会话交接都已提供。只有当托管端工具必须与 Claude 推理在同一回合运行时它才值得。
