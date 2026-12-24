---
description: "Host 与 Client 工作区控制：修改工作区导航并跟随其完整投影。"
kind: "package-reference"
---
# Workspace Controller

[English](README.md) | 中文

## 概述

`@aeven/api-workspace-controller` 拥有 Host 的 `ctx.workspaceController` 服务和生成的 Client `ctx.remote.workspace` namespace。它的 Remote 方法负责创建、重命名、移除、重排、移入回收站和恢复 Workspace，在 Workspace 内重排 Session，从 Workspace 导航中归档 Session，以及跟随完整的 Workspace 投影。当 Client 必须修改或跟随 Workspace 导航时，请通过 API Gateway 使用它。本包同时拥有 `ctx.directoryPickerController` 与生成的 `ctx.remote.directoryPicker` namespace，因为它承载的选目录 seam 是抽象的，自身从不作为 Loader entry。

每个投影出的 Workspace 都带有 `files`：文件同步消费方向注册表上报的、该 Workspace 在本 Host 上的文件状态，包含进度比例和失败原因；文件已在本机且是最新时为 `null`。状态变化会在 follow 流上再次发布该 Workspace。`getFiles` 把用户获取某个 Workspace 文件的请求（例如同意安装 Git）交给注册表。当 Host 的 `aevenFolder` 服务管理存储时，`filesSettings` 报告 `storage`；`storage` 列出调用者账户的可删除文件夹和废纸篓，`changeStorage` 把文件夹移到废纸篓、恢复或删除废纸篓中的文件夹，或清倒废纸篓，并跳过已不再列出的 id。

内置的“对话”Workspace 还会列出与隐藏 Workspace 关联的每个共享项目的对话，因此单独共享的对话对每个成员都显示在“对话”下，而不是自己的 Workspace 下；这种隐藏 Workspace 的变化会重新发布内置 Workspace。

`conflicts` 和 `resolveConflict` 列出 Workspace 中有两个版本的文件（小型文本文件附带两个版本的文本），并保留其中一个版本。每个冲突都指明另一个版本的文件（`copy`），`resolveConflict` 接受这个名称，因为在三台设备上更改过的文件对每台其他设备各有一个冲突。

## 目录

- [使用本包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Host 控制器会串行执行正确性取决于当前 registry 状态的变更，并为预期失败抛出带稳定 `workspace/*` 或 `directory-picker/*` 码的 `RemoteError`。它的 `follow()` 流会同步订阅持久 Workspace 变更，先发出一份完整 baseline，再按顺序发出 `upsert`、`remove`、`order`、`archived` 和 `trashed` 增量；每个投影出的 Workspace 都带有 `trashedAt`，baseline 与 `trashed` 增量列出调用方回收站中的 Session。一元 Remote `list` 应答同一份完整投影；Client 启动时读取它，并在首个 follow baseline 到达前显示它，因此 Workspace 列表不必等待流载体；baseline 到达后它会被忽略。重连会以替换 baseline 开始新一代，因此消费方不依赖收到断线期间的每个增量。隐藏的 Workspace（`Workspace.hidden`）在读者登记其目录之前不出现在任何 baseline、增量或文件设置列表中；之后它以一个 `upsert` 加一个 `order` 到达。每个投影的工作区只列出调用者可访问的会话（`IdentityUsers.mayReach`）。链接到共享项目（`workspace/shared-project`）的工作区还会列出本 Host 上其他成员链接的工作区所持有的该项目会话，因此每个成员都在自己的工作区中看到项目的共享对话；一个链接工作区的变化会重新发布其他链接工作区。每个投影的工作区还带有 `shared`，在它链接到共享项目时为 true。

Client 入口提供 `ClientWorkspaceModel` 和 `createWorkspaceStateStream()`。该模型拥有 Workspace 行、registry 顺序、已归档 Session id、一元变更回声，以及流与一元调用的竞态处理。较新的 Host 行按 `updatedAt` 获胜；已提交的流顺序优先于较旧的一元响应；已经移除的 Workspace id 不会被延迟数据复活。该包公开与框架无关的快照和订阅，把导航策略与 React hook 留给 UI owner。

-----

<a id="model-experience"></a>
## 模型体验

无，因为 Workspace 组织属于浏览器与 Host 控制状态，并且不注册提示词、工具或会话事件。

#### KV Cache 影响

无直接影响；Workspace 变更不会改变模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- `follow()` 在重连后替换完整投影，不提供持久 cursor 或增量追赶协议。
- 进程本地删除标记只会在 Client 模型生命周期内阻止延迟数据复活已移除的 Workspace。


<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布伴生入口。Workspace Registry 负责持久化，每次流生成都是完整投影。
