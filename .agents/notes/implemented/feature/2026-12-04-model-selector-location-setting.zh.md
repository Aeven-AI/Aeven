# Agent Note：模型选择器位置设置

Status: implemented

[English](2026-12-04-model-selector-location-setting.md) | 中文

## 问题

composer 控制行把模型选择器作为独立的圆形按钮，放在附件、听写和发送旁边。用户希望这一行默认更简洁，把模型与推理强度的选择放进 composer 选项弹窗，多走一步即可；同时为经常切换模型的人保留圆形按钮。

## 决定

- **由一项账户设置选择位置。** [`avn-client-ui-model-selection`](../../../../packages/client/ui-model-selection/README.zh.md) 在宿主注册账户范围的 `ui-model-selection` 设置分区，只有一个字段 `placement`：`menu`（默认）或 `composer`。其 **模型选择器位置** 一行位于设置 › 通用 › 外观，顺序为 14，紧接“对话显示”（13），标题下方带一行说明。
- **composer 渲染两次模型位，由占用者选择。** `conversation.input.model` 插槽的所有者属性为 `ModelSeatOwnerProps`，它在 `InputControlOwnerProps` 之上增加 `placement: 'composer' | 'menu'`。`InputBar` 在控制行以 `placement: 'composer'` 渲染该插槽，并把第二次以 `placement: 'menu'` 渲染的结果交给 `ComposerOptions`，成为弹窗的最后一行。`ModelSelect` 读取偏好，在不匹配的位置什么也不渲染，因此插槽仍只有一个占用者，其他插件无需知道这项设置。
- **在菜单中时，模型位是一行，选择器在其旁打开。** 该行显示“模型与推理等级”，图标、标签和箭头的布局与其他选项行相同；Model/Effort 卡片借助 `avn-client-ui-primitives` 的 `useBesidePlacement` 放在该行旁边，视口侧面放不下时改为上下堆叠。
- **composer 弹窗打开时升到顶部区域之上。** 当 composer 模型位中有打开的菜单、列表框或对话框时，`ConversationRoot` 通过观察自身子树的 `MutationObserver` 给它加上 `data-composer-popup` 标记（这些弹窗由占用者插件绘制），样式表把带标记的模型位抬到 z-index 53：高于顶栏及其渐隐（30）、侧边栏（50）和角落控件（52），低于提示与对话框层（55）。因此在手机上键盘打开时，伸到栏顶的弹窗会盖住渐隐和角落按钮。只有弹窗打开时才抬升，其余时间宽度拖柄（29）仍可抓取。

## 考虑过的替代方案

**用第二个插槽移动模型位。** 由同一插件提供一行 `conversation.input.options`，会让模型位的状态、路由和锁定处理分散在两个占用者里；一个占用者加上所有者提供的位置，只保留一个来源。

**在模型位上使用 `:has()` 选择器。** 无需脚本，但 Safari 15.4 之前不支持，低于客户端的 iOS/Safari 14.5 基线。

**按设备保存的设置。** 这一选择是布局偏好，应像“对话显示”一样随账户在桌面端和网页端同步。

## 影响

新账户在控制行看不到模型圆形按钮；模型和推理强度仍可从选项中找到。想恢复圆形按钮的人把设置切换为 **在输入框中**。

## 验证

已在桌面应用中实际检查：**在菜单中** 时控制行没有圆形按钮，“模型与推理等级”是选项的最后一行，其卡片在该行旁打开；设置行显示标题、说明和当前值。在 390×420 视口中，打开的模型列表盖住顶部渐隐和侧边栏切换按钮，关闭后模型位回到 z-index 7。
