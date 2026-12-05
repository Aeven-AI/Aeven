# Agent Note：托管端应用预览使用带前缀的主机

Status: implemented

[English](2026-12-05-hosted-app-preview-on-a-prefixed-host.md) | 中文

## 问题

2026-12-05，Aeven Web 上的一个对话制作了一个 React 应用，并用 `sidebar_files` 显示它。文件面板显示空白页。托管 Host 没有设置 `AVN_HOSTED_PREVIEW_ORIGIN`，因此 `app-preview` 被禁用，`/api/app-preview` 返回 404，面板退回到项目的源 `index.html`，而它引用的 `/src/main.tsx` 没有任何文件路由提供。`sandbox-jail` 的应用模板也没有安装。

[origin 笔记](2026-12-03-app-preview-on-its-own-origin.zh.md)计划的地址 `https://{name}.aeven.app` 此后已被占用：Aeven API 保存已发布的副本，nginx 按该模式提供它们，请求不经过 Host。`origin` 要求站点名是整个第一个标签，而 Cloudflare 的证书只覆盖 `aeven.app` 下的一个标签，因此该域名下无法表达其他模式。

同一次运行通过 shell 命令修改了所有文件，因此 Created 页面没有该应用的候选。

## 决定

- **站点名前的前缀。** `origin` 接受 `https://<prefix>--{name}.<domain>`。前缀由小写字母、数字和内部连字符组成，且必须以 `--` 结尾。托管部署使用 `https://p--{name}.aeven.app`，代理把该模式发送给 Host。
- **站点名都不含 `--`。** Host 的重命名拒绝这样的名称，`servers/node` 中 Aeven API 的名称规则也是如此。因此私有主机永远不会等于另一个站点的公开主机，没有人能发布一个在其他所有者的预览框架内应答的站点。
- **显示过的页面是应用候选。** 当 Session 的某条命令启动了项目时，它用 `sidebar_files` 打开的 `index.html` 是候选，并像其他候选一样在磁盘上确认。`CACHE_VERSION` 为 15。

## 考虑过的替代方案

- **私有站点与其已发布副本共用一个主机。** nginx 必须区分所有者带凭据的请求与公开请求，否则所有者看到的是已发布副本而不是工作文件。
- **`p-{name}`。** 名为 `p-shop` 的站点是合理的，保留所有 `p-` 名称会挡住真实的名称；`--` 实际上不会挡住任何名称。
- **第二个标签 `{name}.preview.aeven.app`。** 它需要部署没有的证书。

## 影响

- origin 笔记为 `aeven.app` 列出的安全工作（带 `__Host-` 前缀的会话 cookie、Public Suffix List 条目）仍未完成；私有站点只应答带凭据的请求，已发布的站点已经把用户内容放在该域名上。
- 没有脚手架命令制作的应用，或 Session 从未显示的应用，仍不会列出。
