# ghost-mcp

[English](README.md) | 中文

Aeven 的 Ghost 连接器服务。连接器为每个已连接的 Ghost 站点启动一个 stdio MCP 进程，因此模型在某个站点上工作时，可通过 Ghost Admin API 撰写、发布并查询它，而无需在任何工具调用中指定站点。

## 每个站点一个进程

连接器通过环境变量传入站点地址，以及站点所有者创建的自定义集成的 Admin API 密钥。Ghost 不为外部应用提供 OAuth：密钥就是授权，保存在 Host 的凭据提供方中。服务每次请求都用密钥签发一个五分钟有效的新令牌（以十六进制解码后的 secret 做 HS256，密钥 id 作 `kid`，受众为 `/admin/`），因此 secret 不会离开进程。更换密钥会重启进程。stdout 只承载 MCP 流。

## 环境变量

| 变量 | 含义 |
|---|---|
| `GHOST_URL` | 不带末尾斜杠的站点地址，例如 `https://example.com` 或 `https://example.com/blog`；须为 HTTPS，回环地址可用 HTTP |
| `GHOST_ADMIN_API_KEY` | 集成的 `<id>:<secret>` Admin API 密钥 |
| `GHOST_API_VERSION` | 服务发送的 `Accept-Version`，例如 `v5.0` |
| `GHOST_MAX_RESULT_BYTES` | 单次调用返回的最大结果文本，至少 1024；更长的结果会在字符边界处截断并加以说明 |
| `GHOST_REQUEST_TIMEOUT_MS` | 单次 Admin API 调用的网络时限 |
| `GHOST_MAX_UPLOAD_BYTES` | `upload_image` 发送的最大图片文件 |
| `GHOST_READ_ROOTS` | 可选的文件夹列表，以平台路径分隔符分隔；上传的图片在解析符号链接后必须位于其中；缺省时允许进程可读的任何文件 |

## 工具

| 工具 | `readOnlyHint` | 作用 |
|---|---|---|
| `get_site` | true | 站点的标题、描述、地址和 Ghost 版本 |
| `browse_posts` | true | 按 NQL `filter`、`order`、`limit` 和 `page` 列出文章或页面（`kind`），不含正文 |
| `read_post` | true | 按 id 或 slug 读取一篇文章或页面，含 HTML、标签和作者 |
| `browse_tags` | true | 标签及其文章数 |
| `browse_authors` | true | 员工用户，其电子邮件地址用于指定文章作者 |
| `browse_newsletters` | true | 新闻通讯，`publish_post` 以 slug 引用 |
| `browse_members` | true | 按 `search`、`filter` 和 `order` 列出会员 |
| `create_post` | false | 以 HTML 创建文章或页面草稿；从不发布 |
| `update_post` | false | 只修改文章或页面中给出的字段；`unpublish` 使其回到草稿 |
| `publish_post` | false | 立即发布，或以 `publish_at` 定时发布；指定 `newsletter` 时还会将文章通过电子邮件发送给其订阅者 |
| `delete_post` | false | 永久删除文章或页面 |
| `create_tag`、`update_tag`、`delete_tag` | false | 创建、重命名或编辑以及删除标签 |
| `add_member` | false | 添加会员及其标签和新闻通讯订阅；不发送注册邮件 |
| `update_member` | false | 修改会员的电子邮件、姓名、备注、标签或新闻通讯订阅 |
| `browse_tiers` | true | 会员等级及其价格和权益 |
| `browse_offers` | true | 付费等级上的优惠 |
| `upload_image` | false | 上传 JPEG、PNG、GIF、WebP、SVG 或 ICO 文件并返回其在站点上的地址 |
| `create_webhook` | false | 注册一个 HTTPS 地址，Ghost 在某一事件（如 `post.published` 或 `member.added`）发生时调用它 |
| `delete_webhook` | false | 按 `create_webhook` 返回的 id 删除 webhook |

连接器直接运行标记为 `readOnlyHint: true` 的工具，其他工具一律先征求同意。`update_post` 和 `publish_post` 会先读取条目的 `updated_at` 并随修改一同发送，这是 Ghost 的要求，以免修改在不知情的情况下覆盖更新的版本。正文以 HTML 并附 `source=html` 发送，由 Ghost 转换为其编辑器格式。密钥被拒、限流或 HTTP 错误会作为失败的调用返回，并附带 Ghost 自身的错误信息。

## 构建

`pnpm --dir native/ghost-mcp run build` 将 `aeven/` 编译为连接器启动的 `dist/main.js`；根目录的 `build:connectors` 步骤会运行它。

## 已知限制与延后工作

- `upload_image` 读取文件路径而非地址：抓取地址会让 Host 请求任意 URL。在多账户 Host 上，连接器将 `GHOST_READ_ROOTS` 设为所有者自己的文件夹。
- Ghost 的 Admin API 无法列出 webhook，因此 webhook 只能按创建时返回的 id 删除，或在 Ghost 后台删除。
- 无法删除会员，也不提供员工、等级和优惠的修改以及站点设置。
- Ghost(Pro) 的 Starter 套餐不提供自定义集成，因此其站点无法连接。
