# Agent Note：触摸屏上发送后，点按一次即可填入建议

状态：implemented

[English](2026-12-25-one-press-takes-the-suggestion-after-a-send-on-a-touch-screen.md) | 中文

## 问题

点按建议的下一条消息时，只有按下那一刻草稿持有焦点才会填入；否则只让草稿获得焦点。自从触摸屏上发送后交还焦点（[记录](2026-12-25-a-send-on-a-touch-screen-gives-the-focus-back-and-a-sign-out-restarts-the-native-client.zh.md)）以来，回复之后出现的建议在那里总是遇到没有焦点的草稿，所以要点按两次，中间键盘还会升起。在原生客户端里它根本无法填入：点按从 `editor.getRootElement()` 读取焦点，而 Lexical 在那里没有根元素。

## 决定

`InputBar` 保留两个 ref。`draftFocused` 跟随草稿自己的 `focus` 和 `blur` 事件，取代与编辑器根元素的比较，因此原生客户端的输入框同样算数。`sentAway` 在 `leaveFieldOnTouch()` 于发送后取走焦点时置位，在草稿再次获得焦点、建议点按读取它、以及会话切换时清除。任一 ref 置位时，点按建议即填入。

## 考虑过的替代方案

- **在触摸屏上任何点按都填入建议。** 之后打开的对话里，点按输入区本想输入自己的消息，却会插入建议。
- **可能有建议跟随时，发送后保持焦点。** 键盘会再次盖住回复，而负责人要求结束这种情况。
- **让原生客户端的编辑器从 `getRootElement()` 返回它的输入框。** 试过：Lexical 自己的更新路径会读取该调用，输入的文字不再进入草稿。

## 影响

触摸屏上发送之后，对随后出现的建议的第一次点按即填入并升起键盘。其间草稿曾获得焦点又失去的，仍像以前一样需要点按两次。
