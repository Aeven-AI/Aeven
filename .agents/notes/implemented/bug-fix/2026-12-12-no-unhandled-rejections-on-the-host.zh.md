# Agent Note：Host 上的后台工作结束时不留下未处理的拒绝

Status: implemented

[English](2026-12-12-no-unhandled-rejections-on-the-host.md) | 中文

## 问题

托管 Host 安装了 `installFailLoud`，其 `unhandledRejection` 处理器会让进程退出，因此一个无人处理的被拒 promise 就会让所有账户失去 Host（[事故复盘 0005](../../../../docs/postmortem/0005-shared-project-folder-stopped-the-web-host.zh.md)）。对 Host 端"发出即不管"调用的审查发现了九处，其被调方会因单个账户的磁盘、文件或 Syncthing 故障而拒绝：personalization 打开文档、删除已清除账户的文件夹、Grok 登录后读取已存状态、个人画像的失败记录、远端变更时更新 file-sync 对等方、git-sync 副本超时、Syncthing 重新应用忽略规则、会话日志合并巡检，以及 artifacts 后台扫描。Cordis 的 `emit` 会丢弃异步监听器的返回值，因此同一规则也适用于已发出事件的监听器。

## 决定

每一处都在丢弃 promise 的操作处以记录失败的处理器结束，并保留失败后的行为：下一个间隔、变更或启动会再试。personalization 会关闭无法保存偏好的文档，并在下次调用时重新打开。无法删除的已清除账户文件夹不妨碍其他已清除账户被删除。已存状态无法读取的 Grok 登录会报告 `error`，而不是让 `status()` 拒绝。

## 考虑过的替代方案

**不再因未处理的拒绝而退出。** 这会掩盖今后所有此类拒绝，包括留下半写状态的那些。退出保留；每个被丢弃的 promise 都以处理器结尾。

## 影响

每一处都有一个驱动其失败路径的测试；在修改前的代码上，vitest 会报告未处理的拒绝并让运行失败。
