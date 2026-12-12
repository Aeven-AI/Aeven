# Agent Note：共享项目的构建显示应用卡片，智能体会发布，Created 列出已发布站点

Status: implemented

[English](2026-12-12-project-builds-get-cards-publishes-and-created-sites.md) | 中文

## 问题

两个托管会话中出现了四个故障。ZenWax 会话在共享项目的文件夹 `sandbox/accounts/.projects/<id>` 中工作，其构建不再显示应用卡片：`@aeven/tool-bash` 中的 `isScratchDirectory` 把绝对路径含点开头片段的每个文件夹都当作临时文件夹，因此共享项目的每个文件夹都被跳过，工具结果没有记录任何 `producedFiles`。同一会话的智能体在构建后从未调用 `publish_app`；它把 `aeven-build` 当作部署，检查 `zenwax.aeven.app` 约八分钟，直到读者按下 Update app。只有 `publish_app` 才会更新站点这条规则只写在 web-apps 技能中，而该会话已被压缩。智能体还在回复中以一个自编的路径 `shots/nav-tone.jpg` 写入截图，该路径从未存在，尽管附件的规范化副本路径已经给了它。在第三个会话中，从预览发布的站点没有出现在 Created 中，因为 Created 只列出工具结果提到的文件。

## 决定

`isScratchDirectory` 现在查看文件夹相对于工作区根目录的路径：只有工作区内的隐藏文件夹才算临时文件夹，位于隐藏文件夹下的工作区照常关注。`aeven-build` 以 `aeven-build: built dist/. A published site keeps its previous version until publish_app updates it.` 结束，`publish_app` 的描述说明构建不会改变已发布的站点，智能体必须调用该工具，而不是等待或检查线上站点；两者都会在每个会话中送达模型，无论是否已压缩。附件的规范化副本说明告诉模型，要显示图片就把该确切路径写成 Markdown 图片。`@aeven/host-app-preview` 中的 `appProjects.publishedPages(sessionId)` 应答某会话已发布站点的页面，`@aeven/host-artifacts` 把每个页面作为应用列出，除非某个工具结果已经提到它。

## 考虑过的替代方案

**把发布步骤留给 web-apps 技能。** 压缩后的会话保留工具列表，但可能丢失技能文本，ZenWax 的智能体正是这样丢失它的。

**每次构建后自动发布。** 构建不是读者批准的发布；`publish_app` 仍是智能体的显式步骤。

## 影响

`@aeven/tool-bash` 的 `tests/tools.spec.ts` 在 `.projects/p-1` 下的工作区中构建应用，并检查工作区自身 `.cache` 中的构建不记录任何内容。`@aeven/host-artifacts` 的 `tests/list.spec.ts` 列出没有工具结果提到的已发布页面，并且已提到的只列出一次。`@aeven/llm` 的 `tests/content.spec.ts` 固定新的附件说明。在改动前的代码上，这三项各自失败。新的 `aeven-build` 行在 `install-app-template.sh` 再次运行后才会进入托管沙箱。
