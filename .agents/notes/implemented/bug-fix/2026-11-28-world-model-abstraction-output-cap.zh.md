# Agent Note：世界模型抽象和技能固化在共享模型上保留各自的输出上限

状态：implemented

[English](2026-11-28-world-model-abstraction-output-cap.md) | 中文

## 问题

在托管 Host 上，MemOS 的世界模型抽象几乎对每个簇都以 `Aeven host LLM reached the token cap before completing` 失败：一份 `hosted.log` 中有 1,240 次失败调用，147 次 L3 运行中有 138 次没有创建任何世界模型。每次失败调用花掉账户 1,024 个输出 token 的推理额度，答案被丢弃。一个账户的数据库里有 317 条重试记录，原因全部是 `llm_failed`，其中 143 条已达到四次失败后的隔离状态。技能固化以同样方式失败了十次。

MemOS 给 `l3Llm` 和 `skillEvolver` 的默认输出上限是 4,096 token，但只有当槽位指定了自己的 provider 和 model 时才为它们构建客户端。Aeven 两者都留空，把每个 MemOS 调用路由到会话的模型，所以抽象和固化运行在共享客户端及其 1,024 token 上限上，而它们的 JSON 答案超过这个上限。

## 决定

未指定模型的槽位运行在共享 provider 和 model 上，并使用自己的 `maxTokens` 和 `timeoutMs`。vendored 的 `core/llm/slot-limits.ts` 中的 `sharedWithSlotLimits` 返回这些设置，`core/pipeline/memory-core.ts` 在共享客户端存在时用它们构建槽位的客户端。上限仍是 MemOS 配置（`config.yaml` 中的 `l3Llm.maxTokens`、`skillEvolver.maxTokens`）。

`core/memory/l3/l3.ts` 中的 `RETRY_STATE_VERSION` 变为 3，更早版本的重试记录读作没有记录。否则在 1,024 token 上限下写入的记录会在上限修复后继续让该账户的 143 个簇保持隔离。[vendor/README.md](../../../../vendor/README.md) 把这两处记为本地修改 43。

## 考虑过的替代方案

- **为每个 MemOS 调用提高 `llm.maxTokens`。** 否决：摘要器、评分器和分类器在一轮期间或刚结束时运行，依靠较小的上限限制失控的答案。
- **由 `@aeven/memory-memos` 把 `l3Llm.provider` 设为 `host`。** 否决：槽位的 schema 不接受 `host` provider，且只有指定了模型才会构建客户端，所以需要一个占位模型名和类型转换。
- **在每台设备上用一次性脚本清除重试记录。** 否决：每台设备、每个账户都有自己的记录，而版本检查会在修复后的代码首次运行的地方清除它们。

## 影响

抽象和固化的答案最多可使用 4,096 个输出 token；能放进 1,024 的调用花费与以前相同。更新后，每个账户会通过后台 LLM 限流把之前退避或隔离的簇重试一次。槽位客户端在共享的 `llm` 角色下记录状态，并保有自己的熔断器。`tests/slot-limits.spec.ts` 覆盖槽位设置、到达 host bridge 的上限以及重试记录的版本。
