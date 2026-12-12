# Agent Note：单个账户的数据不能让 Host 停止，共享项目让每位成员的对话互不干扰

Status: implemented

[English](2026-12-12-one-account-cannot-stop-the-host.md) | 中文

## 问题

托管 Host 用普通的 `boot()` 启动所有插件，因此任何一个插件启动失败都会让所有账户失去 Host（[事故复盘 0005](../../../../docs/postmortem/0005-shared-project-folder-stopped-the-web-host.zh.md)）。那次中断后的审查又发现了更多“写入成功、之后启动或读取却拒绝”的情况，以及在服务许多账户的 Host 上一个账户的数据影响另一个账户状态的地方：

- [`storage-domain`](../../../../packages/storage/storage-domain/src/domain.ts) 打开时校验每条已存记录，只要有一条坏记录就拒绝整个领域，但它却接受写入同样的记录。
- workspace 注册表保存其他设备同步来的 workspace 时，既不检查字段也不检查所有者。它写入新条目时没有创建所用的挂起标记，并会把一个会话放入两个 workspace。`create` 恢复已归入 workspace 的会话时会再放一次。
- [`sync-yjs`](../../../../packages/sync/sync-yjs/src/index.ts) 在某个账户的 `sync.db` 损坏时启动即抛错。[`automations`](../../../../packages/core/automations/src/sync.ts) 遇到一条无法读取的运行请求或结果就抛错。
- 在共享项目的文件夹中，监狱按对话当前轮次的发起者而非调用者来接纳终端，并把每位成员的 `HOME` 放在同一个共享文件夹中。
- 删除一位成员的 workspace 会为所有成员归档该项目的对话，因为每个 Host 只有一个归档集合。`rebuildEntities` 会替换所有实体对象，因此仍持有旧对象的调用者写入表格，而 `list()` 与 `delete` 读到的却是更旧的会话列表。
- 项目对话被放入第一位成员关联的 workspace，而不是创建者的。成员 fork 另一位成员的项目对话，结果成了创建者的私人对话。成员在这类对话中读取自己的记忆时会抛出“workspace belongs to another account”。

## 决定

- 存储层以 `invalid-record` 拒绝下次打开会拒绝的写入，因此能打开的领域会一直能打开。
- 注册表只把同步来的 workspace 记为列出它的文档所属账户，跳过字段无法读取的条目，在创建标记之后写入每个新条目，并拒绝为已归入的会话再分配第二个 workspace（`WorkspaceSessionHeldError`）。`rebuildEntities` 保留并刷新仍在列表中的 workspace 对象。
- 注册表在应用账户同步的归档与回收站标记失败、或关闭其文档失败时记录日志，而不是留下未处理的拒绝——托管 Host 的 fail-loud 处理器会因此退出。
- `sync-yjs` 记录无法打开的存储并照常启动其他账户。`automations` 记录并跳过不符合其 schema 的条目。
- `SandboxPolicy.account` 为终端指明调用者，共享项目的文件夹以监狱自己的 `/tmp` 作为 `HOME`。
- 只要本机另一个 workspace 仍关联该项目，`delete` 就不归档项目对话。会话同步优先把项目对话放入其创建者关联的 workspace。项目对话的 fork 属于调用者，放在调用者自己关联的 workspace 中。`memoryWorkspaceOf` 把成员自己的记忆限定在该成员关联的 workspace。

## 考虑过的替代方案

**像桌面端一样用 `bootTolerant` 启动托管 Host。** 一个账户的失败不再让其他账户停止，但启动失败的插件会让它的服务对所有账户悄然缺失。让每个失败只停留在所属账户内，所有服务都会保持运行，并记录被跳过的内容。

**存储打开时跳过无法读取的记录。** 这会隐藏该记录及其列出的每个会话。拒绝写入则让启动规则与写入规则保持一致。

## 影响

每项修改都有一个在修改前的代码上会失败的测试：存储层 `domain.spec.ts`、workspace `sync.spec.ts`（本设备无法信任的同步 workspace、中途停止的创建、会话唯一的 workspace、不被归档的项目对话）、sync-yjs 的 `provider.spec.ts`、automations 的 `definitions-sync.spec.ts`、监狱的 `usage.spec.ts` 与 `git-env.spec.ts`、session-sync `project.spec.ts`、session-controller `commands-create-fork.host.spec.ts`，以及 memory-memos `workspace-identity.spec.ts`。
