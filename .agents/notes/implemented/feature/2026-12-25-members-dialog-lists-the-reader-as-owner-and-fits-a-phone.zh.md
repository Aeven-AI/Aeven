# Agent Note：成员对话框把读者列为所有者，并适应手机宽度

状态：implemented

[English](2026-12-25-members-dialog-lists-the-reader-as-owner-and-fits-a-phone.md) | 中文

## 问题

尚未共享的工作区或对话，其“共同协作”对话框不列出任何人，产品负责人把这看作故障：“No members?? Not even owner??”。在 360px 宽的窗口里，对话框底栏在角色控件和邀请按钮旁只给地址输入框留下 41px。在同样的窗口里，站点地址胶囊中首页的名称两端都被截断，因为居中的弹性行在 113px 宽的胶囊两端各留出 34px。

## 决定

`together.load` 返回 null 时，`TogetherDialog` 列出一行：来自 `@aeven/client-ui-primitives` 的 `readerDisplayName()` 加上所有者角色的标签。页面没有给出名字时不显示这一行。在宽度不超过 640px 的窗口里，`.togetherInvite` 把三个控件每行一个地堆叠，与 Modal 的堆叠底栏一致，`.siteHome` 在末端保留 8px。`.siteHome` 是居中的块，因此较长的名称从边缘开始，并以省略号结尾。

## 考虑过的替代方案

- **向 Host 请求读者的成员行。** 第一份邀请之前没有项目，Host 没有成员列表可以回答；页面已经给出读者的名字。
- **让邀请行换行而不是堆叠。** 原生客户端的布局引擎不会让基准为百分比、所在行靠增长确定宽度的项目换行，而 Modal 在手机上本来就堆叠底栏。

## 影响

所有者一行显示页面给出的名字，也就是第一份邀请邮件里的名字。首页名称比胶囊长时，在任何宽度下都以省略号结尾。
