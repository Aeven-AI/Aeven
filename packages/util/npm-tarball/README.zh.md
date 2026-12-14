---
description: "为首次使用时才获取可选原生引擎的包，提供单个 npm 包版本的校验下载。"
kind: "package-library"
---

# @aeven/npm-tarball

[English](README.md) | 中文

## 概述

`avn-npm-tarball` 将一个 npm 包版本下载为 `.tgz` tarball，并用 registry 为该版本发布的 SHA-512 `dist.integrity` 校验这些字节。把大型原生引擎留在 Desktop 安装包之外的包（例如 Claude Code CLI 和 LibreOffice 引擎）在首次需要时用它获取固定版本的平台包。它是产品包直接导入的库；`cordis.yml` 无法加载它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```ts
import { downloadNpmTarball } from '@aeven/npm-tarball'

await downloadNpmTarball({
  registryUrl: 'https://registry.npmjs.org',
  name: '@scope/engine-darwin-arm64',
  version: '1.2.3',
  destination: '/tmp/staging/engine.tgz',
  label: 'Engine',
})
```

当 `destination` 保存了校验通过的 tarball 时调用完成。registry 返回错误状态、元数据缺少 HTTPS tarball URL 或 `sha512-` 完整性值、或下载的字节不匹配时，调用拒绝；不匹配的文件会被删除。`label` 在这些错误消息中命名该包。解压与安装由调用方负责。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Registry 元数据请求、流式下载与 SHA-512 校验 |
| — | 不发布运行时不变量配套模块；这个无状态工具不拥有事件流或可变运行时数据，其行为由单元测试保证。 |

元数据请求读取 `<registry>/<encoded name>/<version>`。tarball 流式写入 `destination`，同时 SHA-512 哈希读取相同的数据块，因此文件不会整体驻留内存。

</details>

-----

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **不支持断点续传** — 中断的下载会从头开始；调用方先在临时目录中暂存，因此不完整的文件不会进入安装位置。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
