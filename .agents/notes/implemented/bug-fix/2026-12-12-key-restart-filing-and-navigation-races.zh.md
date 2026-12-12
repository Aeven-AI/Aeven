# Agent Note: 密钥重启、工作区归档与新建会话的选择按顺序生效

Status: implemented

[English](2026-12-12-key-restart-filing-and-navigation-races.md) | 中文

## Problem

一次带有隔离复现的源码审查发现了三个顺序缺陷和一条二次方路径：

- **密钥变更后的中继游标。** 账户密钥变更时，`AccountVault.restart` 重置已接收位置，存储丢弃其中继游标。同步工作线程仍在以旧密钥打开的一批帧随后会存储这些帧，并把游标设回旧位置（重置为 0 后又变回 713），因此下一次追赶会从新存储的帧之后开始。
- **失败时丢失待归档状态。** `WorkspaceRegistry.fileSession` 在附加会话之前就把它从待归档映射中移除，因此附加失败后该会话既未归档也不再待归档。
- **归档导入的历史。** 会话同步为每个导入的对话单独调用一次：一次成员扫描、一次校验，以及一次重新检查所有成员的工作区写入，开销与历史规模成二次方（5,000 个对话需要 1,250 万次成员检查）。
- **乱序的新建会话。** 两个新建会话请求以相反顺序返回时，较早的那个会被选中；删除或移入废纸篓当前打开的对话时，也可能在读者已打开另一个对话之后才开始替代对话。

## Decision

- [`AccountVault`](../../../../packages/sync/sync-yjs/src/vault.ts) 记录重启次数；若在工作线程打开帧期间发生了重启，`applyFrames` 不存储任何内容，也不移动游标。
- [`WorkspaceRegistry.fileSessions(requests)`](../../../../packages/workspace/workspace/src/index.ts) 取代 `fileSession`。它记录头信息，只读取一次每个工作区的成员，按目标工作区对会话分组，并用 [`WorkspaceEntity.attachSessions`](../../../../packages/workspace/workspace/src/entity.ts) 在一次写入中按给定顺序附加每组，因此最后给出的会话仍排在最前。会话只有在其工作区持有它之后才离开待归档映射；被工作区拒绝的会话会记录日志，其余会话照常加入。迟到归档的遍历在一次调用中归档所有待归档会话。
- [`SessionFiling`](../../../../packages/session/session-sync/src/mirror.ts) 声明 `fileSessions`，一次导入遍历在一个请求中归档所有未归档的对话。
- `ui-workspace` 的[导航服务](../../../../packages/client/ui-workspace/src/client/navigation.ts)记录新建会话请求的次数。只有在没有更晚的新建会话请求、且读者在此期间没有打开另一个会话时，新建的会话才会被选中；删除、移入废纸篓或将工作区移入废纸篓时，也只在同样条件下才开始替代对话。

## Alternatives considered

**在 `fileSessions` 旁保留 `fileSession`。** 两个入口会让待归档映射的规则保留两份；单个会话就是只有一个元素的请求。

**在 `WorkspaceEntity.mutate` 内增量地重新计算成员关系。** 写入按设计会根据目录重新检查每个成员；批处理保留这项检查，并让它每个工作区、每次遍历只运行一次。

**导航中只比较请求计数。** 这仍会让新建会话的结果替换读者在此期间从侧边栏打开的对话。

## Consequences

- 附加一批会话时发生存储故障，会让整批会话留待下一次遍历，而不只是失败的那个会话。
- 目标工作区拒绝的会话由工作区注册表在 Host 日志中报告，而不是由会话同步报告。
- 在该服务之外改变选择的导航，例如读者输入的地址，算作打开了另一个会话。
- 复现均为隔离的单元级运行；没有在两台设备上实际演练密钥变更。
