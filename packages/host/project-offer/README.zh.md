---
description: "把工作区文件夹的副本发送给另一个人，连同其中的应用一起转让，或共享出来共同协作：projectOffer Remote 在本设备上加密文件夹，通过 Aeven API 发出邀请，并列出账户的通知。"
kind: "package-reference"
---

# @aeven/host-project-offer

[English](README.md) | 中文

## 概述

`@aeven/host-project-offer` 把已登录用户的一个文件夹工作区的副本发送到一个邮箱地址，并让收件人接受或拒绝。Host 在本设备上用随机内容密钥加密该文件夹，并用该用户自己的 `AEVEN_TOKEN` 只把密文上传到 Aeven API 的 `/api/offers` 路由。内容密钥保存在发送者的同步文档 `project-offer/keys` 中，并在收件人拥有公钥后立即封装给该公钥：收件人已在使用 Æven 时当场封装，否则在收件人注册后由发送者任何一台在线设备封装。每个账户的 X25519 密钥对由其账户密钥派生，因此无论是否使用通行密钥，同一账户的每台设备都持有相同的密钥对。接受时，副本被下载并解密到 Aeven 文件夹下 `Projects` 文件夹中的新文件夹，并注册为工作区。转让以同样方式传送，并在收件人接受时把文件夹中应用的站点和数据库转到收件人的账户；随后发送者的工作区移到回收站。同一个 Remote 还列出账户的通知：收到的邀请，以及所发邀请的答复。共同协作把一个文件夹工作区共享为 Aeven API `/api/projects` 路由上的项目，由它保存成员及其角色（`owner`、`admin`、`edit`、`view`）；邀请作为 `invite` 类型的邀请传送，Aeven API 给双方发邮件。项目的文档在随机项目密钥下同步，服务器只保存封装给每个成员公钥的项目密钥，每个成员的设备用它加入项目的同步作用域。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`avn-web-app` bundle 挂载本包，`apiUrl` 取自 `AEVEN_API_URL`。它需要 `credentials`、`identityUsers`、`workspaceRegistry` 和 `sync`；存在时读取 `aevenFolder`，缺少它时接受副本或邀请会以 `unavailable` 被拒绝；存在 `fileSync` 时，它提供共享项目登记的设备对等 id。

### 配置

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `apiUrl` | 必填 | 存储邀请的 Aeven API 源；HTTPS，或回环地址上的 HTTP。 |
| `appUrl` | 必填 | 邀请邮件链接到的地址；API 必须在 `offers.linkOrigins` 中列出其源。 |
| `credentialRef` | `AEVEN_TOKEN` | 保存每个用户 Aeven 访问令牌的凭据。 |
| `timeoutMs` | `60000` | 一次不携带数据块的 API 调用的时限。 |
| `blobTimeoutMs` | `600000` | 一次数据块上传或下载的时限。 |
| `excludes` | `.git`、`node_modules`、`.venv`、构建缓存等 | 副本在任何位置都略过的文件和文件夹名。 |
| `chunkBytes` | `33554432` | 一个数据块的最大明文分片；加上加密开销后必须符合 API 的 `offers.maxBlobBytes`。 |
| `maxBytes` | `2147483648` | 一份副本携带的最大项目大小；不超过 API 的 `offers.maxBundleBytes`。 |
| `folder` | `Projects` | 收件人 Aeven 文件夹下存放已接受副本的文件夹。 |
| `scratchPath` | `<avn home>/project-offer/scratch` | 发送副本期间写入加密数据块的文件夹。 |
| `siteLinkIntervalMs` | `600000` | 两次扫描共享项目文件夹以链接账户应用站点之间的最短时间；共享时立即扫描。 |

### Remote 方法

| 方法 | 请求 | 值 |
| --- | --- | --- |
| `sendCopy` | `{ workspaceId, email }` | `{ offerId, mailed }`；API 未发送邮件时 `mailed` 为 false |
| `transfer` | `{ workspaceId, email }` | `{ offerId, mailed }`，同 `sendCopy` |
| `notifications` | 无 | `{ items, unread }`：每项包含 `id`、`kind`（`offer`、`accepted`、`declined`）、`at`、`read`、`from`、`title`、`offerId`、`offerKind`（`copy`、`transfer`、`invite`） |
| `markRead` | `{ ids }` | 标记后的通知 |
| `accept` | `{ offerId }` | 新工作区的 `{ workspaceId }`，或邀请加入的项目的 `{ projectId }` |
| `decline` | `{ offerId }` | `{ declined: true }` |
| `share` | `{ workspaceId }` | `{ projectId }`；之前共享过的工作区返回其项目 |
| `invite` | `{ projectId, email, role }` | `{ offerId, mailed }`；`role` 为 `admin`、`edit` 或 `view` |
| `projects` | 无 | `{ projects }`：每项包含 `projectId`、`title`、`workspaceId`、调用者的 `role` 和成员 id `self`、`members`（`userId`、`name`、`role`）和 `syncing` |
| `setRole` | `{ projectId, userId, role }` | 更改后的项目 |
| `removeMember` | `{ projectId, userId }` | 更改后的项目；指定调用者本人即离开项目 |

每个方法都返回 `{ ok: true, value }` 或 `{ ok: false, error: { code } }`，其中 `code` 为 `signed-out`、`locked`、`workspace-not-found`、`invalid-email`、`too-large`、`limit`、`offer-not-found`、`waiting-for-sender`、`database-limit`、`not-allowed`、`already-member`、`project-not-found` 或 `unavailable`。`locked` 表示本设备尚不能读取账户密钥；`waiting-for-sender` 表示发送者还没有任何设备把内容密钥封装给收件人；`database-limit` 表示接受转让会使收件人的应用数据库超过账户上限；`not-allowed` 表示调用者的角色不允许该邀请或更改，由服务器决定：所有者管理管理员和成员，管理员管理编辑或只读的成员，所有者不能离开。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

### 数据包

遍历文件夹时不跟随链接，并略过 `excludes` 中的名称。每个文件被切成最多 `chunkBytes` 的分片；每个分片在内容密钥下用 AES-256-GCM 封装，并以其密文的 SHA-256 命名，因此 API 无需读取内容即可校验上传。清单列出每个文件的路径、大小、可执行位和分片名，本身也作为一个数据块封装。离开该文件夹的路径，或含有任何系统都不接受的路径段的路径，在两端都会被拒绝；收件人以独占创建方式把每个文件写入一个先前不存在的文件夹。

### 文件夹中的应用

含有 `VITE_AEVEN_` 行的 `.env`（或 `.env.<name>`）属于使用 Æven 云端后端的应用。副本携带去掉这些行的该文件，因此复制的应用永远不会访问发送者的数据库。当其中的 `VITE_AEVEN_DB_KEY` 指向发送者的数据库时，Aeven API 的 `/api/app-databases/copies/<reference>` 路由给出不含数据行的数据库结构及其函数和密钥的名称，副本把它们作为 `.aeven/copy/structure.sql` 和 `.aeven/copy/app.json` 放进应用文件夹（[`src/app-copy.ts`](src/app-copy.ts)）。函数的 bundle 已经位于文件夹的 `.aeven/functions/` 下。接收者的 Æven 按照 web-apps 技能的 `database/backend.md` 用这些文件设置副本：新的数据库、结构、函数，以及接收者提供的密钥。指向其他账户数据库的引用不会得到副本文件；API 无法回答应用数据库相关请求时，发送以 `unavailable` 失败。

当应用的 `VITE_AEVEN_DB_KEY` 指向发送者的数据库时，转让保留该应用的 `.env`：`/api/app-databases/sites/<reference>` 给出持有该数据库的站点，邀请写明这个站点，应用文件夹得到 `.aeven/transfer/app.json`，其中有站点名称和密钥名称。接受时先把写明的站点及其数据库转给收件人（这会清除密钥的值），再把文件夹注册为工作区；被拒绝的接受（如 `database-limit`）会删除导入的文件夹，邀请仍待处理。收件人的 Æven 按 web-apps 技能的说明，用 `app_database` 的 `adopt` 动作接管站点。指向其他数据库的 `.env` 会像副本一样去掉这些行。发送者的 Host 下次读取通知并发现转让已被接受时，会把发出邀请的工作区移到回收站，并在 `project-offer/keys` 的 `retired` 中记下该邀请，因此发送者恢复的工作区会保留。

### 密钥

账户的密钥对来自 `ctx.sync.secret(owner, 'project-offer/x25519')`，在每台持有账户密钥的设备上都可读取。内容密钥用标注为 `aeven-offer/content-key` 的 X25519 密封盒封装，因此为其他用途封装的密封盒不会被当作邀请密钥打开。读取通知时，若 API 缺少账户公钥则发布它，并把账户自己待处理的邀请封装给此后发布了公钥的收件人；因收件人更换了公钥而被 API 拒绝的封装会在下次读取时重试。

### 共同协作

`share` 创建一个 32 字节的项目密钥，用标签 `aeven-project/key` 把它封装给所有者自己的公钥，并用密钥的 id（`keyIdOf`，同步中转服务器比较的 id）记录项目。`projects`、`setRole`、`removeMember`、接受邀请以及每次读取 `notifications` 都会列出调用者的项目；对于每个封装的密钥能用调用者的密钥对打开并与项目密钥 id 相符的项目，Host 把密钥封装给服务器在 `unsealed` 中列出的每个成员，并调用 `ctx.sync.joinProject(projectId, owner, key, access)`（查看者为 `read`，其他角色为 `write`）；对于本 Host 曾为调用者加入但已不再列出的每个项目，它调用 `ctx.sync.leaveProject`，当 Host 上没有成员再同步它时，这会删除设备上的副本。因此，新成员发布公钥后，只要持有密钥的成员的任何一台设备读取了列表，新成员就开始同步。

该服务用 `IdentityUsers.registerProjectRoles` 注册每个项目成员的角色（取自本设备上任一成员最近一次读取的列表），并以每个账户已链接工作区所属的项目回答 `workspace/shared-project`，因此在那里创建的会话属于该项目。它还用 `IdentityUsers.registerProfiles` 注册每个列出成员的名字和头像，因此共享聊天能显示每条消息的发送者。Host 启动时两者都为空，在第一次读取列表时填充，头像菜单在每次启动和登录时都会读取；在此之前共享会话显示为不存在。被移出项目的成员会在本设备上任一成员下一次读取列表时失去其角色。

对每个已加入的项目，Host 用 `PUT /api/projects/:id/peers` 登记本设备的文件同步对等 id（Host 有文件同步时为 `ctx.fileSync.peerId()`）。在可写成员的设备上，它还把列出的成员角色写入项目的 `project/members` 文档，把列出的设备写入其 `file-sync/peers` 文档，并删除不再列出的成员的设备；这在每次读取列表后以及作用域持有密钥后的 `sync/project-status` 时进行。只读成员的设备两者都不写，因为中转服务器拒绝其写入。Host 还会扫描账户的每个项目文件夹中其应用的 `.env` 文件：`share` 时立即扫描，之后每个 `siteLinkIntervalMs` 至多一次，并用 `PUT /api/projects/:id/sites/:siteId` 把账户拥有的每个应用站点链接到项目；此后，只要站点所有者仍是成员，Aeven API 就让项目所有者、管理员和可编辑成员像站点所有者一样处理该站点及其数据库。账户的 `workspace/shared-projects` 文档把每个项目链接到一个工作区：`share` 用项目的作用域链接所有者的工作区；接受邀请会在 Aeven 文件夹的 `Projects` 文件夹下创建一个空的文件夹工作区，并在任何设备持有密钥之前只用项目 id 链接它；之后读取列表时会补上设备加入的作用域，并删除账户已不在其中的项目的链接。在没有 Aeven 文件夹的 Host 上，或账户的文档尚未就绪时，接受邀请会以 `unavailable` 被拒绝并保持待处理。

### 源码地图

| 文件 | 职责 |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `ProjectOfferService`：配置、`projectOffer` Remote、密钥与封装 |
| [`src/bundle.ts`](src/bundle.ts) | 从文件夹构建加密数据包（可替换和添加文件），并把数据包导入新文件夹 |
| [`src/app-copy.ts`](src/app-copy.ts) | 在应用的 `.env` 中找到数据库引用，去掉数据库行，并给出副本和转让文件的名称 |
| [`src/api.ts`](src/api.ts) | `/api/offers`、`/api/projects`、`/api/account-key`、`/api/notifications` 和 `/api/app-databases/copies` 客户端，以及 API 拒绝到失败代码的映射 |
| [`src/types.ts`](src/types.ts) | Remote 请求、值和失败类型 |
| — | 不发布运行时不变量配套；邀请只存在于 Aeven API 上，Host 没有可供核对的第二个观测。 |

</details>

-----

<a id="model-experience"></a>
## 模型体验

无，因为发送和接受副本从不触及 Session 日志，模型收到的请求不会改变。

#### KV Cache 影响

无；邀请不触及请求内容。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- **共享对话尚在计划中**：共享项目的成员、角色、密钥、文件夹和应用已可使用；其共享对话的计划见[项目共享笔记](../../../.agents/notes/proposed/feature/2026-12-11-give-copy-and-share-projects.zh.md)。
- **只有带数据库的应用可共同拥有**：站点通过其应用 `.env` 中的数据库引用找到，因此没有数据库的站点仍只属于其所有者。
- **关机时被移除**：成员被移除时处于关机状态的 Host 会在磁盘上保留项目文档的副本，因为它不会再次加入该作用域来离开它。
- **仅文件夹和应用**：副本携带工作区文件夹以及每个应用的数据库结构和函数列表；转让还会转移应用的站点和数据库。工作区的对话和密钥的值永远不会转移，`.env` 未指向数据库的应用在转让中不保留站点。
- **无推送通知**：新邀请在下次读取列表时显示在通知中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
