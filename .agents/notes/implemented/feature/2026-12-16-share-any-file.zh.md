# Agent Note：通过公开链接分享任意文件

Status: implemented

[English](2026-12-16-share-any-file.md) | 中文

## 问题

“分享”只出现在应用页面上，其对话框通过邮件邀请他人，而从桌面应用发出邀请总是失败，提示“无法更新邀请”。桌面 Host 用发起请求的应用的源 `http://127.0.0.1:<port>` 构造邀请链接，而 Aeven API 拒绝发送 `sites.linkOrigins` 之外的链接（`invalid-link`）。仅修正链接并不能让受邀者进入：他们在网页应用中打开链接，而网页应用的 Host 既不知道该站点已被分享（`shared` 标记只留在发出邀请的设备上），也不一定读过所有者的站点记录。

## 决定

**文件像消息一样分享，只通过链接。** Files 窗格在本设备上的每个文件上显示“分享”，位于“打开方式”之前，应用则位于“发布”旁边；“创作”页面的弹窗和灯箱在“打开聊天”左侧显示“分享”。对话框就是消息分享对话框，标题为“分享文件”：其卡片；“创建链接”通过 `messageShare.createFile` 把文件副本发布到 Aeven API 的 `/s/<shareId>`；“管理”是同一份已创建链接列表。对话框不再有邮件邀请。`ui-message-share` 以 `shareLinks` 客户端服务提供该对话框。分享被拒绝时，像“发布”一样在分享对话框上方打开错误对话框。

**卡片显示文件的图片。** `artifactThumbs.picture` 返回 Artifacts 页面为文件绘制的图片：页面或文档的截图、PDF 的第一页、图片本身或视频的一帧。`messageShare.createFile` 把它放在文件字节之前发送（`pictureBytes`）；API 把它画在链接卡片上文件名旁，存为 `preview-v<n>.png`，并在链接页面上为没有查看器的文件显示它。`previewFile` 向 `POST /api/shares/files/card` 请求同一张卡片，因此对话框显示的就是链接展开时的样子。页面播放视频或音频，显示图片或 PDF，并提供“下载”；它提供的任何内容都不会在其源上运行脚本。

**在仍发出邀请的地方，桌面端的邀请可以正常工作。** `app-preview` 接受 `appUrl`，即受邀者登录的应用的源；桌面套件设为 `https://chat.aeven.io`。`/api/app-preview/enter` 只凭 `GET /api/sites/access/:name` 放行读者，并在本 Host 尚未读过时读取站点所有者（`siteOwner`）的记录。邀请路由为账户的其他设备保留文件所在文件夹的副本及其站点记录。

## 考虑过的替代方案

- **在链接旁保留邮件邀请。** 已从对话框中移除：只保留一种分享方式，即消息的分享方式。
- **在 Host 上绘制卡片。** API 已用品牌字体和背景绘制消息卡片；Host 只发送图片，两种卡片出自同一个渲染器。
- **通过文件夹已发布的网站提供公开链接。** 发布会让文件夹中的所有文件同时公开；文件链接只携带一份副本。

## 影响

- 文件链接保存创建链接时的文件；再次创建会替换副本及其图片。超过 64 MiB（API 的 `shares.maxFileBytes`）的文件会被拒绝；超过 `shares.maxPictureBytes` 的图片也会被拒绝。
- 没有图片或图片绘制失败的文件得到只有文件名的卡片。
- 文件不在本设备上的“创作”卡片无法分享：对话框报告找不到该文件。
- API 需先于 Host 部署：旧版 API 没有 `/api/shares/files/card`，不接受 `pictureBytes`，也不返回 `siteOwner`。
