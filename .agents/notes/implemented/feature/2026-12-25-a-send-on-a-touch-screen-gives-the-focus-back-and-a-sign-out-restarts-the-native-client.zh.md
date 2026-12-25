# Agent Note：触摸屏上发送后交还焦点，登出会重启原生客户端

状态：implemented

[English](2026-12-25-a-send-on-a-touch-screen-gives-the-focus-back-and-a-sign-out-restarts-the-native-client.md) | 中文

## 问题

发送之后，输入区在所有设备上都保持焦点，所以手机上的屏幕键盘一直盖在回复上；产品负责人要求它在原生客户端和 Web 上都收起。在原生客户端里，账户菜单的“退出登录”结束会话后调用 `window.location.assign('/')`，而该客户端把它当作路由变化：应用保持挂载并画着旧的读者，文档却已离开它的会话，之后的请求都不带凭据发出。

## 决定

`InputBar` 在两条发送路径（按键和主按钮）上的 `keyboard.submit` 之后调用 `leaveFieldOnTouch()`：当 `(pointer: coarse)` 匹配时，让当前活动元素失去焦点。`ui-auth-aeven` 导出 `pageIsLeaving`。原生客户端的 `location.assign` 在文档已离开会话时重新加载客户端，它的 `location.reload()` 也一样：启动循环结束正在运行的客户端，并从登录检查重新开始。

## 考虑过的替代方案

- **只在原生编辑器里失去焦点。** 手机上的 Web 有同样的键盘盖在同样的回复上，负责人要求两者都改。
- **在所有设备上失去焦点。** 有实体键盘时下一条消息可以立刻输入；那里保持焦点。
- **让原生客户端里每一次同源的 `location.assign` 都重启。** 从通知打开对话把它用作导航；在那里重启只会更慢而没有好处。

## 影响

带实体键盘且为粗指针的平板，发送后和手机一样失去焦点。在原生客户端里，`location.reload()` 会重启客户端，而之前它什么都不做。
