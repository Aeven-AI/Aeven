# Agent Note：目录认领按账户区分，强制退出有时限

Status: implemented

[English](2026-12-12-directory-claims-per-account-and-bounded-exit.md) | 中文

## 问题

Web Host 崩溃循环了约四分钟（[事后复盘 0005](../../../../docs/postmortem/0005-shared-project-folder-stopped-the-web-host.zh.md)）。接受“一起工作”邀请时，新成员的工作区被绑定到共享项目唯一的文件夹，而所有者的工作区已经指向该文件夹。[`WorkspaceRegistry.bind`](../../../../packages/workspace/workspace/src/index.ts) 只在同一账户内拒绝重复目录，但启动检查 `validateStoredState` 拒绝任何账户的两个工作区指向同一目录，因此下一次启动抛出异常，所有账户都失去了 Host。同样只按路径建键的 `reconcileMembership` 对每个目录最多只为一个账户重新收纳会话。

部署时部分重启还有约 30 秒停机。systemd 把 SIGTERM 发给整个控制组，执行器辅助进程和监狱的辅助进程先结束，Host 又重新启动它们。Host 在 5 秒宽限期后的强制退出随后卡在 `process.exit` 里：它会等待每个工作线程结束，而正在执行原生调用的工作线程要等该调用返回才会结束。systemd 在 30 秒停止超时后杀死了该 unit。

## 决定

- [`directoryClaim(owner, path)`](../../../../packages/workspace/workspace/src/spec.ts) 是目录唯一性的唯一键。`validateStoredState`、`reconcileMembership` 和[不变式伴生插件](../../../../packages/workspace/workspace/src/invariant.ts)都通过它建键，`bind`、`create` 和 `resolveByPath` 本来就同时比较所有者和路径。伴生插件现在会让一条已提交的文件夹记录失败，只要同一账户的另一个工作区已认领其目录，这正是会让下一次启动失败的条件。
- [`exitNow`](../../../../apps/cli/src/process-shutdown.ts) 在 `process.exit` 之前启动一个分离的看门狗：若进程在 `FORCED_EXIT_GRACE_MS` 之后仍存在，看门狗发送 SIGKILL。父进程一消失看门狗就结束，因此它绝不会向被复用的 pid 发信号；Windows 不会为孤儿进程重设父进程，所以在那里退出时不启动看门狗。强制退出路径现在会记录其原因。
- 监狱的 [systemd drop-in](../../../../packages/sandbox/sandbox-jail/host/systemd-dropin.conf) 设置 `KillMode=mixed`：SIGTERM 只发给 Host，由它释放辅助进程和监狱中的命令；systemd 再向剩余进程发送 SIGKILL。

## 考虑过的替代方案

**在工作区表不一致时仍启动 Host，并跳过有问题的记录。** 一个账户的坏记录不再拖垮其他账户，但被跳过的记录会把一个工作区及其会话从所有列表中悄悄移除，这违反仓库的明确报错规则。让写入规则和启动规则保持一致，并用一个在每种写入后都重启的测试守住它，就消除了让表变坏的分歧。

**直接用 SIGKILL 强制退出。** 它能立即结束进程，但每次强制退出都会报告信号 9 而不是所请求的退出码，包括终端里的第二次 Ctrl+C。

## 影响

- [`sync.spec.ts`](../../../../packages/workspace/workspace/tests/sync.spec.ts) 在两个共享文件夹的账户每做一种写入后都重启注册表；旧的只按路径的规则在第一次写入时就会失败。
- [`forced-exit.spec.ts`](../../../../apps/cli/tests/forced-exit.spec.ts) 在宽限期内结束一个工作线程正处于原生调用中的进程；仅靠 `process.exit` 会一直等到调用返回。
- 生产 unit 需要 drop-in 中的 `KillMode=mixed`；本仓库中的 drop-in 是它的记录。
