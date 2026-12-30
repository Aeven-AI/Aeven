---
description: "托管 Host 对 Aeven Cloud 工作的计量：把沙箱 CPU 时间、账户存储和自带模型的轮次报告给 Aeven API，并在账户额度用尽时阻止新的云端工作。"
kind: "package-reference"
---

# @aeven/cloud-meter

[English](README.md) | 中文

## 概述

`@aeven/cloud-meter` 把托管 Host 为每个账户做的云端工作计入该账户的 Aeven 额度。它以轮次代表的账户（`Session.actor`：会话所有者，在共享项目的聊天中为发起该轮次的成员）的名义计量三类工作，由其 Aeven 凭据付费：

- 账户沙箱命令的 CPU 秒数，来自 `sandbox-jail/usage`；
- 账户文件夹的字节数，每天测量一次，不含 Host 无法读取的目录；
- 每个使用 Aeven API 不计费其推理的提供方的轮次。

它把这些发送到 `POST /api/cloud/meter/charges`，Aeven API 按其 `cloud` 配置定价、应用套餐折扣，先扣套餐额度，再扣购买的余额。API 报告为未付费或已登出的账户不能启动沙箱命令，也不能在不计费的提供方上开始轮次。API 尚未接受的报告保存在文件中，因此 Host 重启不会丢失它们。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

`avn-hosted-app` 包在 `AVN_CLOUD_BILLING=1` 时挂载它，`apiUrl` 取自 `AEVEN_API_URL`，`accountsRoot` 设为沙箱的账户文件夹。在 Aeven API 提供 `/api/cloud/meter` 之后再打开该变量；价格和折扣在那里编辑，而不是在这里。

### 配置

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `apiUrl` | 必填 | 报告和报价发往的 Aeven API 源地址。 |
| `credentialRefs` | `[AEVEN_TOKEN]` | 保存每个所有者 Aeven 会话的凭据，按顺序出示，直到 API 不再回答 `401`。`avn-hosted-app` bundle 写明 `[AEVEN_REFRESH_TOKEN, AEVEN_TOKEN]`，因此连接按账户保存的 refresh token 在账户最后一个页面关闭后仍能让报告被接受。 |
| `flushIntervalMs` | `60000` | 两次发送排队报告之间的毫秒数。 |
| `quoteTtlMs` | `60000` | 所有者付费状态答复保持有效的毫秒数。 |
| `accountsRoot` | 无 | 其子目录为以所有者命名的账户文件夹的目录；省略时不计量存储。 |
| `storageIntervalMs` | `86400000` | 两次存储测量之间的毫秒数；首次测量在启动一分钟后进行。 |
| `billedProviders` | `@aeven/llm-aeven` 的提供方（`aeven-cloud`） | Aeven API 作为推理计费其轮次的提供方；其他提供方上的轮次会被计量。默认值读取自 `llm-aeven` 自身的常量。 |
| `maxQueuedPerOwner` | `10000` | API 不可达时每个所有者保留的报告数；最旧的先被丢弃。 |
| `queueFile` | 无 | 在 Host 重启之间保存未发送报告的文件；`avn-hosted-app` bundle 写明 AVN 主目录下的 `cloud-meter/queue.json`。省略时报告保存在内存中。 |
| `refusedRetryMs` | `3600000` | 以 API 已拒绝（但未说明账户已登出）的凭据再次发送报告之前的毫秒数。凭据变化后在下一个间隔发送。 |
| `accountConcurrency` | `8` | 同时发送报告或测量文件夹的所有者数，因此一个缓慢的所有者不会拖住其他所有者。 |

### 未付费或已登出账户看到什么

沙箱命令以 `SANDBOX_UNAVAILABLE` 失败，不计费提供方上的轮次在其模型请求之前失败。两者带有同一条消息，提示用户充值或升级套餐；账户已没有登录会话时，则提示重新登录。后者会停止在账户最后一次登录之后仍继续的机器人或定时运行，因为它们的工作无从计费。API 不可达或所有者没有令牌时，工作照常放行，报告在队列中等待。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

### 报告与 id

CPU 秒数按所有者累加，直到下次发送时合成一条带随机 id 的 `sandbox` 报告。轮次的 id 是 `turn:<session id>:<turn>`，存储报告标明其 UTC 日期；某天的报告仍在等待时，当天之后的测量不再添加报告。报告在 API 接受之前保持其 id，因此请求失败后重发的报告只计费一次；API 的账本以账户和该 id 为键，存储则以日期为键。`400` 答复会丢弃该批次，因为重发不可能成功；`401` 会换用该所有者的下一个凭据，其他失败会保留该批次。API 答复为 `failed` 的报告没有计费，以其 id 留在队列中。

API 说明某个所有者已登出时，其报告会等到凭据变化（在本 Host 登录会使其变化）、该所有者的报价被接受（表明其已在另一台设备上登录），或该所有者有其他用量需要报告。之后某天大小相同的存储报告不算其他用量。`queueFile` 保存被拒绝内容的摘要，因此重启后不会再次询问。因其他原因（例如令牌过期）被拒绝的报告会等到凭据变化或经过 `refusedRetryMs`。等待中的存储报告由最新的一条取代，因为 API 只读取账户最近一次测量。

### 停止与重启

`queueFile` 在每次发送之前、每次改变队列的发送之后以及插件停止时写入。停止时插件先发出 `sandbox-jail/report-usage`，沙箱同步答复尚未报告的 CPU 秒数：两个插件同时停止，沙箱自己的最后一次报告会没有监听器。配置了 `queueFile` 时，停止不等待 API，下次启动会发送保存的内容；已送达但仍在文件中的报告按其 id 只计费一次。无法读取的文件会在原处改名，并在日志中记录错误。

### 付费状态

`GET /api/cloud/meter` 答复 `funded`，每次被接受的发送也会答复。正文写明 `reason: "signed_out"` 的 `401` 表示账户已没有会话，在 `credentials/session-updated` 报告新凭据之前拒绝新工作；其他 `401`（例如令牌过期）保持上一次答复。答复按所有者缓存 `quoteTtlMs`。`sandbox-jail/admit` 是同步的，因此它用缓存的报价答复，并为下一条命令刷新过期的报价；`agent/request` 监听器在轮次的第一个请求之前等待报价。

### 文件夹限额

报价还带有 `storage`：所有者文件夹可容纳的字节数和文件数，即方案包含的存储空间，或降级后宽限期内更大的限额。`sandbox-jail/disk-limit` 用缓存的报价以 KiB 答复，当配额记录中的限额不同时，沙箱的配额步骤在该所有者的下一条命令中应用它。在所有者的首次报价之前以及 API 不可达时不作答复，文件夹保留现有限额。

### 源码地图

| 文件 | 作用 |
| --- | --- |
| [`src/index.ts`](src/index.ts) | 插件入口：配置、报告队列、报价、沙箱与轮次监听器、存储测量 |
| [`tests/cloud-meter.spec.ts`](tests/cloud-meter.spec.ts) | 针对脚本化 API 和替身 `du` 测试报告、重发、付费拦截和存储 |
| — | 不发布运行时不变量伴随包；插件保存的发送队列和报价缓存以 Aeven API 的账本为权威，本地没有第二个观察可以与之矛盾。 |

</details>

-----

<a id="model-experience"></a>
## 模型体验

### 拒绝未付费或已登出账户

#### 模型看到什么

插件不注册工具、模式或提示词段落。对于 Aeven API 报告为未付费的账户，沙箱命令的工具结果带有 `SANDBOX_UNAVAILABLE` 和这条消息，不计费提供方上的轮次在其模型请求之前以同样的文本失败：

##### 拒绝消息

```markdown
This account's Aeven credit is used up, so Aeven Cloud cannot run this. Add credit or upgrade the plan in Settings, Account, to continue.
```

##### 已登出的拒绝消息

```markdown
This account is signed out of Æven, so Æven Cloud cannot run this. Sign in again to continue.
```

#### Token 影响

账户已付费并已登录时没有影响；被拒绝的命令在其工具结果中追加这一句话。

#### KV Cache 影响

前缀稳定：插件不改变请求内容，拒绝作为工具结果追加。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- **被强制终止的 Host 会丢失最后一个间隔**：进程未经停止就结束时，自上次写入 `queueFile` 以来的用量会丢失，最多为 `flushIntervalMs` 加上沙箱的 `usageIntervalMs`。
- **按 CPU 时间而非墙钟时间**：等待或休眠的命令在等待期间不计费，用满账户上限两个 CPU 的命令按双倍计。
- **存储用 `du -sk` 测量**，即文件夹占用的磁盘空间：每个账户文件夹每天遍历一次，文件夹越大耗时越长。Host 用户无法进入的目录（例如沙箱命令创建的 `0700` 临时文件夹）不计入 `du` 打印的总量，因此这类文件夹不计费。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
