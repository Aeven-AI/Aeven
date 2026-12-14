# Agent Note：应用卡片跳过命令保存的参考页面

Status: implemented

[English](2026-12-14-app-card-skips-command-saved-reference-pages.md) | 中文

## Problem

只要 Turn 的产出文件包含任意 `.html` 页面，它就会显示应用卡片。页面取自离工作区根目录最近的网页，`index.html` 只在同一深度下优先。构建先用命令把设计参考抓取到 `ref/home.html` 时，该 Turn 的应用卡片就预览了抓取来的源码副本，与构建好的站点相比看起来是坏的。参考页面若比构建项目的 `index.html` 更靠近工作区根目录，也会胜出，因为深度排在 index 名称之前。

## Decision

当路径的每次变更都来自命令产出文件、而不是文件工具时，`ProducedFile` 携带 `declared: true`。`@aeven/client-ui-deliverables` 中的 `appOf` 现在无论深度如何都把 `index.html` 排在所有其他网页之前，其次才取离根目录最近的页面。Turn 没有 `index.html` 时，只在不带 `declared` 的页面中选取应用页面；仅由命令获取或复制的页面（例如参考副本）仍显示为文件行，不生成应用卡片。应用页面确定后，移动后的应用选择仍使用该 Turn 的全部页面。

## Alternatives considered

**跳过名为 `ref`、`reference` 或 `source` 的文件夹。** 不采用，因为文件夹名称只是约定，不是证据，真实应用也可能使用这些名称。

**要求每个应用页面都是 `index.html`。** 不采用，因为文件工具写出的单个页面，以及移动后的应用写在另一个文件夹中的页面，都会失去卡片。

## Consequences

只由命令写出、且文件名不是 `index.html` 的单个应用页面所在 Turn 不再显示应用卡片；它的文件行仍可打开和预览。选择在客户端完成，因此 Web 客户端加载后，已经记录在日志中的 Turn 也会得到修正。
