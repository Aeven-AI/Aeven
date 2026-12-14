# Agent Note：保留与命令输出同轮次的文件工具网页并从已创建页面排除参考页

Status: implemented

[English](2026-12-14-keep-file-tool-pages-and-exclude-reference-pages-from-created.md) | 中文

## Problem

当同一 Turn 既运行了产出文件的 shell 命令（例如下载 `ref/home.html` 参考页或 `assets/hero-film.mp4` 素材），又通过文件工具写出了构建好的网页应用（`index.html`）时，`@aeven/client-ui-deliverables` 中的 `producedFilesForClosing` 会在 `declared.length > 0` 时丢弃所有非声明文件。这导致 `index.html` 从该 Turn 的产出文件中消失：在 #1156 之前应用卡片错误地预览 `ref/home.html`，在 #1156 之后应用卡片直接消失而不是预览 `index.html`。此外，`@aeven/host-artifacts` 仍会把命令声明的非 index 网页（如 `ref/home.html`）作为 `page` 产物收集，导致抓取来的参考页与构建站点一并出现在 `/created/apps`。

## Decision

当 Turn 存在命令声明输出时，`producedFilesForClosing` 会一并保留文件工具写出的 `.html`/`.htm` 网页，同时继续排除 `cv.json`、`deck.json` 等非 HTML 源文件。`appOf` 也会无论目录深度如何都将文件工具写出的 `index.html` 排在命令声明的 `index.html` 之前。在 `@aeven/host-artifacts` 中，`collectArtifacts` 会跳过命令声明的非 index `.html`/`.htm` 网页（仍将其记入 `producedComparable`/`producedRelative` 以免正文提及重新加入，而 `cv.html`、`deck.html` 等技能导出页仍通过 `pages` 进入列表），并将 `CACHE_VERSION` 提升至 20 以重建已有产物缓存。

## Alternatives considered

**完全移除 `producedFilesForClosing` 中的仅声明过滤。** 不采用，因为简历和演示文稿轮次会把 `cv.json`、`deck.json` 与导出的 PDF/DOCX/PPTX 一同列出。

**按目录名（`ref/`、`rip/`）过滤参考页。** 不采用，因为目录名只是约定而非来源证据，真实站点也可能位于 `*-rip` 等文件夹中。

## Consequences

同一轮次中既用命令下载素材或参考页、又用文件工具写出 `index.html` 时，产出文件会保留 `index.html` 并正确显示构建站点的应用卡片。`/created/apps` 只列出构建的 `index.html`、文件工具写出的网页和技能导出页，不再列出 `ref/home.html` 等抓取来的参考页。
