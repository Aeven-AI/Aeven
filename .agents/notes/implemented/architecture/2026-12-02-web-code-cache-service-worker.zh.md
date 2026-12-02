# Agent Note：Aeven Web 把代码保存在 service worker 的缓存中

Status: implemented

[English](2026-12-02-web-code-cache-service-worker.md) | 中文

## 问题

Aeven Web 的代码是 `/assets/` 下的外壳文件和 `/plugins/??…&rev=…` 的插件包。两者都已带有一年的 `immutable` 头，但保留什么由浏览器的 HTTP 缓存决定：[文件缓存 note](2026-12-02-web-file-cache-service-worker.zh.md) 测得它某一时刻持有 200 张 immutable 图片中的 185 张，九十分钟后一张也没有。启动时若在该缓存中找不到代码，页面在绘制之前要经过 200 毫秒的往返重新下载每个包。

## 决定

service worker（`apps/web/src/sw.ts`）还用它自己的缓存 `aeven-code-v1`（`apps/web/src/code-cache.ts`）回答不带 `Range` 头的同源 `GET` 请求：`/assets/*` 与 `/plugins/??…&rev=<hex>`。已保留的副本直接提供，不经过网络；缺少的副本被获取、转发，并在 Host 标记为 `immutable` 时保留。source map 留给浏览器。该缓存不含账户数据，因此浏览器配置文件的所有账户共用它，退出登录时也保留它。保留的应答超过 1500 个（约两个构建的量）时，最早存入的先移除。

新版本永远不会从这个缓存得到旧代码，因为它提供的地址都不会改变其字节：Vite 以内容的哈希命名 `/assets/` 下的每个文件，Host 组合包的 `rev` 是包字节的哈希。新版本命名新的地址，而命名它们的页面 `index.html` 每次加载都重新验证，且不被保留。出于同样的原因，worker 不处理在同一名称下字节可能变化的地址：`index.html`、`/sw.js`、favicon、manifest 及站点根目录下的其他文件。

代码缓存无法打开或读取时，请求照旧交给 Host。

## 考虑过的替代方案

**也保留 `index.html`，以便离线启动。** 该页面在认证之后按请求渲染，带有读者的国家和 Host 当前的包版本，因此保留的副本可能启动较旧的版本，或把一个账户的页面显示给同一配置文件的另一个账户。应用做任何事都需要 Host，因此离线外壳只会绘制一个空框架。

**安装时预缓存构建的文件列表。** 这会下载读者可能从不打开的每个语言语法和图表引擎；只缓存页面实际请求的内容，只保留用到的代码。

## 后果

- 浏览器丢弃其 HTTP 缓存之后的启动从 worker 的缓存而不是网络读取外壳和插件包。
- 代码请求现在经过 worker；由于 worker 处理 `fetch`，它本来就收到站点的每个请求，因此不增加新的环节。
- 移除此功能需要一次部署，其 worker 不再回答代码请求并删除 `aeven-code-v1`。
