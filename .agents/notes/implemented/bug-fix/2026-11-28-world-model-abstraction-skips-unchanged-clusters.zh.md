# Agent Note：世界模型抽象跳过策略未变化的簇

状态：implemented

[English](2026-11-28-world-model-abstraction-skips-unchanged-clusters.md) | 中文

## 问题

共享模型的输出上限解除后（[note](2026-11-28-world-model-abstraction-output-cap.zh.md)），世界模型抽象重新成功，之前被隔离的簇也重新符合条件。随后在托管 Host 上，一个账户在 13:31 到 14:54 之间连续运行了九次抽象，每次都覆盖同样的 81 个簇、每个簇一次模型调用，每次都重新合并 72 到 80 个实际没有变化的世界模型。每个新归纳的策略都会触发一次抽象（`l2.policy.induced`），而 `cooldownDays: 0` 让每个簇在每次抽象中都通过。

## 决定

vendored 的 `core/memory/l3/l3.ts` 中的 `clusterFingerprint` 对抽象从簇的策略中读取的内容做哈希：id、title、trigger、procedure、verification、boundary、support 和 status。簇的世界模型持久化之后，指纹存入 `l3.abstracted.<cluster key>`；之后的抽象在加载证据或调用模型之前，跳过指纹未变化的簇，原因为 `unchanged`。gain 不计入，因为每次奖励都会让它小幅变化，而不改变世界模型描述的内容。[vendor/README.md](../../../../vendor/README.md) 把这一修改记为本地修改 44。

## 考虑过的替代方案

- **提高 `cooldownDays`。** 否决：它会推迟对确实变化了的簇的抽象，而且冷却以簇的主标签为键，一次变化会阻塞共享该标签的无关簇。
- **把 gain 计入指纹。** 否决：gain 每次奖励都会变化，几乎每次抽象都会再次抽象每个簇。

## 影响

归纳出新策略后的抽象只为策略有变化的簇调用模型，通常是新策略加入的那个簇。世界模型的置信度仍然通过反馈变化，这不依赖抽象。证据 trace 不计入指纹：新的 trace 会改变策略的 support，而 support 计入。`@aeven/memory-memos` 中的 `tests/l3-unchanged.spec.ts` 在策略未变化时运行两次 `runL3`，在 support 变化后再运行一次；它在之前的代码上失败。
