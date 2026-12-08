# Agent Note：被删除的对话带走其未发布的应用

Status: implemented

[English](2026-12-08-a-deleted-chat-takes-its-unpublished-app-with-it.md) | 中文

## Problem

删除对话时承诺与它有关的记录全部消失。对于做过应用的对话，有四样东西留了下来：

- `app-preview` 注册表中的站点记录及其在账户目录中的名称，后者永久计入账户的站点上限。
- 已发布的副本，继续在其公开地址应答。取消发布的路由通过对话找到页面，因此所有者无法再从应用中将其下线。
- 应用的云数据库，连同访客输入的内容。
- 账户 `chats` 文件夹中的应用文件夹，只少了日志记录为该对话创建的文件：依赖包、构建产物和命令写出的脚本都留着。

没有插件代表站点监听 `session-persistence/erased`，Aeven API 也没有放弃站点的调用。

## Decision

所有者决定：带有已发布应用的对话不被删除，并由应用在对话框中说明；该地址是公开的，有其他人在使用，因此下线是单独的一步。

- `avn-api-session-controller` 在删除前询问 `api-session/published-apps`，并以 `session/delete-unavailable`、原因 `published-app` 拒绝，同时给出地址。客户端的 `sessions.delete` 抛出带有 Host 错误的 `SessionDeleteError`；工作区浏览器显示对话框，指明该应用并告诉读者先取消发布。
- `avn-host-app-preview` 应答该事件，并在 `session-persistence/erased` 时移除对话的每个未发布站点：先是数据库，再通过新的 `DELETE /api/sites/:siteId` 移除其在账户目录中的行，然后是注册表记录以及为账户其他设备保留的内容。只有发起删除的设备调用 API；每台设备都忘记自己的记录。
- `avn-working-directory` 询问 `working-directory/erased-folders`，并移除每个位于 `chats` 内部、且被抹除的日志在其中产出过文件的文件夹。只有在没有其他对话为某文件夹建站时，`app-preview` 才给出该站点的文件夹。

## Alternatives considered

**把已发布的应用随对话一起删除。** 公开地址会因为整理对话列表而停止应答，访客的数据也随之消失。

**保留已发布的应用，只删除对话。** 站点、数据库和文件夹会留下，却没有可以管理它们的对话；取消发布、重命名和邀请的路由都通过对话找到站点。

**由 `app-preview` 自己移除文件夹。** 什么可以从 `chats` 中移除的规则，以及说明对话产出了什么的日志折叠，都属于工作目录服务。

## Consequences

- 此变更之前建立、其对话已被删除的站点会保留，直到手动移除。
- 当另一个对话为某文件夹建有站点时，该文件夹会保留，因此从第二个对话继续的应用不受第一个对话删除的影响；对话只预览过的文件夹同样保留。
- 无法连接账户目录时，站点记录保留并记录一条警告；不会重试。
- 删除对话框仍在询问 Host 之前要求确认，因此读者在确认之后才得知有已发布的应用。
