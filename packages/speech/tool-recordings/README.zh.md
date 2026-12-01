---
description: "面向模型的工具：列出、读取并重命名录音机保存的录音。"
kind: "package-reference"
---

# @aeven/tool-recordings

[English](README.md) | 中文

## 概述

这些工具让 agent 能处理录音机保存的会议，因此"根据今天上午的会议写笔记"这类请求无需复制粘贴：`recording_list` 找到录音，`recording_read` 返回带时间戳与说话人标签的转录，`recording_rename` 为它命名。它们读取账户自己的存储 `ctx.recordings`，并且只在该服务已编排、且会话所属账户至少有一条已保存录音时注册。

## 目录

- [使用本包](#use-this-package) - [理解实现](#understand-the-implementation) - [开发备注](#dev-note) - [模型体验](#model-experience) - [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在 agent 预设中按会话挂载它，宿主组合需提供 `ctx.recordings`：

```yaml
- id: tool-recordings
  name: '@aeven/tool-recordings'
```

宿主未编排 `recordings` 服务时（例如托管应用），该条目会加载但不注册任何工具。本包只为类型导入 `@aeven/recordings`，并把它声明为可选 peer，因此随预设发布但不含该存储的运行时（例如 Python 运行时）不会安装它。

-----

<a id="understand-the-implementation"></a>
## 理解实现

每一步之前，插件为会话所属账户调用 `recordings.has(owner)`——账户是已登录的所有者，未登录时为存储的 `localOwner`，与录音机保存时使用的键相同——并据此注册或移除这三个工具。`recording_list` 用 `query` 匹配标题与完整转录，返回每条录音的 id、带 UTC 偏移的本地开始时间、时长与开头内容。`recording_read` 每个短语写一行 `[mm:ss] 说话人: 文本`：`You` 是麦克风，`Speaker N` 是电脑音频中已标注的声音，`Others` 是未标注的电脑音频。`recording_rename` 拒绝未知 id 或空标题，并通过 `recordings.rename` 保存标题，该标题会同步到账户的各台设备。

-----

<a id="dev-note"></a>
## 开发备注

无。

-----

<a id="model-experience"></a>
## 模型体验

### `recording_list`、`recording_read` 与 `recording_rename` 工具

#### 模型看到什么

三个工具的描述与参数只在账户有已保存录音时进入请求。每次调用追加一条 `tool/call` 与一条 `tool/result`；读取的结果包含整份转录，超出内联上限时由部署的 spill 策略处理。

#### Token 影响

有录音的账户在每个请求上承担固定的 schema 成本，另加读取返回的转录，其长度随会议时长增长。

#### KV 缓存影响

工具集只在账户保存第一条录音或删除最后一条时变化一次，这会使下一个请求中工具 schema 之后的前缀失效；之后的调用追加在其后。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **只限已保存的录音** —— 录音在录音机于结束时保存后才对工具可见；进行中的会议不可读取，agent 也不能开始或停止录音机。
- **不能删除** —— agent 不能删除录音；用户在录音机的弹窗中删除。
- **无不变式伴生入口** —— 不发布不变式伴生入口，因为除了镜像 `recordings.has` 的注册之外，这些工具不持有状态，因此不存在可与之背离的独立观察。
