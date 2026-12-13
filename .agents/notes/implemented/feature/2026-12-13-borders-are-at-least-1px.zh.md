# Agent Note：边框、圆环与分割线至少 1px

Status: implemented

[English](2026-12-13-borders-are-at-least-1px.md) | 中文

## 问题

Web 界面以 0.5px 绘制中性边框、elevation 描边和填充分割线，ui-theme 的 elevation spec 会拒绝比这更宽的中性 solid 边框或填充分割线，并为 1px 的条目保留一份欠账登记。产品负责人不希望任何地方出现 0.5px 线条。该规则也让 `main` 失败：一个以 1px 绘制的项目转交复选框打破了扫描。

## 决定

`packages/` 与 `apps/` 下的每个 border、outline、box-shadow 圆环（包括 `--dsw-elevation-stroke`）以及线条尺寸的 height 或 width 都以 1px 或更宽绘制；原 0.5px 声明改为 1px。elevation spec 的发丝线扫描及其两份欠账登记被一项检查取代：拒绝包样式表中的任何亚像素线条。`0 0.5px 0.5px` 这类带偏移的投影不算线条，予以保留。`docs/web-styling.md` 写明 1px 下限。

这取代了[elevation 描边说明](2026-09-01-web-elevation-stroke-shadows.zh.md)和[弹层边缘说明](2026-09-13-popup-rim-and-one-control-cell.zh.md)中记录的 0.5px 粗细。

## 考虑过的替代方案

**把该复选框记为边框欠账。** 这能修好测试，但保留了一条把每条新边框推向 0.5px 的规则。

## 影响

在高密度屏幕上，轮廓和分隔线显得更重。TypeScript 中的内联样式（订阅登录界面、代码视图、关于窗口）也已一并转换；spec 只扫描样式表。
