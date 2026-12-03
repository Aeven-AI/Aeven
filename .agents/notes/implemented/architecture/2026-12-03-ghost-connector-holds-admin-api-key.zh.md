# Agent Note：Ghost 连接器在 Host 上保存站点的 Admin API 密钥

Status: implemented

[English](2026-12-03-ghost-connector-holds-admin-api-key.md) | 中文

## 问题

Ghost 站点需要一个用于撰写、发布和邮件发送文章的连接器。Ghost 不为外部应用提供 OAuth，也不发布托管的 MCP 服务：站点只通过自定义集成的 Admin API 密钥授予访问权限，调用方需自行将其签发为五分钟有效的 HS256 令牌。GitHub 上的社区服务中最大的是 `MFYDev/ghost-mcp`（MIT），提供约四十个工具，包括删除会员、员工和 webhook，采用 CommonJS 加 axios，且没有测试。

## 决策

- **Aeven 自有的精选服务。** `native/ghost-mcp` 与 `native/shopify-mcp` 一样，每个 stdio 进程服务一个站点：九个只读工具（站点、文章与页面、标签、作者、新闻通讯、会员、等级、优惠），以及针对文章（`create_post` 只建草稿、`update_post`、`publish_post`、`delete_post`）、标签、会员（添加和修改，不能删除）、图片上传和 webhook 的写入工具，与 Lovable 的 Ghost 连接器所列能力一致。只有在 `publish_post` 中指定 `newsletter` 时才会邮件发送文章，因此无法撤回的这一步是一个独立的调用。
- **密钥即授权，保存在 Host 上。** 不经过 Aeven API 的代理。`connectGhost` 规范化站点地址、签发令牌、在文章列表上验证，并把密钥作为连接器的 `api-key` 凭据记录保存在由账户派生的键下；连接行记录站点地址和标题。子进程每次请求都签发新令牌，因此不会有令牌在调用中途过期。
- **由只读提示决定审批。** Ghost 加入 `OWN_SERVER_APPROVAL_REASONS`：服务自身标记的 `readOnlyHint` 让读取直接运行，每次写入都会征求同意。
- **与自定义 MCP 服务相同的地址规则。** HTTPS，或回环地址上的 HTTP，且不含凭据；重定向一律失败，因此密钥绝不会被带到其他主机。

## 曾考虑的替代方案

- **引入 `MFYDev/ghost-mcp`。** 其工具范围超出了模型在无审查情况下应当掌握的程度，且其模块格式和依赖无论如何都需要重写。
- **从地址上传。** 抓取地址会让 Host 请求任意 URL。`upload_image` 改为接收文件路径；在多账户 Host 上，`ghostReadRoot` 将其限制在所有者自己的文件夹内（解析符号链接后判断），托管 Host 无条件设置该根目录，而不像 WhatsApp 那样只在沙箱下设置。

## 后果

密钥从不离开 Host，因此 Ghost 无需 Aeven API 的代理即可工作；在 Ghost Admin 中轮换的密钥需要在设置中重新输入。每个已连接的站点在使用时运行自己的 stdio 进程。精选的工具集让每次写入都可审查，超出其范围的 Ghost 功能需要修改 `native/ghost-mcp`。
