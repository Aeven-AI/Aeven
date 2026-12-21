# Agent Note：设置面板可以下滑关闭

Status: implemented

[English](2026-12-21-settings-sheet-swipes-closed.md) | 中文

## 问题

在手机上，Settings 面板铺满屏幕，唯一的关闭方式是角落里的关闭按钮。iOS 读者期望全屏底部面板能随手指下滑并关闭，打开时从底部边缘升起。对话顶部和底部的渐隐也只会让滑入标题栏和输入框下方的对话变暗，而没有界面其他部分使用的模糊。

## 决策

在 768px 及以下宽度，[`ui-settings-general`](../../../../packages/client/ui-settings-general/README.zh.md) 将面板作为底部面板移动。`sheetMotion.ts` 把一个临界阻尼弹簧采样为 CSS `linear()` 缓动，并以 `--avn-settings-sheet-duration` 和 `--avn-settings-sheet-ease` 设置在面板上，面板的打开与离开动画读取它们。手指向下移动时面板随之移动，除非手指起始于已向下滚动的区域。松手时，若按 UIScrollView 的常规减速率，该速度的滑动停止位置超过面板高度的一半，面板关闭；否则弹回。两种运动都以手指的速度开始，离开动画从手指松开的位置开始。拖回静止位置以上时会像橡皮筋一样拉伸。触屏在安全区下方 10px 显示一个 48x5 的抓手胶囊。面板后方的页面保持不动。

[`ui-conversation`](../../../../packages/client/ui-conversation/README.zh.md) 在每条渐隐带下加入背景模糊，并用遮罩使其在外缘最强、在颜色渐隐结束处消失；`--avn-conversation-fade-blur` 设定其强度。

## 考虑过的替代方案

**iOS 页面表单的后退卡片**：后方页面缩到状态栏下方，四周为黑色并覆盖暗层。该方案已实现后又移除：读者希望 Settings 后方的屏幕保持不动，面板从顶部起完整覆盖它。

**以 JavaScript 动画循环执行松手后的运动**被否决：`useLeaveAnimation` 会让面板保持挂载直到其 CSS 离开动画结束，而 `linear()` 缓动能承载同一个弹簧，并由合成器运行。

**离开时让面板淡出**被放弃：iOS 底部面板滑动时不会淡出。

## 影响

不支持 `linear()` 的浏览器（Safari 17.2 之前）以固定时长运行后备曲线 `cubic-bezier(0.32, 0.72, 0, 1)`，因此快速滑动在那里不会延续其速度。起始于已滚动分区内部的向下拖动会滚动该分区，同一手势中不会带动面板。
