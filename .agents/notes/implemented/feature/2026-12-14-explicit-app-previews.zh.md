# Agent Note：显式应用预览

Status: implemented

[English](2026-12-14-explicit-app-previews.md) | 中文

## Problem

下载的首页可能排在用户要求制作的页面之前。命令也能生成任意 HTML 文件名的成品。

## Decision

成功的写入和编辑可以为每个 HTML 文件记录预览选择。Bash 在验证过的输出上记录选择。聊天和“已创建”采用轮次中每条路径最后一次显式选择。指定的最终预览路径优先于推断的页面和目录移动。

## Alternatives considered

仅按文件名或命令来源排序无法区分参考副本和生成的网站。

## Consequences

未标记的轮次保留自动选择。智能体标记每个完成的应用，将中间副本标为参考。多个标记页面分别生成卡片。
