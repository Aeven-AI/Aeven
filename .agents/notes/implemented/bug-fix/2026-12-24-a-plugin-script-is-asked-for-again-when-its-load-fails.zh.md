# Agent Note：插件脚本加载失败后会再次请求

Status: implemented

[English](2026-12-24-a-plugin-script-is-asked-for-again-when-its-load-fails.md) | 中文

## Problem

2026-12-24，一位使用漫游手机网络的读者在托管 Web 客户端连续几次加载都看到“Failed to load plugins”：`bundle script /plugins/??…&rev=905b3980b2cd failed to load`。CDN 上的这个批次与源站逐字节相同，其他读者也能加载。`@aeven/client-modules` 的 `defaultLoadBundle` 为每个 combo URL 添加一个 script 元素，并在第一次 `error` 事件时拒绝，因此一次丢失的请求就让整个启动失败。失败报告本身在窄窗口左侧被截断，因为卡片比窗口宽并且居中。

## Decision

`defaultLoadBundle` 在加载失败后的 0.3、1 和 3 秒再次请求 combo 脚本，第四次失败后才以相同的消息拒绝。`error` 事件表示脚本从未到达，因此不会有 bundle 被执行两次。启动页的失败卡片占用窗口宽度，最大 512px，并且会断开长单词。

## Alternatives considered

- **把重试留给读者刷新。** 刷新会重新开始整个启动；浏览器没有保留的已到达批次也会丢失。
- **无限重试。** 服务器确实缺少的批次将永远不会被报告。
- **在启动代码而不是加载器中重试。** 启动后的惰性导入使用同一个钩子，仍然没有重试。

## Consequences

确实缺失的批次会比以前晚 4.3 秒报告。传入自己 `loadBundle` 的传输保持自己的行为。
