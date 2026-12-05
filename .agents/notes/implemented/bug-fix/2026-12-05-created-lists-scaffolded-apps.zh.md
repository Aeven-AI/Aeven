# Agent Note：Created 页面列出 Session 用脚手架创建的应用

Status: implemented

[English](2026-12-05-created-lists-scaffolded-apps.md) | 中文

## 问题

2026-12-05，所有者在桌面端对话中要求制作一个面包店网站。Agent 以后台作业运行了 `npm create vite`，写入了应用的源码，用 `mv` 把文件夹移出检出目录，并把工作目录切换到该文件夹。应用在 Files 面板中运行，而 Created 页面没有它的卡片。

`collectArtifacts` 只在文件工具创建了文件、命令声明了文件或回复以路径指明文件时才列出它。应用的 `index.html` 由脚手架写出，因此日志中只有对它的编辑；托管的 Aeven Web 上的 `aeven-new-app` 也是如此。相对路径还按 Session 头部的工作目录解析，因此 `session/cwd` 事件之后记录的每个路径都指向不存在的文件。

## 决策

收集器从日志中给出候选应用页面，列表步骤在磁盘上逐一确认。

- **候选。** 当 Session 自己的某次 `bash` 或 `pwsh` 调用运行了包管理器的 `create` 或 `init`、某个 `create-*` 包或 `aeven-new-app` 时，从被修改文件所在文件夹起、直到该次修改的工作目录为止，每个文件夹的 `index.html` 都是候选。文件工具创建的 `package.json` 旁的 `index.html` 也是候选。候选带有 `project: true`，该标记从不离开 Host。
- **工作目录。** 收集器在计算候选以及文件夹 `index.html` 的 `edited` 时间时跟随 `session/cwd` 事件。
- **确认。** `present` 只在文件位于本设备、`appProjects.projectAt` 认可其文件夹、且该文件夹的 `package.json` 的创建时间不早于 Session 创建时间时保留候选。其他设备只依据本设备持有它的记录列出它。抹除操作跳过候选，因此从不删除 Session 只是在其旁边工作过的页面。

卡片图片、Files 面板和发布已经按 `index.html` 寻址应用，因此无需改动。

## 考虑过的替代方案

- **让 Agent 声明或指明应用。** 报告的对话中已加载 web-apps 技能，回复仍只提到文件夹和开发服务器的地址；依赖回复措辞的列表会漏掉应用。
- **扩大 bash 输出检测。** 它只监视前台命令文本中提到的扩展名；脚手架在后台运行，且不提及 `.html`。
- **列出 Session 修改过文件的每个项目文件夹。** 编辑现有 Vite 应用的开发 Session，包括在新 git worktree 中的子 Agent，会把该应用列为自己制作的。脚手架证据与创建时间一起排除了这些情况。
- **由脚手架写入会话事件。** 只有 `aeven-new-app` 属于 Aeven；桌面端的 `npm create` 仍不会被列出。

## 影响

没有 `index.html` 的应用（如 TanStack Start 项目）按同一页面路径列出（[说明](../feature/2026-12-05-tanstack-start-apps-open-by-folder-page.zh.md)）。由脚手架模式之外的命令启动的应用（如用 `cp` 复制的模板）只有在文件工具创建了其 `package.json` 时才列出。不报告创建时间的文件系统不会列出任何脚手架应用。`CACHE_VERSION` 为 13，因此每个 Session 的列表都会重新读取一次。
