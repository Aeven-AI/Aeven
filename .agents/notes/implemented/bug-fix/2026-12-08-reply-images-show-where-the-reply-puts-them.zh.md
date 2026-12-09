# Agent Note：回复图片显示在回复放置的位置

Status: implemented

[English](2026-12-08-reply-images-show-where-the-reply-puts-them.md) | 中文

## Problem

回复显示其轮次中某条命令生成的截图时，轮次关闭后这些截图就消失了。`replyImageVisible` 会隐藏已关闭轮次尾部也会绘制的回复图片，于是一组截图变成只剩说明文字的空白 4:3 方格，单张图片则显示“Image not shown”及其路径。尾部行把图片绘制在轮次末尾，远离提到它们的正文。

## Decision

- 回复总是绘制它显示的图片。`replyImageVisible` 只隐藏来源既不是生成图片、也不是该轮次存储附件的图片。
- `read-images` 轮次数据记录 `shown`：`reply-images/stored` 为该轮次回复记录的附件 id。`TurnTailNodeView` 将其作为 `shownImages` 传给尾部所有者。
- deliverables 尾部行在其图片区中略去存储副本位于 `shownImages` 中的产出图片；其行仍留在文件表中。

## Alternatives considered

**让尾部成为唯一显示图片的位置，并从回复中去掉图片。** 回复的说明文字和顺序描述了这些图片；把它们移到轮次末尾，会让正文提到并不在那里的图片。

**在两处都绘制图片。** 同一张截图会在一个轮次中出现两次。

## Consequences

- 回复按工作区路径显示且没有存储副本的图片不在 `shownImages` 中，因此尾部也会绘制它。
