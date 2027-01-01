# Agent Note：在对话中请求设备控制权，并允许模型交还

状态：implemented

[English](2026-12-01-device-access-asked-in-chat.md) | 中文

## 问题

模型对模拟器的控制权是 `@aeven/device` 的 `agentAccessEnabled` 授权。唯一能更改它的控件是设备面板设置对话框中的“允许模型控制设备”开关，而面板只在设置完成之前或设备支持关闭时显示该对话框。设置时没有打开开关的用户之后无法再授权，打开开关的用户也无法撤销，设备工具还会让模型把用户引向一个已不再显示的面板开关。

## 决策

`@aeven/tool-device` 改为询问而不是拒绝。访问关闭时，`device_list`、`device_open`、`device_screenshot` 与 `device_close` 通过 `ctx.userQuestions` 询问用户是否允许 Æven 控制其模拟器。选择“Allow”会调用 `ctx.devices.configure({ agentAccessEnabled: true })`，即设置开关写入的同一长期授权，然后调用继续；选择“Not now”、输入自定义回答或部署中没有提问应答方时，调用以 `DEVICE_NO_ACCESS` 失败，自定义回答原样传给模型。第五个工具 `device_revoke_access` 在用户要求模型停止时调用 `configure({ agentAccessEnabled: false })`；模型无法给自己授权。普通模式没有新增任何控件。

## 考虑过的替代方案

- **审批卡片（`ctx.approval`）。** 否决：它的授权只覆盖一次调用或一个会话，其说明告诉用户允许只作用于一次调用，而设备授权会启动 agent-device 守护进程并在调用结束后继续有效。提问可以在自身文本中说明这种长期效果。
- **设备面板或设置中的开关。** 暂时否决：普通模式的界面要保持不变。
- **从开发者模式重新打开设置。** 否决：没有开启开发者模式的用户仍然无法更改授权。

## 影响

授权仍是一项设置，在 `DeviceService` 中只有一个执行点，现在设置完成后可在对话中双向更改。提问文本及其选项是英文宿主字符串，与浏览器交接提问相同。设置完成后关闭设备支持本身仍然没有控件。模型多看到一条工具条目。
