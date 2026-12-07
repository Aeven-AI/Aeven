# Agent Note：连接器目录与连接器页面的视图

Status: implemented

[English](2026-12-06-connector-catalog-and-page-views.md) | 中文

## 问题

2026-12-06，所有者将连接器页面与 Hermes Agent（NousResearch/hermes-agent）的连接器列表比较，要求加入 Æven 缺少的每个供应商。页面在一次滚动中完整列出每个类别，再增加约七十行会淹没日常使用的连接器。

## 决定

- **每个类别预览六行。** 连接器页面上的类别显示已连接的提供方，并按 `connectorCategory` 的顺序补足到六行；搜索显示所有匹配项。类别栏的“查看全部”把该类别作为带返回按钮的独立页面打开。
- **“全部连接器”是设置页眉中的标签。** `@aeven/client-ui-settings-integrations` 以 `view: 'all'` 注册 `all-connectors` 分区，`SettingsRoot` 把它与 `connectors` 归入页眉标签组，与账户和同步的分组方式相同。该视图按字母顺序列出每个提供方。
- **类别以读者要做的事命名。** 自上而下共十二个标题：邮件与消息、日历、文件、任务、设计、销售、支付与财务、出行（[Google Maps](2026-12-07-google-maps-connector-through-the-aeven-api.zh.md)）、参考资料、开发、数据、自定义。`connectorCategory` 按阅读顺序书写，`connectorRank` 由它推导类别内的顺序，因此 GitLab 紧随 GitHub。
- **供应商只在托管 MCP 服务器经过验证后加入。** 2026-12-06 向每个候选者的 Streamable HTTP 端点发送 `initialize` 请求并读取其 OAuth 元数据。五十八个以支持动态客户端注册的 OAuth 应答，加入 `HOSTED_MCP_ENDPOINTS`；六个无需身份验证即应答，加入 `OPEN_MCP_ENDPOINTS`。Kiwi.com、trivago 和 Strava 也有应答，但所有者没有采用它们，“出行与运动”类别也随之去掉。
- **Asana 和 Box 通过 Æven 自己的应用登录。** 它们的授权服务器不支持动态注册，因此 Æven 以 hello@aeven.io 在每个供应商处注册了应用。它们与其他提供方一样加入 `HOSTED_MCP_ENDPOINTS`；Aeven API 的 `FIXED_MCP` 表保存其端点，`ASANA_CLIENT_*` 与 `BOX_CLIENT_*` 保存其客户端。
- **公共服务器无需登录即可连接。** 对开放服务器，Host 的提供方视图带有 `noSignIn: true`，开关直接调用 `connect`；Host 以空凭据挂载该服务器。服务器标注为只读、或名称表明为读取的工具直接执行；其他工具都会先征求批准。
- **提供方 id 不含数字。** 托管工具名匹配 `mcp__<provider>_<8 hex>__<tool>`，其中提供方部分为 `[a-z-]+`，因此 Context7 为 `context-seven`。Close 为 `close-crm`，因为 `close` 是“关闭”按钮的语言键。

## 考虑过的替代方案

- **加入 Hermes 的每个供应商。** Plaid 只提供 SSE，Greptile 需要 API 密钥，PandaDoc 的服务器只提供文档，Adobe、AllTrails、Coinbase、Craft、People Data Labs、Robinhood、SendGrid、Turso、Unreal、Wispr 和 Wolfram 在其公布的地址上没有应答；列出它们会显示无法连接的行。

## 影响

- 只要 Host 有对应的代理，托管行就显示为已配置。在此功能到达用户之前，Aeven API 的 `HOSTED_MCP` 表必须列出相同的五十八个提供方，其环境也必须保存 Asana 和 Box 的客户端，否则其登录会以“provider sign-in is not configured”失败。
- 供应商的受保护资源元数据列出八个或更少范围时，范围沿用该元数据；否则请求不指定范围，由供应商应用其默认值。
- 新供应商的登录并未逐一完成，因为这需要在每个供应商处拥有账户。

## 验证

- `tsc -b`、lint、`build:lib:host` 与 `build:client` 通过。
- `packages/host/account-integrations/tests/hosted-mcp.spec.ts` 覆盖托管与公共端点；`packages/client/ui-settings-integrations/tests/connector-catalog.client.spec.tsx` 覆盖类别、图标、文案与顺序。
- 类别预览、“查看全部”页面与“全部连接器”标签已在 Aeven Dev 窗口中检查。
