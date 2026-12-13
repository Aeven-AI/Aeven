# Agent Note：计算机使用会暂缓发往用户正在使用的应用的输入

Status: implemented

[English](2026-12-13-computer-use-holds-input-in-the-front-app.md) | 中文

## 问题

用户正在使用电脑时，提供者只暂缓前台驱动调用。发往用户前台应用的后台 `type_text`、`set_value` 或点击会立即执行，其按键可能落在用户输入的中途。`set_value` 会替换输入框的全部文本，而技能从未提醒保留用户在其中写下的草稿。桌面运行时自带 Cua Driver 0.45.2；0.73.7 新增了元素操作的过期树拒绝、有上限的 macOS 截屏授权读取（避免 `get_window_state` 挂起）、更小的截图选项，以及 `agent_display`：一个让模型在用户屏幕之外工作的 macOS 虚拟显示器。Claude 桌面应用（6.28899.6）会暂停发往用户前台应用的后台操作，直到用户停止输入；未明确要求覆盖时，也不会在已有文本上输入。

## 决定

桌面运行时固定使用 Cua Driver 0.73.7。暂缓设置更名为 `holdWhileActiveMs` 和 `holdWaitMs`，因为它们已不止涵盖前台调用。发往前台应用的后台输入调用（`click`、`double_click`、`right_click`、`drag`、`scroll`、`type_text`、`press_key`、`hotkey`、`set_value`、`invoke_menu`，或含其中之一的 `run_steps`）在用户活跃时等待，最长 `holdWaitMs`，随后执行：从不被拒绝。前台应用在 macOS 上来自 `lsappinfo`，在 Windows 上来自前台窗口所属进程，由一个常驻 PowerShell 辅助进程读取，它同时回答空闲时间读取，因此两项读取都不会每次启动进程或编译 C#。未指定 `pid` 或 `app` 的调用视为作用于上一次驱动调用指定的应用，因为它的元素令牌来自那次读取。Linux 不暂缓输入调用。

默认允许列表加入 `agent_display`。技能告诉模型：保留 `set_value` 会替换掉的草稿；输入文本后读回；用 `max_dimension` 限制截图尺寸，并通过 `zoom` 读取小字；在 macOS 上把耗时或需要前台的工作移到虚拟显示器上。

## 考虑过的替代方案

**向驱动询问前台应用。** `list_apps` 会报告活跃应用，但在暂缓逻辑内部调用它会给每次输入调用增加一次 MCP 往返和一次应用枚举。

**用户持续输入时拒绝输入调用。** 用户要求计算机使用不带拒绝措辞；等待结束后照常执行，任务得以继续。

**Claude 的硬性限制：不在终端中输入、链接只经浏览器打开、密码管理器和系统设置的安全面板不可操作。** 每一项都会在模型指令中加入拒绝措辞，而 Aeven 的提示词不含这类措辞。

## 影响

在 macOS 上，每次后台输入调用需运行两次 `lsappinfo`（约 15 毫秒）；目标在前台时，暂缓期间每 250 毫秒读取一次空闲时间。`holdWaitMs` 结束后，被暂缓的输入调用可能在用户仍在输入时执行。Windows 辅助进程在提供者的整个生命周期内作为 PowerShell 子进程存在。新的 0.73 驱动拒绝连接旧的守护进程，嵌入模式通过每次运行的私有套接字避开这一点；独立安装的 CuaDriver.app 需要整体更新。
