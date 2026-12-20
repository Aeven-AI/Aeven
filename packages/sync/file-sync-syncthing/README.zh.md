---
description: "文件同步的 Syncthing Service Provider：一个受监管的 Syncthing 进程，通过其回环 REST API 配置。"
kind: "package-reference"
---

# @aeven/file-sync-syncthing

[English](README.md) | 中文

## 概述

`ctx.fileSync` 的提供方。它通过 subprocess 能力在每个 Host 上运行一个 Syncthing 进程，主目录位于 `$AVN_HOME/file-sync/syncthing`，REST 监听在一个空闲的回环端口上，并使用随机 API 密钥；使用报告、崩溃报告和自动升级均关闭，进程以低优先级运行。每个共享文件夹都是收发文件夹，与本设备及其账户列出的对等设备（或其 `peers` 指定的部分设备）共享，使用分级版本保留、配置的忽略规则（默认包括 `.git`、依赖目录、`target`、`.next` 与 `.turbo` 构建目录、`.cache`、`.npm` 与 `.local` 缓存，以及 Host 存放文件夹工作区副本的 `.aeven-projects`；`dist` 与 `build` 会同步，因此无法运行该项目的设备仍能显示应用最近一次的构建），另外还有 `.aeven-cli`，即托管智能体 CLI 的主目录及其登录信息和会话，无论配置的规则如何，任何文件夹都不会同步它、一秒的监视器延迟、没有拉取延迟，并按从新到旧的顺序拉取，使对话刚写入的文件先于仍在下载的旧积压到达。启动时会移除先前运行配置、但当前没有任何账户列出的设备，因此在 Host 停止期间被移出账户的设备不会再次被信任。先前运行配置的文件夹在启动时暂停，直到其 Consumer 再次共享它，因为 Syncthing 会忘记被移除文件夹的文件版本，并把其间任一侧更改过的每个文件变成冲突副本；只有已取消共享或目录已不存在的文件夹才会被移除。意外退出的进程会按退避策略重启。Syncthing 拒绝的暂停、对等设备列表、共享或取消共享仍保持为期望状态：下一次配置写入，或失败后 `restartMs` 的一次写入，会重新应用每个对等设备和文件夹，再次请求的相同更改也不会被当作已应用而跳过。多个文件夹或设备的更改合为一次配置写入，已符合期望的文件夹、设备或忽略列表不会再次写入；不监视自身文件的文件夹先于监视自身文件的文件夹写入。账户的同步连接恢复时，该账户中没有文件连接的设备会立即被拨号，并重新查询其地址；Syncthing 自身在查询失败一分钟后才会再次查询。配置：`binary`、`home`、`listenAddresses`、`discoveryServers`、`localDiscovery`、`relays`、`watcherDelayS`、`pullerDelayS`、`rescanIntervalS`、`unwatchedRescanIntervalS`、`versionRetentionDays`、`ignorePerms`（不同步权限位，使对等设备的文件夹模式无法收窄本 Host 的 ACL；托管 bundle 会设置它）、`ignores` 以及进程预算。

该提供方不运行 Syncthing 就从其密钥读取本设备的对等 id，并且只在某个账户有对等设备和可共享的文件夹时才启动 Syncthing，因此单设备账户从不运行它。冲突是 Syncthing 放在文件旁边的 `<name>.sync-conflict-<date>-<time>-<device><ext>` 副本；保留另一个版本会把副本移到文件上。以 `derived` 共享的文件夹配置为 `maxConflicts: 0`，因此较新的更改取代另一个，共享它时会移除其中已有的冲突副本。以 `exact` 共享的文件夹使用空的忽略列表。其 Consumer 在每次更改后扫描它，因此不监视。一个共享文件夹位于另一个之内时，只有外层文件夹监视文件，它报告的内层文件夹中的每项更改都会在内层按名称扫描：在 macOS 上，内层的监视一旦结束，Syncthing 2 便不再察觉两者中的更改，也不报错。出于同样的原因，位于外层所忽略目录中的文件夹在 macOS 上不监视，而是每 `unwatchedRescanIntervalS` 扫描一次。外层已暂停或已取消共享的文件夹自行监视文件。在 macOS 上，早期版本留下的两者都监视的配置会在启动时更正，Syncthing 随之重启一次。列出冲突时读取文件夹的目录树，但跳过 Syncthing 的 `.stversions` 和 `.stfolder` 以及纯名称忽略规则指明的目录（存在否定规则时不跳过任何目录）；无法读取的目录会让列出失败，而不是报告没有冲突。文件夹摘要中的 `pullErrors` 成为 `failedFiles`。`connected` 和 `reachable` 读取 `/rest/system/connections`，进程未运行时回答 false；`reachable` 把文件云算作文件夹的设备之一。`mark` 先扫描指定的路径，再列出 Syncthing 的 `LocalIndexUpdated` 事件自给定时间起报告的文件及其版本计数器；不列出每台设备的 Syncthing 在内层共享文件夹中各自创建的 `.stignore` 和 `.stfolder`。更改的文件超过 `markFiles` 个，或者只保留最近 1,000 个更改事件的 Syncthing 已无法列出自该时间起的每项更改时，它只写明本设备在该文件夹中的序列号，`holds` 随后等待该序列号到达且下载队列清空。当两台设备同时更改或删除了标记中的某个文件，而 Syncthing 保留了另一项更改时，标记中的版本永远不会到达；一旦本设备已得知标记之前的全部更改，并拥有该文件夹商定的版本，`holds` 就把该文件算作已持有。对本设备从未有过的文件，Syncthing 不记录其删除，因此在文件夹中已删除且在本设备上不存在的文件也算作已持有。在 Syncthing 的事件持续到达期间，缺失的文件和已连接设备的列表会在下一个相关事件时再次查询，没有事件时则在一秒后再次查询；在标记算作已持有之前，其中的每个文件都会再读取一次。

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

**运行时 invariant：** 不发布 runtime invariant companion，因为 Syncthing 自身的配置是提供方所写文件夹和设备的唯一副本。
