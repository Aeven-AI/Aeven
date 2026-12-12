# 事后复盘 0005：共享项目文件夹让 Web Host 无法启动

[English](0005-shared-project-folder-stopped-the-web-host.md) | 中文

Status: resolved

## 执行摘要

2026-12-12，chat.aeven.io 上的 Web Host 对所有账户中断了约四分钟。一个账户接受了“一起工作”邀请，这把它的工作区绑定到 Host 上共享项目唯一的文件夹，而邀请方账户的工作区已经指向该文件夹。运行中的 Host 允许这样做，因为其写入路径只在同一账户内拒绝重复目录。启动检查却拒绝任何被两个工作区指向的目录，因此下一次重启（一次例行部署）在启动时抛出异常，systemd 每八秒重启一次。没有测试在两个账户共享文件夹后重启注册表，部署也没有任何步骤能在所有账户失去 Host 之前暴露这个失败。现在目录唯一性是一条按账户建键的规则，由启动检查、重新收纳和不变式伴生插件共用，并有一个测试在两个共享文件夹的账户每做一种写入后都重启注册表。

## 概述

工作区记录在 `path` 中指明一个目录。工作区注册表有两处判断记录集合是否一致：写入操作（`bind`、`create`、`createHidden`、`createVirtual`）拒绝同一账户另一个工作区已经指向的目录；`validateStoredState` 在每次启动时检查整张表，任何被指向两次的目录都会抛出异常。在共享项目出现之前，只有一个账户的工作区能指向该账户文件夹中的目录，所以两条规则实际上一致。

Web Host 上的“一起工作”把项目每个成员的工作区都绑定到 `<managedRoot>/.projects/<projectId>`。第二个成员的绑定通过了按账户的检查并被写入。从那时起，表中保存的状态会被下一次启动拒绝。

## 影响

- UTC 14:29:02 至 14:32:48：Web Host 启动失败，每八秒重启一次；chat.aeven.io 对所有账户都无法访问。没有数据丢失；存储的记录是有效的。
- `reconcileMembership` 中同样只按路径建键，意味着重启后共享文件夹中只有一个成员的会话能被重新收纳到其工作区；另一个成员未归档的会话会一直未归档。

另外，Web Host 最近二十次重启中有三次用了 30 秒而不是约一秒，因为强制退出在等待一个处于原生调用中的工作线程；部署时这表现为停机。

## 时间线

- 2026-12-12 早些时候，一个成员接受了某工作区的“一起工作”邀请；Host 运行时，该成员的工作区被绑定到项目的文件夹。
- 14:28:58：一次部署重启了 Host。启动抛出 `workspace domain is inconsistent: path '…/.projects/…' is claimed by both workspace '…' and workspace '…'`，进程以 1 退出。
- 14:29 至 14:32：systemd 每八秒重启一次 Host；每次启动都以同样方式失败。
- 14:32:47：部署了按账户检查的构建；Host 启动后一直运行。

## 根本原因

同一不变式的两处检查被分开编写并产生了分歧：写入路径按账户和路径判断目录唯一性，启动检查只按路径。只有当写入能产生的每个状态都能通过启动检查时，状态才是安全的；没有任何东西比较这两者，监视写入的不变式伴生插件也根本不检查目录。

注册表测试只在单账户写入后重启。覆盖“一起工作”的 project-offer 测试使用替身工作区注册表，所以真实注册表从未见过两个账户共用一个文件夹。部署直接重启生产环境，因此在新状态上的第一次启动就发生在生产环境。

## 新增防护

- [`directoryClaim`](../../packages/workspace/workspace/src/spec.ts) 是目录唯一性的唯一键；`validateStoredState`、`reconcileMembership` 和[不变式伴生插件](../../packages/workspace/workspace/src/invariant.ts)都使用它，伴生插件现在会让下一次启动将拒绝的已提交写入失败。
- [`sync.spec.ts`](../../packages/workspace/workspace/tests/sync.spec.ts) 在两个共享文件夹的账户每做一种写入后都重启注册表，并检查重启后每个账户的会话都被重新收纳到自己的工作区。只按路径的规则两项都会失败。
- [`exitNow`](../../apps/cli/src/process-shutdown.ts) 用看门狗为强制退出设定时限，[`forced-exit.spec.ts`](../../apps/cli/tests/forced-exit.spec.ts) 证明工作线程处于原生调用中的进程会在宽限期内结束。监狱的 [systemd drop-in](../../packages/sandbox/sandbox-jail/host/systemd-dropin.conf) 设置 `KillMode=mixed`，使辅助进程不会在停止期间被杀死又被重启。
- 后续审查关闭了单个账户的数据让 Host 停止的其他途径：存储层拒绝下次打开会拒绝的写入；同步、自动化和工作区注册表跳过单个账户无法读取的数据而不再抛错；注册表在后台应用同步标记时，写入失败会被记录，而不会留下托管 Host 会因之退出的未处理拒绝（[Agent Note](../../.agents/notes/implemented/bug-fix/2026-12-12-one-account-cannot-stop-the-host.zh.md)）。
- [Agent Note](../../.agents/notes/implemented/bug-fix/2026-12-12-directory-claims-per-account-and-bounded-exit.zh.md) 记录了这些决定。

## 教训

- 对持久数据的启动检查是写入规则的第二份实现；它必须与写入共用代码，并且必须有测试在每种写入后重启。
- 让多个账户共享持久状态的功能，需要用真实注册表和两个账户来测试，而不是用无法保存共享状态的替身。
- 在服务所有账户的 Host 上，任何启动失败都是所有账户的中断；部署必须重启到测试已经从中启动过的状态上。
- 在该 Host 上，未处理的拒绝同样会让进程退出，因此每个被丢弃的 promise 都必须以处理器结尾。
