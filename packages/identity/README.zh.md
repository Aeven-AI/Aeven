---
description: "identity 包组：每个子系统据以了解当前是谁在操作的已认证用户 seam，以及注册进该 seam 的 Aeven 账号 authority。"
kind: "package-group"
---

# identity/ — 共享身份

[English](README.md) | 中文

## 概述

identity 组回答一个请求由谁发起。需要了解当前操作用户的子系统只读取一个服务 `ctx.identityUsers`，从不处理 cookie、bearer token 或过期时间；知道真实凭据的 authority 包注册进该服务。没有 authority 时该服务不识别任何人，因此默认 harness 保持单用户、无认证。本页是组的映射；包 README 与 [identity 子系统页面](../../docs/subsystems/identity.zh.md)负责细节。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

<a id="packages"></a>
## 包

| 包 | 职责 |
|---|---|
| [`user`](user/README.zh.md) | 持有 `ctx.identityUsers`——子系统据以了解当前是谁在操作的唯一服务，以及 authority 注册进入的 resolver 契约 |
| [`user-aeven`](user-aeven/README.zh.md) | 让 Aeven 账号成为凭据，用 API 自身的签名密钥在本地校验 access bearer 与 refresh cookie |

<a id="related-documentation"></a>
## 相关文档

- [identity 子系统](../../docs/subsystems/identity.zh.md)——resolver 契约、authority 能拿到的内容，以及消费它的请求围栏。

<a id="dev-note"></a>

<a id="开发备注"></a>

## 开发备注

无。
