# Agent Note：后台命令生成的文件没有可供其他设备使用的副本

Status: implemented

[English](2026-12-05-file-made-by-background-command-had-no-copy.md) | 中文

## 问题

2026-12-05，所有者在 chat.aeven.io 的 Created 页面打开一部 720p 影片，无法打开；同一对话的 1080p 影片可以打开。两者都位于某个仓库工作区中被 git 忽略的 `tmp/` 文件夹，文件夹同步与 Git 同步都不会携带它。1080p 文件由一次前台 `bash` 调用重命名，其结果在 `producedFiles` 中记录了它及其存储副本（`copyOutputFiles`）。720p 文件由一次带 `run_in_background: true` 的 `bash` 调用编码。后台命令立即返回其作业 id，不记录任何生成文件，因此这部影片仅因结尾回复提到其路径而被列出，没有副本；云端依据桌面对现有文件的记录列出它，却没有可打开的内容。

同一天，所有者要求审查 `DROPPED_CONFIG_KEYS` 中记录为未经审查的设置。

## 决定

- **持有所列文件的设备存储日志缺少的副本。** 设置 `copyMaxBytes` 后，`@aeven/host-artifacts` 会复制每个位于本设备、不是页面、位于账户的 Aeven 文件夹之外且其当前版本没有存储副本的所列文件，并追加一条记录该文件 `path` 与 `version` 的 `tool/result-file` 事件。收集器把该副本附加到该路径的产物上。会话同步会发布事件引用的每个附件 id，因此副本会到达云端，云端把该文件列为缺失并以副本代替它。该规则涵盖文件在没有副本的情况下被列出的每种方式：后台或已分离的命令、提到文件的回复，以及不记录副本的工具。
- **云端最后写入的对话会为此更改而被认领。** 所报告影片的对话在桌面上是一个副本会话：从 web 发送的一条消息把它移到了云端，而云端从未持有该文件。在 Host 上运行的对话自行记录其副本。其他任何已存储的对话都通过 `sessionController.changeLog` 更改，即重命名所走的路径：它为本设备认领该对话、恢复其 Session，并在其他设备正在运行某一轮时报告，之后的扫描会重试。一次扫描最多更改 `copySessionsPerScan` 个对话，因此对许多带有未复制文件的对话进行首次扫描时，既不会一次恢复全部，也不会在一轮中移动全部。
- **`ToolResultFileEventData.callId` 变为可选，并新增 `path` 与 `version`。** 回复提到的文件的副本不属于任何单个调用。把该事件与调用配对的读取方比较 id，并忽略没有 id 的事件。
- **不带 `copy=` 的地址会打开之后存储的副本。** 当产物链接未指明副本时，客户端从其保留的列表中读取副本。
- **丢弃键检查遵循 bundle 栈。** 覆盖行只与在 `PROFILE_TEMPLATES` 的某个 profile 中位于其下方的 bundle 的行比较，或与 web profile 之上某个应用补丁文件下方的行比较。这移除了十个从未被丢弃的已记录键：`sdk-minimal` 不位于任何其他 bundle 之下。
- **其余的键已审查。** web-app 重述 `system-prompt.persona`，桌面重述 `identity-user-aeven.brandUrl`。托管的 `memory-memos` 预热键、托管的 `api-workspace-files.historyDir`、托管的 `sandbox-policy.protectedRoots` 以及桌面的 `connection.trustedHosts` 是有意为之，并附有原因。

## 考虑过的替代方案

- **在后台作业结束时记录生成文件。** 它只涵盖一种来源，仅由回复提到的文件以及变更之前生成的文件仍然没有副本。
- **只在本设备写入的对话中复制。** 第一个版本这样做，跳过了所报告的对话，因为它最后由云端写入。
- **在设备的现有文件记录中携带副本。** 它不需要认领，但会话同步只发布事件引用的附件，附件路由也只提供这些附件，因此两者都需要第二条路径。
- **新的会话事件。** `tool/result-file` 已为每个构建所知，被附件路由引用，并被实时列表跟随。

## 影响

base 设为 Host 自身存储的 `sandbox-policy.protectedRoots` 在 web、桌面和托管组合中从未生效。在 web 和桌面上它保持关闭，并记录为尚未决定：设置这些根目录后，macOS 上每个完全访问的命令都会在 Seatbelt 内运行，这会阻止自行启动沙箱的命令。云端不保留文件的早期版本，因为 `historyDir` 会是位于每个账户磁盘配额之外的一个文件夹。

副本在文件被列出时获取；命令仍在写入的文件会在其版本变化且对话列表再次派生后再次复制。

## 验证

`packages/host/artifacts/tests/copies.spec.ts` 重放所报告的情形：仅由回复提到的后台命令影片在持有它的设备上获得一个副本，没有该文件的设备以该副本列出它，变化的文件会再次复制，并且不会为页面、超大文件、Aeven 文件夹中的文件、或在关闭副本功能时存储副本；副本会话在没有其他设备运行其某一轮时被认领，并且一次扫描更改的对话不超过其上限。`scripts/verify-cordis-config.spec.ts` 涵盖栈规则。
