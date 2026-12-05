# Agent Note：托管 Host 每次重启都会丢失 Created 搜索索引

Status: implemented

[English](2026-12-05-hosted-search-index-lost-at-every-restart.md) | 中文

## 问题

2026-12-05，所有者在 chat.aeven.io 的 Created 页面搜索 `alan`，得到 22 条结果，而桌面端给出 60 条；几分钟后，在没有任何部署的情况下，同一搜索给出 47 条。所有者在此前的几次部署之后也报告过同样的差距。

在托管机器上，`artifacts/search.sqlite` 和 `artifacts/lists.json` 最后一次写入是在 2026-12-02 11:13 UTC，而运行中的 Host 没有打开其中任何一个。那一天托管 bundle 新增了一个只设置 `backgroundScanMs` 的 `artifacts` 行。补丁行的 `config` 会替换其目标行的整个 `config`（`applyEntryPatches` 逐个赋值补丁的键），因此托管 Host 在没有 `cacheFile` 和 `searchFile` 的情况下运行。它的搜索索引只存在于内存中，每次重启都会清空，而搜索只从约 1,700 个 Session 中已重新索引的那一部分作答。

## 决定

- **移除托管行。** web-app 的行已经设置了相同的 `backgroundScanMs`，因此托管 Host 原样组合该行，并带有这两个文件。
- **`verify-cordis-config` 拒绝被丢弃的键。** 覆盖另一个 bundle 所插入行的 bundle 补丁行必须重述该行 `config` 的每个键，否则该键须连同 bundle 不需要它的原因记录在 `DROPPED_CONFIG_KEYS` 中。在该检查存在之前其他行遗漏的键被记录为未经审查。

- **桌面端的 `artifact-previews` 行重述 web-app 的键。** 该检查也读取每个应用自己的补丁文件。桌面端的行只设置了 `cacheDir` 和 `browserCacheDir`，因此没有任何桌面端拥有 `ffmpegPath`，也没有任何桌面端绘制过视频的卡片图片；在 2026-12-05 之前，每个这样的视频还会得到一个永久的无图片标记（[修复](../../../../packages/host/artifact-previews/README.zh.md)）。

## 考虑过的替代方案

- **在托管行中重述这两个键。** 这样该行会与 web-app 的行重复，并且会丢掉 web-app 之后新增的键。
- **把补丁行的 `config` 合并进目标行。** include 插件是 vendored 的，并且有若干行依赖替换来移除某个键，例如不带 `devServers` 的托管 `app-preview`。

## 后果

此变更之后的第一次托管启动会把每个 Session 再索引一次，期间由 2026-12-02 保留下来的索引回答搜索；之后的重启会保留索引。在记录为未经审查的键中，`hosted-app:api-workspace-files:historyDir` 和两个 `hosted-app:memory-memos` 键可能是另外的非预期丢弃。

## 验证

`verify-cordis-config.spec.ts` 覆盖被丢弃的键、重述的 config 和已记录的键。该检查在被移除的行上失败。`avn --profile hosted --dump-config` 打印出带有 `cacheFile` 和 `searchFile` 的 `artifacts` 行。
