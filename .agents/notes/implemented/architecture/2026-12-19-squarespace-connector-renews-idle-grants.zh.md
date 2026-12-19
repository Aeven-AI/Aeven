# Agent Note：Squarespace 连接器使用 Aeven 自有服务，并由 Aeven API 为闲置授权续期

Status: implemented

[English](2026-12-19-squarespace-connector-renews-idle-grants.md) | 中文

## 问题

Squarespace 商店需要一个管理商品、库存、订单、联系人和折扣的连接器。Squarespace 在 `mcp.squarespace.com` 运行托管的 MCP 服务，但只向 ChatGPT 和 Claude 提供商务工具；其他客户端只能搜索域名。商务 API 则通过 OAuth 向所有注册应用开放。其刷新令牌有效期为七天且只能使用一次，因此只在对话使用时才刷新的连接，闲置一周后就会失效。

## 决策

- **基于官方 API 的 Aeven 自有服务。** `native/squarespace-mcp` 与 `native/shopify-mcp` 一样，每个 stdio 进程服务一个网站。它提供带类型的工具，而不是一个通用请求工具：这些 API 是 REST 接口，有多个版本和请求体格式，也没有模型可查询的模式。
- **授权经由代理。** Aeven API 持有一个 Squarespace 应用的凭据。用户在 Squarespace 的授权页面上选择网站，因此设置页面不收集任何内容。令牌端点使用 HTTP Basic 并要求 `User-Agent`，以纪元秒表示有效期；代理的提供方条目承载这些差异。
- **Aeven API 为闲置授权续期。** 它每小时刷新一次刷新令牌将在四天内失效的授权。续期与 Host 的令牌请求共用同一个进行中的刷新，因为轮换令牌的第二次使用会失败。
- **由只读提示决定审批。** Squarespace 加入 `OWN_SERVER_APPROVAL_REASONS`：读取直接运行，每次写入都会征求同意。
- **上传限制在所有者的文件夹内。** `squarespaceReadRoot` 在多账户 Host 上限制 `upload_product_image`，托管 Host 与 Ghost 一样无条件设置它。

## 曾考虑的替代方案

- **挂载 Squarespace 的托管 MCP 服务。** 它不向 Aeven 提供商务工具。若 Squarespace 接纳其他客户端，它可以取代本服务。
- **GitHub 上的社区服务。** 它们要求用户提供网站 API 密钥，而只有部分 Squarespace 套餐能创建密钥，且覆盖的 API 更少。
- **由 Host 续期。** 桌面 Host 可能一周不开机；Aeven API 始终运行。

## 后果

每个账户连接一个网站；再次连接会替换它。在部署设置 `squarespaceEnabled` 之前，连接器保持隐藏，而该设置要等 Squarespace 批准应用：新应用从 Squarespace 的演示模式开始，列出一个无法登录的连接器比不列出更糟。连接闲置多久都不会失效，直到用户在这里或在 Squarespace 断开它。故障须持续到令牌剩余的四天用尽，才会丢失一个连接。
