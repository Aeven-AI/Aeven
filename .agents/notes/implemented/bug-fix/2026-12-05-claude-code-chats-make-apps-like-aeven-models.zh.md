# Agent Note：Claude Code 对话制作的应用与其他对话一样打开、列出和询问

Status: implemented

[English](2026-12-05-claude-code-chats-make-apps-like-aeven-models.md) | 中文

## 问题

2026-12-05，所有者在 Aeven 仓库项目的一个对话中用 Claude Opus 请求制作一个很小的 React 应用。Claude 模型在桌面端通过 Claude Code 运行。这次运行有四处出错。

- Claude Code 把应用放在仓库的同级文件夹中，位于对话无需询问即可写入的所有文件夹之外，因此那里的每次 `Read` 和 `Write` 都触发审批：一个回合五次。
- 它尝试用 `preview_navigate` 显示应用，而该工具打开的是网址，随后放弃。web-apps 技能只写了“打开其 `index.html`”，没有指明工具；桥接服务器的说明只提到浏览器。
- 对话的产出文件行是空的。`turnDeliverables` 折叠读取 Aeven 的 `write`、`edit` 和 `str_replace_editor`；Claude Code 对话记录的是 `Write`、`Edit` 和 `MultiEdit`。
- Created 页面没有卡片。[脚手架应用笔记](2026-12-05-created-lists-scaffolded-apps.zh.md)中的应用页面候选要求一次 `bash` 或 `pwsh` 调用以及工作目录内的文件；这次运行用的是 `Bash`，文件夹在工作目录之外。

## 决定

- **产出文件。** `mutationCalls` 把 Claude Code 的 `Write`、`Edit` 和 `MultiEdit` 读作参数相同的 Aeven 工具，`settledMutation` 把 `Write` 结果中的 `File created` 读作创建。对话的文件行与 Created 页面共用这一折叠，因此两处都得到这些文件。
- **应用候选。** `Bash` 算作其命令可以启动项目的 shell，`Write` 提供页面标题，在工作目录之外修改的文件以离它最近的四个文件夹的 `index.html` 为候选。磁盘上的确认不变，因此无关的上级文件夹在那里被丢弃。
- **无需审批的文件夹。** 在 `workspace-write` 下，`ClaudeCodeRuntime` 把沙箱策略的附加可写根目录作为 `additionalDirectories` 传给 CLI。账户的 Aeven 文件夹是其中之一，因此 Claude Code 在那里的工作方式与 Aeven 自己的工具一致。
- **应用放在哪里、如何打开。** web-apps 技能要求在会话工作区中制作应用，工作区存放其他项目的代码时改在 Aeven 文件夹中制作，并用 `sidebar_files` 的 `open` 操作显示它。桥接说明指出了 `sidebar_files`。

## 考虑过的替代方案

- **由镜像工具的结果元数据声明文件。** `producedFiles` 条目算作声明的输出，即使 Session 没有创建该文件，Created 页面也会列出它；Claude Code 编辑过的每个仓库文件都会变成产物。
- **允许读取对话文件夹之外的所有文件。** Aeven 的文件工具遵循更宽的读取权限，但 Claude Code 的审批是它自己的；把它放宽到策略的可写根目录之外，授予的权限就超出了对话权限预设所声明的范围。
- **遍历外部文件的每个上级文件夹。** 每个候选在每次列出时都要一次 `stat`；四个文件夹覆盖了脚手架写入源文件的深度。

## 影响

- Claude Code 会话在启动时读取一次附加目录。之后配置的可写根目录从该对话的下一个会话起生效。
- Claude Code 搭建后只通过 `Bash` 修改、没有任何文件工具调用的应用仍不会列出。
- `CACHE_VERSION` 为 14，因此每个 Host 重建一次 Created 缓存。
