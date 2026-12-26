---
description: "把工作区文件夹的副本发送给另一个人，连同其中的应用一起转让，或共享出来共同协作：projectOffer Remote 在本设备上加密文件夹，通过 Aeven API 发出邀请，并列出账户的通知。"
kind: "package-reference"
---

# @aeven/host-project-offer

[English](README.md) | 中文

## 概述

`@aeven/host-project-offer` 把已登录用户的一个文件夹工作区的副本发送到一个邮箱地址，并让收件人接受或拒绝。Host 在本设备上用随机内容密钥加密该文件夹，并用该用户自己的 `AEVEN_TOKEN` 只把密文上传到 Aeven API 的 `/api/offers` 路由。内容密钥保存在发送者的同步文档 `project-offer/keys` 中，并在收件人拥有公钥后立即封装给该公钥：收件人已在使用 Æven 时当场封装，否则在收件人注册后由发送者任何一台在线设备封装。每个账户的 X25519 密钥对由其账户密钥派生，因此无论是否使用通行密钥，同一账户的每台设备都持有相同的密钥对。接受时，副本被下载并解密到 Aeven 文件夹下 `Projects` 文件夹中的新文件夹，并注册为工作区。转让以同样方式传送，并在收件人接受时把文件夹中应用的站点和数据库转到收件人的账户；随后发送者的工作区移到回收站。同一个 Remote 还列出账户的通知：收到的邀请，以及所发邀请的答复。共同协作把一个文件夹工作区共享为 Aeven API `/api/projects` 路由上的项目，由它保存成员及其角色（`owner`、`admin`、`member`），每个成员都能在项目中交谈和工作；邀请作为 `invite` 类型的邀请传送，Aeven API 给双方发邮件。项目的文档在随机项目密钥下同步，服务器只保存封装给每个成员公钥的项目密钥，每个成员的设备用它加入项目的同步作用域。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`avn-web-app` bundle 挂载本包，`apiUrl` 取自 `AEVEN_API_URL`。它需要 `credentials`、`identityUsers`、`workspaceRegistry` 和 `sync`；存在时读取 `aevenFolder`，缺少它时接受副本或邀请会以 `unavailable` 被拒绝；存在 `fileSync` 时，它提供共享项目登记的设备对等 id。`sessionPersistence` 和 `llm` 让副本带上项目简介和对话记录，`attachments` 提供记录中的图片，`sessionController`、`agents` 和 `sessionTitle` 为接受的副本开启第一个对话；缺少它们时副本不带这些内容。

### 配置

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `apiUrl` | 必填 | 存储邀请的 Aeven API 源；HTTPS，或回环地址上的 HTTP。 |
| `appUrl` | 必填 | 邀请邮件链接到的地址；API 必须在 `offers.linkOrigins` 中列出其源。 |
| `credentialRef` | `AEVEN_TOKEN` | 保存每个用户 Aeven 访问令牌的凭据。 |
| `timeoutMs` | `60000` | 一次不携带数据块的 API 调用的时限。 |
| `blobTimeoutMs` | `600000` | 一次数据块上传或下载的时限。 |
| `excludes` | `.git`、`node_modules`、`.venv`、构建缓存、Syncthing 的 `.stfolder`、`.stversions` 和 `.stignore` 等 | 副本在任何位置都略过的文件和文件夹名。文件同步的冲突副本始终略过。 |
| `chunkBytes` | `33554432` | 一个数据块的最大明文分片；加上加密开销后必须符合 API 的 `offers.maxBlobBytes`。 |
| `maxBytes` | `2147483648` | 一份副本携带的最大项目大小；不超过 API 的 `offers.maxBundleBytes`。 |
| `folder` | `Projects` | 收件人 Aeven 文件夹下存放已接受副本的文件夹。 |
| `chatFolder` | `Shared chats` | 每个成员 Aeven 文件夹下存放每个单独共享对话的文件夹的文件夹。 |
| `scratchPath` | `<avn home>/project-offer/scratch` | 发送副本期间写入加密数据块的文件夹。 |
| `siteLinkIntervalMs` | `600000` | 两次扫描共享项目文件夹以链接账户应用站点之间的最短时间；共享时立即扫描。 |
| `projectConcurrency` | `4` | 一次读取账户项目列表时同时处理的共享项目数上限，以及同时为一个项目的成员密封项目密钥的上限。 |
| `knownPath` | `<avn home>/project-offer/projects` | 按账户保存其共享项目的成员和角色（本 Host 上次读取的结果）的文件夹。 |
| `briefInputBytes` | `60000` | 撰写项目简介时最多读取的对话文本 UTF-8 字节数；保留最新的对话和消息。 |
| `briefMaxTokens` | `2000` | 模型为一份项目简介最多写出的 token 数。 |
| `briefTimeoutMs` | `120000` | 撰写一份项目简介的时间预算；超时后副本带上文件夹中已有的简介发出。 |
| `briefRoute` | 无 | 撰写简介所用的 `{ provider, model }`；缺省时使用项目中最新一次发出模型请求的对话的路由。 |

### Remote 方法

| 方法 | 请求 | 值 |
| --- | --- | --- |
| `sendCopy` | `{ workspaceId, email, chats? }`；`chats` 指定副本要带上其对话记录的工作区对话 | `{ offerId, mailed }`；API 未发送邮件时 `mailed` 为 false |
| `transfer` | `{ workspaceId, email, chats? }`，同 `sendCopy`，用于未共享的工作区（共享工作区以 `not-allowed` 被拒绝）；对调用者拥有的共享工作区则为 `{ workspaceId, memberId }` | `{ offerId, mailed }`，同 `sendCopy` |
| `notifications` | 无 | `{ items, unread }`：每项包含 `id`、`kind`（`offer`、`accepted`、`declined`、`mention`）、`at`、`read`、`from` 和 `title`；邀请类通知还包含 `offerId`、`offerKind`（`copy`、`transfer`、`invite`），邀请还有 `projectKind`（`workspace`、`chat`）；提及类通知包含对话的 `sessionId` 和 `projectId` |
| `markRead` | `{ ids }` | 标记后的通知 |
| `accept` | `{ offerId }` | 新工作区及其中开启的第一个对话的 `{ workspaceId, sessionId? }`，或邀请加入的项目、共享项目转让所移交的项目的 `{ projectId }` |
| `decline` | `{ offerId }` | `{ declined: true }` |
| `share` | `{ workspaceId }` | `{ projectId }`；之前共享过的工作区返回其项目；Git 工作树以 `not-allowed` 被拒绝，因为文件同步把它交给只到达账户自身设备的 Git 同步 |
| `shareChat` | `{ sessionId, title }` | `{ projectId, sessionId }`：对话的项目，以及对话移入项目后的 id；之前共享过的对话返回其项目和它自己的 id |
| `chatSharing` | `{ sessionId }` | `{ shareable, projectId }`：调用者能否为该对话打开“分享对话”，以及共享后它的项目 |
| `chatMembers` | `{ sessionId }` | `{ self, members }`：对话所属共享项目的成员及其名字，供 `@` 菜单使用；对话不属于调用者所在的任何项目时，`self` 为 null，`members` 为空 |
| `invite` | `{ projectId, email, role }` | `{ offerId, mailed }`；`role` 为 `admin` 或 `member` |
| `projects` | 无 | `{ projects }`：每项包含 `projectId`、`kind`（`workspace`、`chat`）、`title`、`workspaceId`、调用者的 `role` 和成员 id `self`、`members`（`userId`、`name`、`role`）、`invites`（`offerId`、`email`、`role`；待处理的邀请，只列给所有者和管理员）、`sessionId`（共享对话在此处的会话，到达前为 null）和 `syncing` |
| `setRole` | `{ projectId, userId, role }` | 更改后的项目 |
| `removeMember` | `{ projectId, userId }` | 更改后的项目；指定调用者本人即离开项目 |
| `cancelInvite` | `{ offerId }` | 取消邀请后的项目；服务器允许项目所有者取消其任何邀请，管理员取消成员邀请，发送者取消自己发出的邀请 |

每个方法都返回 `{ ok: true, value }` 或 `{ ok: false, error: { code } }`，其中 `code` 为 `signed-out`、`locked`、`workspace-not-found`、`invalid-email`、`too-large`、`limit`、`offer-not-found`、`waiting-for-sender`、`database-limit`、`not-allowed`、`already-member`、`project-not-found`、`session-not-found`、`busy` 或 `unavailable`。`session-not-found` 表示该对话不是调用者可以共享的对话；`busy` 表示对话正在运行回合，回合结束后才能共享；`locked` 表示本设备尚不能读取账户密钥；`waiting-for-sender` 表示发送者还没有任何设备把内容密钥封装给收件人；`database-limit` 表示接受转让会使收件人的应用数据库超过账户上限；`not-allowed` 表示调用者的角色不允许该邀请或更改，由服务器决定：所有者管理管理员和成员，管理员管理成员，所有者不能离开；它也拒绝按邮箱 `transfer` 关联到共享项目的工作区，因为其文件夹和应用属于全体成员（仍可发送其副本），并拒绝由项目所有者以外的人发起、发给已不是成员的账户、或在发送者不再拥有项目后才被接受的成员转让。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

### 数据包

遍历文件夹时不跟随链接，并略过 `excludes` 中的名称和记录发送者工作区的 `.aeven-workspace` 标记。每个列出的文件都用 `openInside` 打开，因此列出之后被换成指向文件夹之外的链接的文件会使这次复制被拒绝。每个文件被切成最多 `chunkBytes` 的分片；每个分片在内容密钥下用 AES-256-GCM 封装，并以其密文的 SHA-256 命名，因此 API 无需读取内容即可校验上传。清单列出每个文件的路径、大小、可执行位和分片名，本身也作为一个数据块封装。离开该文件夹的路径，或含有任何系统都不接受的路径段的路径，在两端都会被拒绝；收件人以独占创建方式把每个文件写入一个先前不存在的文件夹。

### 文件夹中的应用

含有 `VITE_AEVEN_` 行，或自带值的 `EXPO_PUBLIC_AEVEN_` 行的 `.env`（或 `.env.<name>`）属于使用 Æven 云端后端的应用。副本携带去掉这些行的该文件，并略过其旁边的 `dist` 文件夹（其构建含有同一数据库地址），因此复制的应用永远不会访问发送者的数据库；接收者的 Æven 会重新构建应用。当其中的 `VITE_AEVEN_DB_KEY` 指向发送者的数据库时，Aeven API 的 `/api/app-databases/copies/<reference>` 路由给出不含数据行的数据库结构、其函数和密钥的名称，以及函数自动运行的时间，副本把它们作为 `.aeven/copy/structure.sql` 和 `.aeven/copy/app.json` 放进应用文件夹（[`src/app-copy.ts`](src/app-copy.ts)）。函数的 bundle 已经位于文件夹的 `.aeven/functions/` 下。接收者的 Æven 按照 web-apps 技能的 `database/backend.md` 用这些文件设置副本：新的数据库、结构、函数，以及接收者提供的密钥；在接收者同意之前，副本中没有函数会自动运行。结构中指向发送者账户的策略和函数，在副本中改为指向运行它的人。指向其他账户数据库的引用不会得到副本文件；API 无法回答应用数据库相关请求时，发送以 `unavailable` 失败。

当应用的 `VITE_AEVEN_DB_KEY` 指向发送者的数据库时，转让保留该应用的 `.env`：`/api/app-databases/sites/<reference>` 给出持有该数据库的站点，邀请写明这个站点，应用文件夹得到 `.aeven/transfer/app.json`，其中有站点名称和密钥名称。接受时先把写明的站点及其数据库转给收件人（这会清除密钥的值），再把文件夹注册为工作区；被拒绝的接受（如 `database-limit`）会删除导入的文件夹，邀请仍待处理。收件人的 Æven 按 web-apps 技能的说明，用 `app_database` 的 `adopt` 动作接管站点。指向其他数据库的 `.env` 会像副本一样去掉这些行及其 `dist` 文件夹。发送者的 Host 下次读取通知并发现转让已被接受时，会把发出邀请的工作区移到回收站，并在 `project-offer/keys` 的 `retired` 中记下该邀请，因此发送者恢复的工作区会保留。仍在接收账户历史的设备会先等待历史到达，因为该记录可能还在途中。

共享工作区的所有者用 `transfer` 加 `memberId` 把它转让给其中一名成员。由于每个成员的 Host 都已持有该项目，因此不上传任何内容。成员接受时，Aeven API 把所有者关联到该项目的应用站点连同数据库和密钥值转给该成员，使该成员成为所有者、原所有者成为管理员；成员的工作区仍是它在同步的那个，原所有者保留自己的工作区，对应的接受通知不写明任何工作区。此后原所有者可以像任何成员一样离开项目，并保留它自己共享出来的文件夹。`projects` 列出的每个项目都带有 `linkedWorkspaceId`，即调用者在本 Host 上关联到该项目的工作区，项目换了所有者后依然正确，而 `workspaceId` 仍指项目创建时所用的工作区；`share` 对已关联到项目的工作区返回该项目。

### 密钥

账户的密钥对来自 `ctx.sync.secret(owner, 'project-offer/x25519')`，在每台持有账户密钥的设备上都可读取。内容密钥用标注为 `aeven-offer/content-key` 的 X25519 密封盒封装，因此为其他用途封装的密封盒不会被当作邀请密钥打开。读取通知时，若 API 缺少账户公钥则发布它，并把账户自己待处理的邀请封装给此后发布了公钥的收件人；因收件人更换了公钥而被 API 拒绝的封装会在下次读取时重试。

### 共同协作

`share` 创建一个 32 字节的项目密钥，用标签 `aeven-project/key` 把它封装给所有者自己的公钥，并用密钥的 id（`keyIdOf`，同步中转服务器比较的 id）记录项目。`projects`、`setRole`、`removeMember`、`cancelInvite`、接受邀请以及每次读取 `notifications` 都会列出调用者的项目；对于每个封装的密钥能用调用者的密钥对打开并与项目密钥 id 相符的项目，Host 把密钥封装给服务器在 `unsealed` 中列出的每个成员，并调用 `ctx.sync.joinProject(projectId, owner, key)`；对于本 Host 曾为调用者加入但已不再列出的每个项目，它调用 `ctx.sync.leaveProject`，当 Host 上没有成员再同步它时，这会删除设备上的副本。因此，新成员发布公钥后，只要持有密钥的成员的任何一台设备读取了列表，新成员就开始同步。所有者或管理员的 Host 还会把密钥封装给每个受邀账户已有公钥的待处理邀请，因此该账户一接受就能读取项目；当项目中的某个账户仍缺少密钥时，中转服务器会发送 `sync/projects` 事件，让每个已连接成员的 Host 读取列表。

该服务用 `IdentityUsers.registerProjectRoles` 注册每个项目成员的角色（取自本设备上任一成员最近一次读取的列表），并以每个账户已链接工作区所属的项目回答 `workspace/shared-project`，因此在那里创建的会话属于该项目。它还用 `IdentityUsers.registerProfiles` 注册每个列出成员的名字和头像，因此共享聊天能显示每条消息的发送者。Host 启动时两者都为空，在第一次读取列表时填充，头像菜单在每次启动和登录时都会读取；在此之前共享会话显示为不存在。被移出项目的成员会在本设备上任一成员下一次读取列表时失去其角色。每次列表读取都保存在 `knownPath` 中，每个账户一个文件并整体替换；启动的 Host 在处理任何请求之前，按读取的先后从这些文件取得角色和资料，如同实时读取一样，因此列出某项目的最新读取决定其成员，而某账户不再列出某项目的读取会把该账户从中移除，这样成员在重启后的第一个请求起就能访问其项目的对话。每个账户还保留自己上次读取时在每个项目中持有的角色，其他账户的读取不会改变它，启动的 Host 从该账户的 `knownPath` 文件取得它，因此即使所有者的读取在前，该成员自己的下一次读取也会发现它离开的项目。随后该成员的副本被移除：项目的对话从其工作区取出，仍归其他成员所有；该成员在那里的私人对话由写入它们的设备以该成员身份通过 `session.move` 移到其“对话”下（移动被拒绝时随工作区归档）；工作区被删除，接受邀请时在其 Aeven 文件夹下创建的文件夹也一并删除。

对每个已加入的项目，Host 用 `PUT /api/projects/:id/peers` 登记本设备的文件同步对等 id（Host 有文件同步时为 `ctx.fileSync.peerId()`）。它还把列出的成员角色写入项目的 `project/members` 文档，把列出的设备写入其 `file-sync/peers` 文档，并删除不再列出的成员的设备；这在每次读取列表后以及作用域持有密钥后的 `sync/project-status` 时进行。一次列表读取最多同时处理 `projectConcurrency` 个项目，因此一个慢的项目不会拖住其他项目。Host 还会扫描账户的每个项目文件夹中其应用的 `.env` 文件：`share` 时立即扫描，之后每个 `siteLinkIntervalMs` 至多一次，并用 `PUT /api/projects/:id/sites/:siteId` 把账户拥有的每个应用站点链接到项目；此后，只要站点所有者仍是成员，Aeven API 就让项目所有者、管理员和成员像站点所有者一样处理该站点及其数据库。账户的 `workspace/shared-projects` 文档把每个项目链接到一个工作区：`share` 用项目的作用域链接所有者的工作区；接受邀请会在 Aeven 文件夹的 `Projects` 文件夹下创建一个空的文件夹工作区，位于以项目名称命名（`name`、`name 2`、……）的第一个缺失或为空且不被账户任何工作区持有的文件夹中，因此重新加入时会再次使用先前成员身份留下的文件夹，并在任何设备持有密钥之前、在文件同步看到该工作区之前只用项目 id 链接它，否则文件同步会把成员自己的标记写入项目文件夹；之后读取列表时会补上设备加入的作用域，并删除账户已不在其中的项目的链接。文件夹在 Host 回答邀请之前创建并链接，因此新成员或其他成员的任何列表读取都不会先于显示项目对话的文件夹得知该成员身份；回答失败时会删除链接、工作区以及它创建的文件夹。账户的列表读取与接受时的链接和回答逐个运行，因此读取不会删除 Aeven API 尚未为该账户列出的项目的链接。工作区链接或其项目角色的每次变化都会发出 `workspace/sharing`，并带上可达范围发生变化的账户：链接变化时为两个项目的每个成员，否则为每个被授予、变更或移除角色的成员。在没有 Aeven 文件夹的 Host 上，或账户的文档尚未就绪时，接受邀请会以 `unavailable` 被拒绝并保持待处理。

`shareChat` 共享单个对话。调用者在共享工作区中、尚不是项目对话的对话会就地成为项目对话：`sessionController.move({ shared: true })` 移入其所在的工作区，以新的 id 复制完整日志并带上该工作区的项目。调用者在托管内置工作区之外的其他对话则在不共享工作区的情况下共享，已共享的对话返回其项目。对于不共享工作区的对话，它在 `chatFolder` 下创建一个隐藏的文件夹工作区，以及一个以标题命名、类型为 `chat` 的项目，像 `share` 一样加入并关联它，再用 `sessionController.move({ shared: true })` 把对话移入该工作区，因此副本带有项目和新的 id。任一步失败时，它解除工作区关联，离开并丢弃项目（`DELETE /api/projects/:id`，servers/node 在所有者是唯一成员时允许），并删除工作区及其文件夹；正在运行回合的对话返回 `busy`。接受对话项目的邀请会在成员的 `chatFolder` 下创建同样的隐藏工作区，工作区列表则把与隐藏工作区关联的项目的对话显示在内置的“对话”工作区下。`chatSharing` 在共享前对对话所有者、在共享后对对话项目的每位成员返回 `shareable`；成员对话框只让所有者和管理员更改角色和发出邀请。邀请项目成员加入其某个对话会返回 `already-member`，对话框将其视为已完成，因为成员能读取项目的每个对话。

当写入共享项目对话的设备记录一条成员写的消息（呼叫 Æven 的消息或写给其他成员的消息）时，服务找出它提到的成员：除作者外，名字（按项目成员列表）作为独立词跟在 `@` 后面的每个成员，不区分大小写（`mentionedMembers`）。它以作者的凭据把这些成员连同对话的 id 和标题报告给 `POST /api/projects/:id/mentions`，Aeven API 为每人保存一条通知并推送到其设备。其他设备对话的副本和重新发送的消息不报告任何内容。读取通知时带上 `include=mention`，旧版 Host 不会发送它，因此 API 只向认识这种类型的 Host 列出提及。

### 项目简介、对话记录和第一个对话

通过邮箱发送副本或转让前，Host 按从新到旧读取发送者可访问的工作区对话，让模型把 `PROJECT-BRIEF.md` 写进发送者的文件夹（[`src/brief.ts`](src/brief.ts)）：项目是什么、如何构建和运行、做过的决定和未决事项，使用对话的语言，依据最多 `briefInputBytes` 的最新消息。调用使用 `briefRoute`，否则使用最新对话的路由，用途为 `project-brief`，费用记在发送者账上；调用失败或超时时保留文件夹中已有的简介，副本照常发出。简介整体替换该文件，因此副本和项目同步都不会读到写了一半的简介。发送者保留该文件并可编辑；下次发送会重新写入。工作区文件正在同步、存在冲突或已暂停，或工作区已移动或更换所有者时，发送以 `unavailable` 被拒绝，并在打包、上传和发信前再次检查；打包读取期间发生变化的文件也会使发送被拒绝。`chats` 中的每个对话作为 `Chats from <name>/<对话标题>/transcript.md` 发出，包含人的消息和 Æven 的回复，不含推理、工具调用和插件上下文，图片放在旁边（[`src/chats.ts`](src/chats.ts)）；指定的对话不属于该工作区时，发送以 `session-not-found` 被拒绝。对话记录和简介只包含发送者在每个对话中能读到的内容：在隐藏早先历史的共享项目对话中不含发送者加入之前的历史，不含已删除或被移除通知替换的消息，编辑过的消息取最后一次编辑。附件存储中已不存在的图片连同其链接一起省略，对话照常发出。接受时先从通知中读出发送者的名字，把文件导入新文件夹并登记其工作区，然后才答复报价，因此已提交的转让在答复丢失后仍保留文件；API 拒绝答复时移除该工作区及其文件夹。同一报价的接受正在进行时，第二次接受等待它完成。然后在新工作区中创建一个对话，追加带有副本应用页面和文档的 `project-offer/received` 供“已创建”列出，用项目名命名对话，并发送一条插件通知，Æven 据此用接收者的额度介绍项目并提出设置其应用；是否发布仍由接收者决定。对话无法开启时，已接受的副本保持不变。

### 源码地图

| 文件 | 职责 |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `ProjectOfferService`：配置、`projectOffer` Remote、密钥与封装 |
| [`src/bundle.ts`](src/bundle.ts) | 从文件夹构建加密数据包（可替换和添加文件），并把数据包导入新文件夹 |
| [`src/app-copy.ts`](src/app-copy.ts) | 在应用的 `.env` 中找到数据库引用，去掉数据库行，并给出副本和转让文件的名称 |
| [`src/mentions.ts`](src/mentions.ts) | 找出共享对话中一条消息用 `@` 加名字提到的成员 |
| [`src/chats.ts`](src/chats.ts) | 读出对话日志中人能看到的消息，写出对话记录，以及撰写简介所依据的文本 |
| [`src/brief.ts`](src/brief.ts) | 用一次模型调用写出 `PROJECT-BRIEF.md` |
| [`src/api.ts`](src/api.ts) | `/api/offers`、`/api/projects`、`/api/account-key`、`/api/notifications` 和 `/api/app-databases/copies` 客户端，以及 API 拒绝到失败代码的映射 |
| [`src/types.ts`](src/types.ts) | Remote 请求、值和失败类型 |
| — | 不发布运行时不变量配套；邀请只存在于 Aeven API 上，Host 没有可供核对的第二个观测。 |

</details>

-----

<a id="model-experience"></a>
## 模型体验

### 收到的副本的第一个对话

#### 模型看到的内容

对话以一条插件通知开始：谁发来了哪个项目的副本，其文件就是该对话的文件夹；副本带有时，先读 `PROJECT-BRIEF.md` 以及对话记录所在位置；用几句话介绍项目；副本含有应用时，提出设置其数据库和预览，是否发布仍由本人决定。`project-offer/received` 只写入日志，从不进入请求。

#### Token 影响

一条简短的用户角色通知保留在新对话中，直到常规压缩替换或移除这段历史。

#### KV Cache 影响

该通知开启新对话，因此它建立而非失效该对话可复用的请求前缀。

### 项目简介

#### 模型看到的内容

一个独立于任何 Session 的请求：固定的系统提示要求写出 `PROJECT-BRIEF.md`，以及一条用户消息，其中按从新到旧列出项目的对话，以 `## Chat: <标题>` 标题下的 `作者: 文本` 行呈现，最多 `briefInputBytes`。

#### Token 影响

每次发送花费一个请求：最多 `briefInputBytes` 的对话文本加上最多 `briefMaxTokens` 的输出；任何对话的历史都不增加。

#### KV Cache 影响

无；该请求与任何对话都不共享前缀。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **共享对话的 id 会改变一次**：单独共享对话会把它移入其项目，从而得到新的 id，因此共享前的对话地址不再能打开它（[项目共享笔记](../../../.agents/notes/proposed/feature/2026-12-11-give-copy-and-share-projects.zh.md)）。
- **只有带数据库的应用可共同拥有**：站点通过其应用 `.env` 中的数据库引用找到，因此没有数据库的站点仍只属于其所有者。
- **关机时被移除**：成员被移除时处于关机状态的 Host 会在磁盘上保留项目文档的副本，因为它不会再次加入该作用域来离开它。
- **仅文件夹和应用**：副本携带工作区文件夹以及每个应用的数据库结构和函数列表；转让还会转移应用的站点和数据库。工作区的对话和密钥的值永远不会转移，`.env` 未指向数据库的应用在转让中不保留站点。
- **等待成员**：在任何成员的 Host 封装密钥之前加入的账户，要等其中一台 Host 在线后才能看到项目。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
