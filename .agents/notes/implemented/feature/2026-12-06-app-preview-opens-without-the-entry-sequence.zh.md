# Agent Note：预览站点的页面无需入口流程即可打开

Status: implemented

[English](2026-12-06-app-preview-opens-without-the-entry-sequence.md) | 中文

## 问题

2026-12-06，所有者报告，像 `https://chat.aeven.io/c/<id>#!file=…/index.html` 这样的产物链接要好几秒才在右侧栏显示出应用。当天在浏览器中测量（应用外壳已缓存），到 Host 的一次往返约 200 ms，页面在重新加载后约 3.7 s 才报告就绪。

- **框架启动得晚。** 面板要等文件的查看器挂载后才请求 `POST /api/app-preview`，约在 1.5 s 处，此前还有一次询问文件能否预览的往返。应答耗时 0.34 s 到 0.84 s。
- **框架总是执行入口流程。** 它的地址是 `/__aeven/enter?to=…`，因此每次访问都要加载入口文档、交换授权、注册 service worker 并再次加载页面：三到四次往返，尽管打开过该站点的浏览器，其 service worker 保存着在 `credentialTtlMs` 内有效的凭据。

站点的设计记录在[独立源上的应用预览](2026-12-03-app-preview-on-its-own-origin.zh.md)。

## 决定

- **Host 应答页面自身的地址。** `POST /api/app-preview` 的 `url` 是 `<origin>/<page path>`。service worker 声明了有效凭据的浏览器收到页面；其他任何导航都以 `404` 收到入口文档，由它取得凭据并加载同一地址。没有账户目录的 Host 用站点的已发布副本应答未声明凭据的请求，因此在那里已发布站点的 `url` 仍是入口地址。
- **浏览器保存每个页面的站点。** `@aeven/client-ui-sidebar-files` 把 Host 对页面的最近一次应答（不含授权）保存在 `localStorage` 的 `aeven.preview-sites.<user id>` 下，最多 200 个页面。查看器立即把保存的页面载入框架，并在 Host 的应答到达时替换它。Host 的 `404`、发布、取消发布以及影片页面都会删除保存的页面。
- **请求在文件被要求打开时发出。** 对话的 Files 面板在重新加载后约 1.5 s 才挂载，因此插件自启动起就提供 `sitePages.prepare`；`@aeven/client-ui-artifacts` 为产物链接所指的页面调用它，`sidebarFiles.open` 在查看器挂载之前调用它。请求若发出于最近 10 s 内，查看器就使用它的应答。有保存站点的页面跳过询问文件能否预览的那次往返。
- **授权等待框架。** 框架第一次请求授权时，查看器交给它随 Host 应答而来的那一个；框架从保存的页面启动并在应答到达前请求时也是如此。

## 考虑过的替代方案

- **用 cookie 发送凭据。** 站点无需 service worker 即可加载，但在当前浏览器中，另一个源的框架内站点得不到第三方 cookie，这正是站点通过 service worker 读取的原因。
- **把凭据保存在应用中并通过框架地址传递。** 地址对页面及其历史记录可见，凭据的存续也会超过框架。
- **在查看器挂载之前预加载框架。** 在文档中被移动的框架会重新加载，预加载的那个会被丢弃。

## 影响

- 在同一浏览器中再次打开的页面只需为其文档发出一次请求，浏览器在实体标签检查后可以用缓存应答。
- 保存的页面在 Host 确认读者仍可打开之前就把站点载入框架。站点只接纳持有其凭据的浏览器，因此失去访问权的读者看到的是入口文档，直到 Host 的 `404` 移除框架。
- 在没有账户目录的 Host 上，如果站点是从另一台设备发布的，保存的页面地址会显示已发布副本，直到 Host 以入口地址应答。

## 验证

- `packages/host/app-preview/tests/site.spec.ts` 覆盖 Host 应答的地址以及 `404` 下的入口文档。
- `packages/client/ui-sidebar-files/tests/files-pane.client.spec.tsx` 覆盖载入框架的站点及其授权。
