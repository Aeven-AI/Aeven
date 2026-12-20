---
description: "账户的 Aeven 文件夹：Aeven 存放为用户制作的文件之处，通过文件同步在每台设备上保持一致。"
kind: "package-reference"
---

# @aeven/aeven-folder-sync

[English](README.md) | 中文

## 概述

`ctx.aevenFolder` 服务管理 Aeven 文件夹：Aeven 存放为用户制作的文件（如演示文稿、简历、影片及其预览图）的目录。桌面应用把它设为 `~/Documents/Aeven`，并通过沙箱策略的 `writableRoots` 让每个会话无需询问即可写入。

未启用 `perAccount` 时，该文件夹属于设备上的一个账户：第一个接入的账户把自己记录在文件夹的 `.aeven-account` 文件中，设备上的其他账户在此没有 Aeven 文件夹，因此一个账户的文件绝不会随另一个账户同步。

账户同步和文件同步运行时，每台设备以从账户派生的同一个文件夹 id（`aevenFolderId`）共享其 Aeven 文件夹，因此账户的各台设备与加密的文件云副本无需协调即加入同一个文件夹。每台设备还把自己文件夹的绝对路径记录在账户的 `aeven-folder/paths` 文档中。`localPath(owner, path)` 把账户任一设备在其 Aeven 文件夹内写下的路径映射到本机上的同一文件；`/api/workspace-file` 路由使用它，因此一台 Mac 上回复展示的图片可以在账户的其他设备上打开。启用 `perAccount` 时，每个账户在 `<path>/<account>` 拥有自己的文件夹，供服务多个账户的 Host 使用。文件同步尚未接受的文件夹（例如在文件同步启动之前附加的文件夹）会在文件同步启动后立即共享，或在账户下一次 `sync/status` 时共享。清除已注销的账户时，会先停止该文件夹以及其中每个单独共享的文件夹的文件同步，再删除文件，因此删除不会传到此人的其他设备；文件同步拒绝停止时，文件保留。此后该文件夹可供本设备的另一个账户使用。

| 配置 | 默认值 | 含义 |
|---|---|---|
| `path` | 必填 | 本设备上 Aeven 文件夹的绝对目录 |
| `perAccount` | `false` | 每个账户在 `<path>/<account>` 拥有自己的文件夹；否则 `path` 属于第一个接入的账户 |
| `announcePeer` | `false` | 在持有账户密钥期间，把本设备作为账户的托管对等设备列入 `file-sync/peers`，并与其中列出且仍属于该账户的设备共享（每次 `sync/devices` 时重新读取）；供没有工作区文件同步的 Host 使用。失败的登记（例如读取对等 id 失败）会在账户下一次 `sync/status` 时重试，路径文档打开失败时也一样 |
| `advertise` | `true` | 在模型的运行时上下文中写出该文件夹；会话只能看到其中一个子文件夹的 Host 设为 `false` |
| `legacyChats` | 无 | 本设备以前存放无工作区对话的文件夹。账户自己的 Session 通过其内部路径提到的顶层条目，在 `legacyCopyDelayMs` 之后于后台一次性复制到 Aeven 文件夹的 `chats/` 中，逐项进行，绝不替换已有文件，并略过 `node_modules`、`.git` 等工具文件夹；原文件保留。本设备上其他账户的 Session 也提到的条目不复制，账户的任何 Session 都没有提到的条目也不复制。文件夹中的标记文件使复制只运行一次。该路径随 Aeven 文件夹的路径一起发布，因此每台设备都把指向它的路径映射到自己 `chats/` 中的相同位置；用户文件夹中 `.aeven/chats`（早期版本的默认位置）下的路径，只要副本存在就会映射过去，无需等待发布的路径到达。 |
| `legacyCopyDelayMs` | `120000` | 文件夹首次共享后多久开始复制 `legacyChats` |
| `storage` | 无 | 账户文件夹的存储管理，设置后提供（`storageOffered`）：`storage(owner)` 列出可删除的文件夹及其大小和账户的废纸篓，`trashFolders`、`restoreTrashed` 和 `deleteTrashed` 改变它们。可删除的是 `.aeven-projects` 中注册表已不再列出、或已绑定到别处且未在同步的工作区副本（已列出但尚未绑定的工作区副本保留，因为 Consumer 先填充副本再绑定），以及在 `node_modules`、`.git` 和 `.transfer` 之外任何位置、名称列在 `versionFolders` 或 `packageFolders` 中的目录，从不经由链接；该 Host 的用户无法列出的文件夹（例如账户监狱中的命令以 0700 模式创建的 `mkdtemp` 文件夹）计为空。移到废纸篓的文件夹移入文件夹之外的 `<trashPath>/<account>`，旁边记录其来源；跨文件系统时先复制文件夹再删除原文件夹，删除中途失败时废纸篓保留完整副本，该移入调用失败；恢复会把文件夹放回原处，原位置再次被占用时加编号。条目在移入 `trashDays`（默认 30）天后删除，由每 `sweepMs`（默认六小时）一次的清理及每次列出前执行。同一账户的操作逐个运行；每个操作只读取一次文件夹和废纸篓，返回操作后的存储，计算文件夹大小时同时进行的读取最多 `readConcurrency`（默认 16）个。Æven Cloud 设置它，用于 设置 → 同步 → 文件 → 管理存储 |

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="model-experience"></a>
## 模型体验

### 运行时上下文，`advertise` 为 true 时

#### 模型看到的内容

在沙箱策略之后加入一条运行时上下文 `aeven-folder`，其中 `<path>` 替换为会话所属账户的文件夹绝对路径。它说明哪个文件夹会同步；模型创建的文件放在会话工作区中，对于没有自己文件夹的会话，该工作区就在此文件夹内。

##### 此字段的原文

```markdown
Aeven folder: "<path>". Every device of their account and Aeven Web receive what it holds. Save the files you make for the user in the session workspace, one folder per piece of work, unless they name another place.
```

#### Token 影响

每次请求固定一行，约 45 个 token 加上路径。

#### KV Cache 影响

前缀稳定：该行在一个会话的每次请求中相同。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **旧对话文件夹只复制被提到的条目**——其他账户的对话提到的条目，或账户的任何对话都没有提到的条目（例如对话以相对名称写入的文件），仍只能在其设备上访问。
- **包含该 Host 无法列出的文件夹的文件夹可能无法移到废纸篓。** 在废纸篓位于另一个文件系统的 Host 上，移动会复制该文件夹，而复制在无法读取的文件夹上失败；该文件夹随后留在原处。
- **路径只按文件夹前缀映射。** 在写入设备上经由符号链接或其他写法到达该文件夹的路径，不会映射到本机副本。
- **与文件同步组共享** —— 文件同步的限制统一列在[组 README](../README.zh.md#known-limitations-and-deferred-work) 中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 —— 点击展开</summary>

设计见[同步的 Aeven 文件夹 Agent Note](../../../.agents/notes/implemented/feature/2026-11-16-synced-aeven-folder.zh.md)。

</details>

**运行时不变量：** 未发布运行时不变量伴随模块，因为文件夹及其发布的路径只由本设备写入，监听者可比较的每个值都归文件同步所有。
