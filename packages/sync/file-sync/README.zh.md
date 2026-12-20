---
description: "文件同步的 Service Definition（`ctx.fileSync`）：在同一账户的每台设备上点对点保持文件夹一致。"
kind: "package-reference"
---

# @aeven/file-sync

[English](README.md) | 中文

## 概述

`ctx.fileSync` Service Definition。Consumer 以随机 id 与账户的对等设备共享文件夹，或通过文件夹的 `peers` 只与其中部分设备共享（`share`、`unshare`），列出这些设备（`setPeers`，每台设备的 `peerId`），询问其中某台设备或某个文件夹同步到的任一设备当前是否已连接（`connected`、`reachable`），并读取每个文件夹的状态和大小（`status`）；`file-sync/folder` 通知监听者某个文件夹的状态已变化。提供方负责传输及其进程，Consumer 决定哪些文件夹同步以及它们放在哪里。设计见[工作区文件同步 Agent Note](../../../.agents/notes/proposed/architecture/2026-11-03-workspace-file-sync.zh.md)。

`folderSettled(status)` 说明文件夹是否已持有对等设备宣布的全部内容（本设备无法存储的文件除外），`missingFiles(status)` 计算尚未到达的文件数；每个 Consumer 都使用这两个函数，而不自行比较计数。

Consumer 还可以立即扫描路径（`scan`）、把一个缺失的文件移到下载队列最前面（`prioritize`），以及列出并解决两台设备改得不同的文件（`conflicts`、`resolveConflict`）。以 `derived` 共享的文件夹只存放 Host 可重新生成的文件，因此较新的更改生效，不保留冲突副本。在每台设备上都以 `exact` 共享的文件夹会携带其中的所有文件，包括用户忽略规则指明的文件。文件夹状态把本设备无法存储的文件（例如文件系统拒绝的名称）计为 `failedFiles`。把工作交给另一台设备的 Consumer 可以查找某个路径所在的共享文件夹（`folderAt`），描述本设备留下的文件夹状态（`mark`，一个普通 JSON 值，列出已更改的文件及其版本），并在另一台设备上询问它是否已持有该状态（`holds`）。

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="model-experience"></a>
## 模型体验

无，因为文件同步在设备之间移动文件，不向模型请求添加任何内容。

#### KV Cache 影响

无。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **与分组共享** — 文件同步的限制统一列在[分组 README](../README.zh.md#known-limitations-and-deferred-work)中。

<a id="dev-note"></a>

<a id="开发备注"></a>

### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>

**运行时 invariant：** 不发布 runtime invariant companion，因为 Service Definition 只声明能力接口，监听者可比较的每个值都由提供方拥有。
