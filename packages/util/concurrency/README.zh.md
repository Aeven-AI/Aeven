---
description: "供 Host 包使用的有界并发映射与可暂停计算：对一个列表运行彼此独立的异步工作，同时进行的数量固定；以及让其他工作在其间运行的长循环。"
kind: "package-library"
---

# @aeven/concurrency

[English](README.md) | 中文

## 概述

`avn-concurrency` 让包对一个列表运行彼此独立的异步工作（例如每个账户一次请求，或每个已存储会话一次检查），同时进行的数量不超过固定值。结果按输入顺序返回，第一个失败会使整个映射失败，且不再启动剩余的项。每个使用方仍自行决定其上限（取自它自己的配置）以及每一项的失败处理。它还能以数毫秒的时间片运行一次长计算，使遍历长会话日志的循环不会占住事件循环。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当各项彼此独立、顺序循环会逐个等待时，使用 `mapConcurrent`。必须为同一所有者保持顺序的工作（例如一个账户的报告）在每项函数内部保持顺序执行。

当循环长度随存储数据增长时（例如一个会话的事件），使用 `runInSlices`。把循环写成每隔几十项让出一次的生成器；同一个生成器也可通过 `runAtOnce` 同步运行。它读取的内容可能在暂停期间改变，因此它只处理自己拥有的数据，或在之后重新检查。

### 入口

```ts
import { mapConcurrent } from '@aeven/concurrency'

declare const accounts: readonly string[]
declare function measure(account: string): Promise<number>

const sizes = await mapConcurrent(accounts, 4, async account => measure(account))
```

不能让其他项停止的每项函数应自行捕获其失败。确切的 TypeScript 约定见 [`src/index.ts`](src/index.ts) 与 [`src/pausable.ts`](src/pausable.ts)。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`limit` 个 worker 从共享计数器取下一个索引，直到列表用完或某次调用失败；每个 worker 把结果写在其项的索引处。

`runInSlices` 推进生成器，直到经过 8 毫秒，然后等待事件循环的一轮。`Slices` 是供非生成器的异步循环使用的同一时钟。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 有界映射 |
| [`src/pausable.ts`](src/pausable.ts) | 一次性运行或分片运行的计算 |
| — | 不发布运行时不变量配套模块，因为该映射不拥有事件流或共享可变状态；单元测试覆盖其上限、顺序与失败。 |
| [`tests/concurrency.spec.ts`](tests/concurrency.spec.ts) | 上限、输入顺序、空列表、首个失败与上限校验 |
| [`tests/pausable.spec.ts`](tests/pausable.spec.ts) | 分片计算的结果、暂停与失败 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [工具包地图](../README.zh.md) —— 跨包组共享的其他基础组件。

-----

<a id="model-experience"></a>
## 模型体验

无，因为这个进程内辅助函数不注册任何面向模型的内容。

#### KV 缓存影响

这里的内容不会进入模型请求，因此不影响提供方的缓存复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **不取消进行中的工作** —— 失败之后，已在运行的调用会自行结束；必须停止它们的使用方应把自己的 `AbortSignal` 传入每项函数。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
