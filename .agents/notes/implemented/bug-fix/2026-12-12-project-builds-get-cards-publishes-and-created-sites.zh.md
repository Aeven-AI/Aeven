# Agent Note：共享项目的构建显示应用卡片，智能体在预览中检查并按要求发布，Created 列出已发布站点

Status: implemented

[English](2026-12-12-project-builds-get-cards-publishes-and-created-sites.md) | 中文

## 问题

两个托管会话中出现了四个故障。ZenWax 会话在共享项目的文件夹 `sandbox/accounts/.projects/<id>` 中工作，其构建不再显示应用卡片：`@aeven/tool-bash` 中的 `isScratchDirectory` 把绝对路径含点开头片段的每个文件夹都当作临时文件夹，因此共享项目的每个文件夹都被跳过，工具结果没有记录任何 `producedFiles`。被要求修复菜单字体颜色时，同一会话的智能体在预览中检查了修复，运行 `aeven-build`，把它当作部署，检查 `zenwax.aeven.app` 约八分钟，直到读者按下 Update app。构建不改变已发布站点这条规则只写在 web-apps 技能中，而该会话已被压缩。智能体还在回复中以一个自编的路径 `shots/nav-tone.jpg` 写入截图，该路径从未存在，尽管附件的规范化副本路径已经给了它。在第三个会话中，从预览发布的站点没有出现在 Created 中，因为 Created 只列出工具结果提到的文件。

## 决定

`isScratchDirectory` 现在查看文件夹相对于工作区根目录的路径：只有工作区内的隐藏文件夹才算临时文件夹，位于隐藏文件夹下的工作区照常关注。站点只在本人要求时发布。`aeven-build` 以 `aeven-build: built dist/. Check it in the preview. There is no deploy pipeline: nothing publishes it on its own, and the published site keeps its previous version until the person publishes it, so never wait for or check the live site.` 结束，`publish_app` 的描述、`app_database` 的已发布站点说明和 web-apps 技能都说明智能体在预览中检查改动，从不等待或检查线上站点，只在本人要求时调用 `publish_app`；构建输出行和工具描述会在每个会话中送达模型，无论是否已压缩。仅靠文字在 ZenWax 会话中并不奏效，其自身历史从第 27 轮起就描述了一条部署流水线：部署后的现场测试中，智能体读到新的构建输出行后仍再次轮询站点。因此 `@aeven/host-app-preview` 在 `tools/pre-execute` 中拒绝参数含有该会话已发布主机名并等待重试的工具调用。在下一次现场测试中，智能体把“在预览中检查结果”理解为要先调用 `publish_app`，因此同一关卡现在把每个 `publish_app` 调用变成一个审批，本人回答后才会发布任何内容；它不提供在会话其余时间内有效的授权，因此每次发布都由本人决定。附件的规范化副本说明告诉模型，要显示图片就把该确切路径写成 Markdown 图片；回复若展示了不存在的本地图片，`@aeven/tool-fs` 会在轮次结束前引导一次，让模型用真实路径重写回复。`@aeven/host-app-preview` 中的 `appProjects.publishedPages(sessionId)` 应答某会话已发布站点的页面，`@aeven/host-artifacts` 把每个页面作为应用列出，除非某个工具结果已经提到它。已发布应用的页面若不在列出它的设备上（例如桌面会话的页面在 Aeven Web 上，后者既没有该文件夹也没有其副本），则带着 `site` 中的站点地址列出，其 Created 卡片在新标签页中打开该地址。

## 考虑过的替代方案

**把发布步骤留给 web-apps 技能。** 压缩后的会话保留工具列表，但可能丢失技能文本，ZenWax 的智能体正是这样丢失它的。

**每次改动在预览中可用后就发布**，即 web-apps 技能先前的做法。本人尚未看过的改动不是其批准的发布；智能体会告诉他们线上站点在发布后才显示该改动。

## 影响

`@aeven/tool-bash` 的 `tests/tools.spec.ts` 在 `.projects/p-1` 下的工作区中构建应用，并检查工作区自身 `.cache` 中的构建不记录任何内容。`@aeven/host-artifacts` 的 `tests/list.spec.ts` 列出没有工具结果提到的已发布页面，已提到的只列出一次，并带着 `site` 列出此处没有设备持有的已发布页面。`@aeven/llm` 的 `tests/content.spec.ts` 固定新的附件说明，`@aeven/tool-fs` 的 `tests/reply-images.spec.ts` 对展示自编路径的回复引导一次。在改动前的代码上，这三项各自失败。新的 `aeven-build` 行在 `install-app-template.sh` 再次运行后才会进入托管沙箱。
