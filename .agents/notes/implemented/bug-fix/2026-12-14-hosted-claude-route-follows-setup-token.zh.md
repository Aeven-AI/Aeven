# Agent Note：托管 Claude 路由跟随设置令牌

Status: implemented

[English](2026-12-14-hosted-claude-route-follows-setup-token.md) | 中文

## Problem

托管包会为每个接触过它的账户注册按账户划分的 `claude-code` 路由，无论是否已登录，并附带后备模型列表。桌面路由（`withDesktopModels`、`modelDesktop`、`assertModelDesktopOn`）会跳过主机自身提供的路由，因此网页上使用 Claude 的聊天留在托管主机上并以 `Not logged in` 失败，而不是转到该账户发布已登录 Claude 路由的桌面端。

## Decision

在 `accounts: true` 模式下，`@aeven/llm-claude-code` 仅在 `ClaudeCodeAccount.holdsSetupToken()` 为真时注册账户的适配器。账户通过 `onModelsChanged` 报告令牌变化（已读取存储的令牌、令牌被接受或拒绝、退出登录），插件在此注册或释放路由。账户来源在 `ClaudeCodeAccount.load()` 读取存储的令牌之后才完成，因此重启后的第一份目录已反映令牌状态。

## Alternatives considered

**只要桌面端发布了路由，就在目录和路由中优先使用桌面端。** 未采用，因为在托管主机上已登录的账户会因此把云端 Claude 聊天让给桌面端，而且每个路由点都需要同样的例外。

**运行 `claude auth status` 来判断。** 未采用，因为托管账户只能用设置令牌登录，账户已在内存中持有该令牌，而 CLI 检查每次判断都要启动一个受限进程。

## Consequences

没有设置令牌的托管账户只能从其桌面端使用 Claude，与托管 Claude Code 出现之前相同；用设置令牌登录后，其 Claude 聊天在托管主机上运行。设置中的 Claude 卡片不受影响，因为它读取账户的状态路由，而不是 LLM 注册表。

自 2026-12-30 起，托管 bundle 关闭该路由：[Claude 只在用户自己的电脑上运行](../architecture/2026-12-30-claude-runs-only-on-a-persons-own-computer.zh.md)。本决策仍描述 `accounts: true` 模式。
