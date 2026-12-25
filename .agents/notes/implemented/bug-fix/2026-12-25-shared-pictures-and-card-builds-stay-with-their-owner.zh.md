# Agent Note：分享的图片和卡片构建只取自其所有者

Status: implemented

[English](2026-12-25-shared-pictures-and-card-builds-stay-with-their-owner.md) | 中文

## Problem

两个 Host 服务会为已登录账户从该账户无权打开的位置读取文件。`message-share` 从 Host 上每个已注册的工作区嵌入被分享消息所指的图片（按路径或按工作区地址），因此指向另一个账户工作区中图片的消息会把它发布出去。`artifact-previews` 在绘制应用源页面的卡片时，取其旁边第一个存在的 `builtPages` 候选，并会顺着 `dist` 或 `build` 链接离开该文件夹。两者都是通过阅读代码发现的；都没有在线上 Host 上尝试。

## Decision

`message-share` 只把 `owner` 为分享账户的工作区传给 `buildSnapshot`，与 `project-context` 和 `sandbox-policy` 的选择方式相同；会话自己的目录仍被允许。`artifact-previews` 通过 `builtPage` 查找构建，只有当候选解析到源页面的文件夹之内时才接受它。

## Alternatives considered

- **两者都通过 `workspace-files` 限制。** 暂时否决：两者都为浏览器和大小直接用 Node 读取，而该路由的限制按会话而不是按文件夹。

## Consequences

共享项目中的被分享消息仍会嵌入会话自己目录中的图片。为卡片绘制的页面仍可在自身标记中指向磁盘上的其他文件；预览浏览器是否能读取它们没有检查，是这一发现中尚未解决的部分。
