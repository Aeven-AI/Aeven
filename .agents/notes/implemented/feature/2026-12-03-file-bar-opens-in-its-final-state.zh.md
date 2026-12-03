# Agent Note：文件的按钮行以最终状态打开

Status: implemented

[English](2026-12-03-file-bar-opens-in-its-final-state.md) | 中文

## 问题

在 Files 窗格中打开已发布页面时，其按钮行在首次渲染后变化了两次。“发布”按钮在 Host 应答页面的打开请求之前显示“发布”，之后显示“已发布”。打开按钮显示一个标为“在访达中显示”的加载指示器约两秒，直到桌面列出该文件的应用，之后才显示默认应用的图标。这两项事实都已保存在 Host 上：站点注册表记录哪些站点已发布，而文件类型的默认应用很少变化。

## 决策

Host 通过 `webserver/index-inject` 全局变量把这两项事实随应用的索引页面一起发送，客户端在首次渲染时读取它们。

- `@aeven/host-app-preview` 推送 `__AVN_PUBLISHED_SITES__`：按会话列出读者已发布站点的文件夹，来自 `SiteNames.publishedFolders`。Files 窗格的客户端存储（`app-preview.ts` 中的 `knownPublished`、`notePublished`）以它为起点，并采纳之后的每次打开应答、发布和取消发布，因此在同一次页面加载中再次打开的页面也从正确状态开始。在 Host 为该页面应答之前，标签跟随该存储，之后跟随应答。
- `@aeven/api-session-controller` 把每个所列文件扩展名的默认应用保存到 `default_applications` 存储域（`DefaultApplications`），并在能于桌面打开文件的 Host 上把保存的集合作为 `__AVN_DEFAULT_APPLICATIONS__` 推送。文件自身的应用列表加载期间，打开按钮显示保存的默认应用；每次列出都会同时更新保存的集合和客户端的副本。
- `@aeven/host-artifacts` 为本设备上的每个页面给出读自 `appProjects.published` 的 `published`，因此“已创建”列表随文件携带页面的发布状态。

## 考虑过的替代方案

- **在浏览器的 `localStorage` 中记住这两项事实。** 已否决：Host 已经保存了它们，而每个浏览器各存一份副本，在账户的其他浏览器上都是错的。
- **在 Host 应答之前隐藏按钮行的站点操作。** 已否决：按钮行仍会变化，只是更晚。

## 影响

站点按其打开时所用的文件夹形式查找，即相对于工作区或绝对路径，因此以另一种形式打开的页面在 Host 应答之前按未发布开始。在操作系统中更改的默认应用，从下一次列出该类型文件时开始显示。索引全局变量在每次页面加载时读取一次；在另一台设备上的发布，在 Host 为该页面应答时显示。
