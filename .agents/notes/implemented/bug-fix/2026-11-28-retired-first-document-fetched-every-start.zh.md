# Agent Note：已退役的首要文档在每次连接时都被下载

状态：implemented

[English](2026-11-28-retired-first-document-fetched-every-start.md) | 中文

## 问题

每次重启后，托管 Host 上一个账户的中继连接在第一分钟收到约 984 MB。中继流量报告（[note](../feature/2026-11-28-relay-traffic-report.zh.md)）逐项列出了它：221 个 `docs.get` 应答，几乎没有别的。托管组合把 `workspaces` 列在 `firstDocuments` 中，即设备没有其状态时在积压之前获取的文档。`workspaces` 是旧版工作区文档：`@aeven/workspace` 把它迁移到 `workspaces/2` 并将其退役，而退役的文档不存储收到的任何内容。因此 Host 每次启动时都没有它的状态，于是再次获取并丢弃。在中继上它是 11 月 15–18 日的 797 条更新（737.8 MB），已被 11 月 20 日一个 0.2 MB 的快照取代；那个快照发布时没有覆盖它们，所以中继保留了它们。

## 决定

`AccountVault.fetchFirst` 跳过本设备已退役的文档，托管组合改为首先获取 `workspaces/2` 而不是 `workspaces`。

## 考虑过的替代方案

- **只修改托管列表。** 作为完整修复被否决：任何列出已退役文档的设备或组合都会在每次连接时重复下载。
- **从中继删除旧文档的帧。** 这里没有做：早于 `workspaces/2` 的版本的桌面端可能仍在读取它，而启动时的下载不需要删除它就会停止。

## 影响

托管 Host 启动时不再下载旧版工作区文档。这 738 MB 已被取代的更新会留在中继上，直到该文档在中继上被删除，或发布了覆盖它们的快照。`tests/vault.spec.ts` 连接一个已退役某个首要文档的设备并检查它不请求任何内容；它在之前的代码上失败。
