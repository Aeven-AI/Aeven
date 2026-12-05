# Agent Note：设置留在设备上；只有声明为账户作用域的命名空间同步

Status: implemented

[English](2026-12-05-settings-stay-on-the-device.md) | 中文

## 问题

2026-12-05，所有者发现默认模型、语言、对话显示方式、模型选择器位置、忙碌时 Enter 的行为以及媒体模型选择都随账户同步到每台设备，并要求各客户端的设置保持独立。默认模型使它成为缺陷：每次选择模型都会保存账户默认值，因此在桌面端选择 Claude 后，它成为 Aeven Cloud 的默认值，而 Aeven Cloud 不服务任何 Claude 路由。Aeven Web 上的新对话随后从 Host 无法运行的模型开始，而[自动切换到默认模型](2026-12-05-unavailable-model-switches-to-default.zh.md)没有可用的默认值可切换。转发给正在运行对话的设备的选择也会保存那台设备的默认值，因此在手机上输入会改变桌面端的默认值。

`reach: 'account'` 有两层含义：账户同步镜像该命名空间，以及启用 `accountSections` 的 Host 为每个账户保存各自的分节。主题这类 `perAccount` 设备命名空间在这种 Host 上报告为 `account` 作用域，因此托管 Host 把它发布到了 `settings/account` 文档。

## 决定

`SettingsDescriptor.synced` 只对所有者以 `reach: 'account'` 注册的命名空间为 true，`@aeven/settings-sync` 镜像 `synced` 命名空间，而不是每个 `account` 作用域的命名空间。`agent-default-model`、`locale`、`ui-chat`、`ui-model-selection`、`ui-conversation`、`media` 和 `media-video` 以 `reach: 'device', perAccount: true` 注册，与 `ui-theme` 已有的方式相同，因此每台设备持有自己的值，而服务多人的 Host 仍为每个账户保存一份。`file-sync` 保持 `reach: 'account'`，因为忽略规则不同的两台设备会对同一文件夹的内容产生分歧。

`@aeven/api-session-controller` 把模型选择保存为用户做出选择的那台设备的默认值：应用设备对转发来的 `select-model` 跳过保存，转发设备在自己服务该路由时保存该选择。`AgentDefaultModelConfig.servedSelection` 在已保存默认值的路由没有适配器时返回组合配置项，模型目录、新 Agent、分叉以及没有已记录请求头的 Session 都通过它读取。

## 考虑过的替代方案

- **把这些命名空间改为普通的 `device` 作用域。** 否决：在托管 Host 上所有账户会共用一个分节。
- **改写路由未被服务的已保存默认值。** 否决：暂时退出登录的提供方会让用户丢失其选择；在读取时解析可以保留它。
- **在 `currentSelection()` 内校验默认值。** 否决：该服务没有按账户路由所需的账户上下文，因此持有该上下文的调用方传入 `served` 谓词。

## 影响

已经镜像的值留在各设备上，不再跟随之后的更改；`settings/account` 文档中遗留的分节被忽略。对话自身的模型选择仍随其会话日志同步，因此被选到仅桌面端可用路由的对话，在该桌面端离线时仍会在无法运行它的 Host 上切换。每条消息的 Steer 或 Queue 随转发的消息传递，因此由发送设备的忙碌 Enter 设置决定。连接器不同步；这仍是一个单独的决定。

## 验证

`pnpm run typecheck`；`settings.spec.ts`、`settings-sync.spec.ts` 和 `session-models.host.spec.ts`。
