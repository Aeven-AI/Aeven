# Agent Note：由打开和构建的页面生成应用卡片

Status: implemented

[English](2026-12-19-app-card-from-opened-and-built-pages.md) | 中文

## Problem

一个改进克隆游戏的 Turn 结束时没有应用卡片。它对 HTML 文件的唯一一次编辑位于一个在后续文件上失败的 `edit` 调用中，读取函数丢弃了整个调用。它的构建脚本在没有 `index.html` 的文件夹中从 `src/` 写出 `salmon-run.html` 和 `dist/index.html`，因此命令监视没有把该文件夹视为应用。它随后在 Files 侧边栏打开的页面则完全没有被读取。

## Decision

读取函数保留部分失败的 `edit` 报告为已编辑的文件。命令监视记录命令写出但未提到的网页，标记为 `built`。成功用 `sidebar_files` 打开网页会被记录，标记为 `opened`。两种标记都只指明预览候选，从不表示更改的文件，因此“已创建”页面和文件历史会忽略它们。客户端先选最后打开的页面，再选离应用文件夹最近的构建页面，并且仅当该 Turn 在该应用文件夹中写过代码时才选。显式的 `app_entry` 仍然优先。

## Alternatives considered

- **预览已编辑的 `src/index.html`：** 它加载只有构建才会写出的脚本，因此无法运行。
- **把每个构建页面都视为声明的输出：** `git pull` 或导出器的中间页面会因此成为文件行或卡片。

## Consequences

此更改之前写入的日志，如果含有打开的页面，就会获得卡片；未记录的构建不会带来任何内容。部分编辑从工具的错误文本读取，该文本给出未处理的文件数，因此更改该文本时必须同步更新 `appliedCalls`。
