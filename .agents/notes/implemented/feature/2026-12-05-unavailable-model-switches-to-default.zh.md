# Agent Note：使用本设备无法运行的模型的对话切换到默认模型

Status: implemented

[English](2026-12-05-unavailable-model-switches-to-default.md) | 中文

## 问题

2026-12-05，所有者在 Aeven Web 上打开了一个对话，其桌面端选择了 Claude 模型，而托管 Host 没有适配器服务该模型。composer 停用，占位文字为 `This model is unavailable — select one to continue`。所有者认为这是糟糕的用户体验，要求改为显示对话框并自动切换到 Aeven Flash。

## 决定

`@aeven/client-ui-model-selection` 在本地有适配器服务宿主默认选择时，把此类会话切换到该默认选择；在所有随附配置中它都是 `Aeven-1.0-Flash`。每个不可用的选择在每个页面只切换一次，经由与用户手动选择相同的 `session.selectModel` 调用，并由基于 `Modal` 原语的 `shell.overlay` 对话框指明会话原来的模型和现在使用的模型。当宿主的默认模型同样没有适配器服务，或切换失败时，composer 阻塞块仍然保留。

## 考虑过的替代方案

- **在插件中写死 `Aeven-1.0-Flash`。** 宿主的默认模型已经是配置好的选择，写死的 id 会与之重复，并让使用其他默认模型的部署出错。
- **只为本设备的下一次请求切换。** 选择在会话日志中是持久的；设备本地的覆盖会让日志与模型请求不一致，这违反了“模型可见 ⟺ 已记录”规则。

## 影响

切换被记录在会话中，因此在有人选择其他模型之前，该对话在其桌面端也使用默认模型。账户中在线的桌面所服务的路由算作可用，因此该桌面在线时 Claude 对话不会被切换。

## 验证

对该包运行 `tsc`；在 Aeven Web 上实时检查。
