# Agent Note：经由 Aeven API 的 Google Maps 连接器

Status: implemented

[English](2026-12-07-google-maps-connector-through-the-aeven-api.md) | 中文

## 问题

2026-12-07，所有者要求接入 Google 的出行工具。Google 没有发布 Flights 的 MCP 服务器；其 Maps 工具服务器（`mapstools.googleapis.com/mcp`）可搜索地点、路线、天气和 Maps 链接，但以 API 密钥而非用户的 OAuth 授权进行身份验证，因此既不属于 `HOSTED_MCP_ENDPOINTS`，也不属于 `OPEN_MCP_ENDPOINTS`。

## 决定

- **密钥留在 Aeven API。** `isProxiedMcp('google-maps')` 使 Host 以用户的 Aeven 会话作为 bearer 挂载 `<apiUrl>/connectors/mcp/google-maps`。API 的 `KEYED_MCP` 表从 `GOOGLE_MAPS_TOOLS_API_KEY` 添加 `X-Goog-Api-Key`，且只携带 MCP 请求头转发 POST 和 DELETE。
- **连接只验证 Aeven 会话。** 提供方视图带有 `noSignIn: true`；`connect` 向代理请求用户的会话，并以代理地址保存该行。
- **Google 限制该密钥。** 在 `aeven-connectors` 项目中，该密钥只可用于 Maps Experience agent tools API，且只接受来自 pink 地址的请求；七个工具每个每天上限 330 次请求，低于每月免费的 10,000 次。
- **地点搜索和路线在对话中绘制 Google 地图。** `@aeven/client-ui-settings-integrations` 为 `mcp__google-maps__search_places` 和 `mcp__google-maps__compute_routes` 注册 `GoogleMapsCard`，它与 WhatsApp 消息卡片一样显示在折叠的工具组之外。找到一个地点时绘制该地点，找到多个时绘制该搜索，路线则按所请求的出行方式绘制路线。iframe 加载 `<apiUrl>/connectors/maps/embed/<mode>`，Aeven API 再以 `GOOGLE_MAPS_EMBED_API_KEY` 将其重定向到 Maps Embed API；这是第二个密钥，只限用于该 API，Google 免费提供该 API。该密钥没有网站限制，因为桌面窗口的 `aeven://` 页面不发送可用的 referrer。
- **地图无需连接器。** `@aeven/tool-image-search` 为每个会话注册 `show_map`：模型指定一个地点、一次搜索或一条路线，结果只说明地图已展示，由同一卡片绘制。它只使用嵌入密钥，因此不产生费用，也不占用每日上限。Google Maps 连接器仍需用户自行开启，用于获取精确的地点、路线和行程时间。
- **出行重新成为一个类别**，其中包含 Google Maps。
- **Granola 移出日历预览。** 应所有者要求，它移到 Circleback 之后，成为日历的第七行。

## 考虑过的替代方案

- **在设置中填写每个用户自己的 Maps 密钥。** 每个用户都需要一个 Google Cloud 结算账号；共享且设有上限的密钥则不需要。

## 影响

- 只有在部署了带 `KEYED_MCP` 的 Aeven API 且其环境中有 `GOOGLE_MAPS_TOOLS_API_KEY` 之后，该连接器才可用；在此之前每次调用都以 `provider-not-configured` 失败。
- 某个工具达到每日上限后，Google 会拒绝所有用户对它的调用，直到第二天。

## 验证

- `packages/host/account-integrations/tests/hosted-mcp.spec.ts` 和 `tests/broker.spec.ts` 覆盖代理提供方及其地址；`packages/client/ui-settings-integrations/tests/google-maps.client.spec.ts` 覆盖调用绘制哪种地图。
- 通过该密钥调用 `search_places`，在设置地址限制前返回了地点，设置后从其他地址返回 `Permission denied on the service`。
