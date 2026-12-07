# Agent Note：应用拥有云数据库和 Æven 登录

Status: implemented

[English](2026-12-07-app-databases-and-aeven-sign-in.md) | 中文

## Problem

在 Æven 中制作的应用没有服务器：数据只留在一个浏览器的 `localStorage` 里，也无法让人登录。Lovable、Base44 和 Replit 为每个应用提供数据库和用户登录；Lovable 为每个应用使用一个 Supabase 项目，Æven 若照做就要按应用付费。应用运行在三个地方：托管预览、发布的网站和用户自己的电脑，数据库必须在这三处都能用。

## Decision

每个应用网站可以在 Æven 云中开启一个 PostgreSQL 数据库，应用页面像 Supabase 应用那样访问它，读者用自己的 Æven 账号登录。servers 仓库（`servers/node` 的 `services/appDatabases`）负责数据库服务器、代理和登录；本仓库负责 agent 的工具、授权页面和应用端的辅助文件。

- **沿用 Supabase 的模式，自行托管。** Æven 服务器上的 PostgreSQL 17 为每个应用保存一个数据库；PostgREST 在行级安全之下把它提供给 `supabase-js`。每个数据库有一个运行迁移的 owner 角色和一个供 PostgREST 登录的 API 角色；只有这两个角色能连接它。一个由超级用户拥有的事件触发器为每张新表开启行级安全，因此在策略放开之前，页面无法访问这张表。`auth` schema（`auth.users`、`auth.uid()`、`auth.email()`）以 owner 角色创建，因此 owner 写的任何内容都不会以超级用户权限运行。
- **每个数据库一个地址。** `https://db.aeven.app/<ref>/rest/v1` 通往该数据库的 PostgREST；API 在第一个请求到来时启动它，空闲时停止。`supabase-js` 发送的 key 是公开的引用；bearer 不是该应用自己令牌的请求，在到达数据库之前就被拒绝。
- **Æven 登录。** 应用把读者带到 `https://chat.aeven.io/apps/authorize`，附带 OAuth 2.0 授权码请求和 PKCE。Web 客户端的登录关卡先让读者登录或注册，并保留请求的查询字符串，然后用这个页面代替应用显示。第一次登录某个应用时只询问一次，说明应用名称以及应用会获得读者的名字和电子邮件；之后的登录直接返回。授权码换得一个用 Æven 密钥签名、有效期一小时的令牌，其受众是应用的引用，因此只有该应用的数据库接受它，Æven 自己的 API 拒绝它；另外还有一个轮换的 30 天刷新令牌。令牌交换和退出位于 `<数据库地址>/auth/v1/token` 和 `/auth/v1/logout`，与 Supabase 的位置相同。允许返回应用的发布网站、预览地址和任意端口的回环地址。
- **agent 的工具。** `app-preview` 在配置了 Aeven API 时注册 `app_database`：`enable` 开启该文件夹网站的数据库并给出三行 `.env`，`sql` 以 owner 身份在一个事务中运行语句，`schema` 列出表、策略和函数，`status` 再次给出这三行。会删除、清空、删行或撤销权限的 SQL 先通过 `ctx.approval` 征求用户同意。
- **所有应用共用一个辅助文件。** web-apps 技能提供 `database/aeven-db.ts`，应用原样复制它：一个 `supabase-js` 客户端，其 `accessToken` 选项提供已登录读者的令牌，以及 `signIn`、`finishSignIn`、`signOut`、`currentUser` 和 `onUserChange`。托管 Host 把技能的资源挂载进 jail，因此一份文件同时服务两种环境。托管模板在 1.1.0 版本中预构建了 `@supabase/supabase-js`；桌面端应用用 `npm` 安装它。

- **应用发送邮件。** 已登录读者的页面可以通过 `<数据库地址>/mail/v1/send` 立即或在 90 天内的某个时间发送邮件，也可以取消尚在队列中的邮件；辅助文件的 `sendMail` 和 `cancelMail` 调用它。邮件只发往读者自己已验证的 Æven 地址或应用所有者的地址，服务器从账号中读取这些地址，因此应用无法发信到它自己填写的地址。邮件以应用名称从 `no-reply@aeven.app` 经 Æven 的 SES 账号发出，结尾附有说明应用名称的备注，并计入每个应用和每个读者的每日上限。发给所有者的邮件，回复会发给读者。

## Alternatives considered

- **每个应用一个 Supabase 项目，或 Neon。** 每个数据库都要付费；自行托管的成本只是 Æven 已经在运行的一台服务器。
- **Supabase 自己的认证服务器。** 那会在 Æven 的账号体系旁边再加一套账号体系。用 Æven 登录让每个读者都拥有 Æven 账号，并保持一个身份。
- **允许应用发信到任意地址。** 这会让任何应用从 Æven 的域名发送垃圾邮件；读者和所有者两种收件人已涵盖确认、提醒和预约通知。
- **每次登录都征求同意。** 这会重复读者已经回答过的问题；授权按账号和应用保存。
- **每个数据库一个子域名。** Cloudflare 源证书只覆盖一级 `*.aeven.app`，而路径不需要新的证书或 DNS 记录。

## Consequences

- 备份是同一台服务器上每晚的 `pg_dump` 文件，保留 14 天；磁盘故障会让数据库和备份一起丢失。
- 数据库的 PostgREST 在空闲后的第一个请求时启动，这个请求会多出启动所需的时间。
- 应用只能通过 PostgREST 访问数据库；没有直接的 PostgreSQL 连接、文件存储或实时功能。
- 暂不支持应用接入自己的 Supabase 项目。
- 应用邮件需要 SES 已验证 `aeven.app`（DKIM、SPF 和 DMARC 记录）；在此之前发送会失败并重试，最后标记为失败。
