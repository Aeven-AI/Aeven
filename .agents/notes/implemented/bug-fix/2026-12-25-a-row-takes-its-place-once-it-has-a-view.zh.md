# Agent Note：row 有了 view 之后归位

Status: implemented

[English](2026-12-25-a-row-takes-its-place-once-it-has-a-view.md) | 中文

## Problem

在手机 app 中，一条约 700 词的回复结束后对话停止更新：回复完整显示，但它的操作行始终不出现，之后的消息在重新打开对话前也不显示。短回复正常结束。没有任何错误日志，事件也全部到达。

`mobile/src/dom/document.ts` 中的 `ChildList` 通过比较 native view 来安放到达已挂载 parent 的 child。尚未挂载任何内容的 transcript row 没有 view，因此被放在列表末尾、floor sentinel 之后，之后绘制出来时也留在那里。`mobile/src/dom/rows.ts` 中的 `Rows.update` 认为 children 按 flow 顺序排列；回复的 row 排在最后时，插在它前面的 row 被算作远在读者上方，永远不会挂载。

## Decision

`ChildList` 记住它在没有 view 时列入的 children。下一次读取顺序时，把其中已经有 view 的每一个按到达的 child 的方式安放。

## Alternatives considered

- **让 `Rows.update` 容忍乱序的 row。** sibling selector 和 `nextElementSibling` 读取的也是这个顺序，所以列表本身必须正确。

## Consequences

- 始终没有 view 的 child 留在末尾，并在每次读取顺序时被检查；这类 child 是尚未挂载任何内容的 row，没有需要搜索的 children。
