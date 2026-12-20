# Agent Note：页面只下载一次

Status: implemented

[English](2026-12-20-a-page-is-downloaded-once.md) | 中文

## 问题

在 Aeven Web 上打开应用预览时，每次都会完整下载其 HTML 文件，而且每次下载两遍。一个 19 MB（压缩后 14 MB）的游戏每次打开要下载 28 MB。Host 为每个页面声明了 `ETag`，但 Cloudflare 会移除它转发的每个 `text/html` 应答的 `ETag`，未压缩的应答也不例外，而其他类型的标签则保持不变。浏览器没有可用于询问的标签，因此没有任何页面得到过 `304` 应答。第二次下载来自 Files 面板：页面正在运行显示时，含有被截短行的文件仍会为源码视图完整加载。

## 决策

Host 以自己的名称重复该标签。[`app-preview`](../../../../packages/host/app-preview/README.zh.md) 以 `X-Aeven-Preview-Tag` 声明页面的标签；预览源的 service worker 保留页面，并以该标签询问。[`workspace-files`](../../../../packages/api/workspace-files/README.zh.md) 以 `X-Aeven-Entity-Tag` 声明文件的标签，Aeven Web 的文件缓存优先使用它而非 `ETag`。Host 在应答 `304` 之前检查读者的凭据，因此保留的页面只向仍可打开它的读者显示。预览也接受压缩代理所给出的弱形式标签。Files 面板在显示源码时才加载完整源码。

## 考虑过的替代方案

**`Cache-Control: no-transform`** 被否决：Cloudflare 的文档说明它会停止电子邮件混淆，但没有说明它会保留 `ETag`；它还会关闭 Host 自己的 gzip，使首次下载更大。

**`Last-Modified`** 会被 Cloudflare 原样转发，但仍被否决：它以整秒计，而文件系统服务只声明不含日期的不透明版本。

**遵循强标签的 Cloudflare 缓存规则**被否决：它是仓库之外的设置，位于 Cloudflare 之后的其他部署不会具备。

## 影响

每台设备首次打开时仍会下载页面。浏览器最多为一个站点保留 20 个页面。已安装的 service worker 在浏览器取得新版本之前仍会照常下载，浏览器在每次加载页面时检查新版本。
