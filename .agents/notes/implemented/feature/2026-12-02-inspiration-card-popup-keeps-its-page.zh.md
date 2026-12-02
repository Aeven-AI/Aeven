# Agent Note：Inspiration 卡片弹窗保持其页面挂载

Status: implemented

[English](2026-12-02-inspiration-card-popup-keeps-its-page.md) | 中文

## 问题

打开 Inspiration 卡片会把地址切换到该卡片的起始地址（如 `/inspiration/instagram-original`），而该地址有自己的 `conversation.start` 条目。槽位渲染器按条目身份设置键，因此切换会卸载类别网格并在弹窗下挂载一个新的网格：每个短片重新开始播放，每张卡片再次显示加载指示，看起来像页面重新加载。

## 决定

`StartAddressClaim` 新增 `page`，即由其 `conversation.start` 条目显示所声明地址的已注册起始地址，`UiWorkspace.startPage()` 将其作为页面键返回。每个 Inspiration 类别只在自己的地址注册一个条目，其卡片模式声明 `page: <类别地址>`，因此打开或关闭卡片弹窗时重新渲染的是同一个已挂载的网格。

## 考虑过的替代方案

- **按组件而非条目身份为键控槽位条目设置键。** 否决：渲染器的错误边界依赖胜出条目变化时的全新挂载，而且每个键控槽位都会开始在条目之间保留状态。
- **在模块内存中保存每张卡片已就绪的图片状态。** 否决：重新挂载仍会让短片重新开始，并重新运行每张卡片的副作用。

## 影响

任何起始地址都可以显示另一个已注册地址的页面。若声明的 `page` 指向没有 `conversation.start` 条目的地址，则与未注册的键一样显示槽位的回退内容。

## 验证

在 Aeven Dev 中打开 `/inspiration` 并点击一张卡片：弹窗在卡片地址打开，网格中的卡片元素仍是相同的 DOM 节点。
