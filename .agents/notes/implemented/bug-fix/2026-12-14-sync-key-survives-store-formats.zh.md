# Agent Note：同步密钥跨存储格式保留，锁定账户的副本可以继续

Status: implemented

[English](2026-12-14-sync-key-survives-store-formats.md) | 中文

## Problem

只要 `user_version` 与 `SCHEMA_VERSION` 不同，`SyncStore` 就会删除并重建 `sync.db`。为存储更新大小而把版本从 2 提升到 3，因此删除了托管主机上每个账户的账户密钥。服务器密钥账户从中转服务器取回了密钥。通行密钥账户则一直停在 `starting`，直到通行密钥再次在本设备解锁。没有密钥时，`SessionSync` 不为该账户运行镜像，而 `SessionSync.claim` 返回 `{ claimed: true }`，却没有让存储的副本变为可写。于是，从其他设备导入的对话中的每条提示都以 `SessionPersistenceReadOnlyError`（"replicated from another device; fork it to continue"）失败。

## Decision

`SyncStore` 在一个事务中升级存储。`MIGRATIONS` 中的一串步骤会保留全部内容，版本 2 就地添加 `doc_updates.size`。其他任何格式（无论更早还是更晚）的存储会保留 `meta`（设备 id、账户密钥、密钥模式、同步授权、偏好）和 `counters`，像 `dropAccountKey` 一样丢弃已同步数据，并延续 `doc_updates` 序列，因此文档版本绝不会重复记忆镜像已标记为已应用的版本。

对于在此同步、但首个 `sync/status` 尚未到达的账户，`SessionSync.claim` 会先启动它的镜像，再通过镜像认领。若镜像无法运行（本设备关闭了同步或密钥被锁定），该账户的副本变为可写（`setReplica(false)`）。`recordUnsyncedClaim` 记录一个没有设备发布过的认领，因此若另一台设备在此期间继续了该对话，拒绝本设备轮次的折叠会在已接受的历史上重新提出这些提示。共享项目的聊天仍保持副本，因为其他成员可能在此期间继续它。

## Alternatives considered

**保持副本只读，并提示用户用通行密钥解锁。** 未采用，因为用户在设置中找到解锁之前，无法继续任何导入的对话。

**继续副本但不记录认领。** 未采用，因为若另一台设备在此期间继续了该对话，折叠会丢弃本设备在锁定期间写入的轮次，且没有人会重新提出这些提示。

## Consequences

存储格式变更再也不会锁定通行密钥账户。账户在此保持锁定期间，其对话从本设备的副本继续，在密钥解锁前该副本可能落后于其他设备。被账户历史拒绝的轮次会重新提出，而不会丢失。`tests/store-format.spec.ts`（sync-yjs）和 `tests/locked-account.spec.ts`（session-sync）在旧代码上失败。
