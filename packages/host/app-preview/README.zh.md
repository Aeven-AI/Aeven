---
description: "把对话的工作区作为私有站点在其专属 Web 源上提供，用于 Files 窗格的页面预览：每个对话一个站点名，由已登录应用发放的授权打开，并通过声明凭据的 service worker 读取；没有 service worker 时使用 cookie。"
kind: "package-reference"
---

# @aeven/host-app-preview

[English](README.md) | 中文

## 概述

Files 窗格把 HTML 文件显示为渲染后的页面。`avn-host-app-preview` 从专属的 Web 源提供该页面，例如 `https://olivier-white-3f9a1c2e.aeven.app/cv/cv.html`，因此它作为普通网页运行，具备存储、历史记录和同源请求。每个对话有一个站点，其根目录是对话的工作区根目录。只有对话的所有者能读取它，并且只能通过已登录的应用：在所有者发布站点之前，单凭地址打不开任何内容。发布之后，所有人都在同一地址读取已发布页面所在文件夹的副本，所有者则继续读取工作区。配置了 Aeven API 时，它还为每个应用网站提供专属的云数据库，模型通过 `app_database` 工具管理它。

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

在许多账户通过 HTTP 访问、并有一个通配符主机名指向它的 Host 中组合本插件。它注入 `webServer`、`connection`、`workspaceFiles` 和 `fs`，并在 Host 进行身份验证时读取 `identityUsers`。

### 最小配置

```yaml
- id: app-preview
  name: '@aeven/host-app-preview'
  config:
    origin: https://{name}.aeven.app
    frameAncestors: [https://chat.aeven.io]
    registryFile: !!js avnHomePath('app-preview', 'sites.json')
    publishDir: !!js avnHomePath('app-preview', 'published')
```

只有 [`avn-hosted-app`](../../bundle/hosted-app/README.zh.md) 挂载这一行。它从 `AVN_HOSTED_PREVIEW_ORIGIN` 取得 `origin`，该变量未设置时这一行保持禁用。Host 前面的代理必须把该模式的每个主机都转发给 Host，并保持 `Host` 头不变。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `origin` | 必填 | 站点地址，`{name}` 处填入站点名。站点名必须是主机的第一个标签，或位于以 `--` 结尾的前缀之后并结束该标签，例如 `https://p--{name}.aeven.app`。站点名都不含 `--`，因此带前缀的主机不会被读作同一域名下另一个站点的公开主机。 |
| `frameAncestors` | `[]` | 除站点自身外，可在框架中嵌入站点的源；为空时任何页面都可以嵌入它。 |
| `registryFile` | 必填 | 保存每个对话站点名的文件。 |
| `grantTtlMs` | `60000` | 授权可兑换为凭据的时长。 |
| `credentialTtlMs` | `43200000` | 凭据在最后一次续期之后可打开其站点的时长。使用会为它续期，所以只有读者这么久没有再来时它才过期；受邀读者的凭据从不续期。 |
| `credentialRenewEveryMs` | `3600000` | 同一凭据两次续期之间的最短间隔，它限定了 `credentialsFile` 的写入频率。 |
| `credentialsFile` | 无 | 跨重启保存凭据的文件，每个凭据以其令牌的 SHA-256 为名保存，绝不保存令牌本身。未设置时，重启会使所有凭据失效。 |
| `maxFileBytes` | `64 MiB` | 站点提供的最大文件；更大的文件以 `413` 拒绝。 |
| `publishDir` | 必填 | 已发布副本的目录，每个站点一个文件夹；`<name>/current` 链接到正在提供的副本。 |
| `maxPublishBytes` | `256 MiB` | 可发布的最大文件夹。 |
| `maxPublishFiles` | `5000` | 一个已发布副本最多包含的文件数。 |
| `leftOutFolders` | `['node_modules']` | 发布时排除的文件夹，站点的页面、脚本和样式表引用的文件除外。 |
| `copiesDir` | 无 | 存放各账户的页面文件夹副本及其站点记录的目录，每个账户一个文件夹，经 `fileSync` 与该账户的其他设备共享。未设置时不保存也不读取副本，各 Host 各自保留自己的站点。 |
| `keepCopies` | `false` | 本 Host 在页面于此打开或被列出时是否保存其文件夹的副本，并为该账户的其他设备发布它持有的文件夹；需要 `copiesDir`。桌面 bundle 会开启；托管 Host 只读取副本。 |
| `forwardAckMs` | `15000` | 不持有页面文件夹的 Host 等待持有它的设备开始其所请求发布的时长。超时后，作为文件提供的页面从其副本发布；项目的发布失败。 |
| `receiveMs` | `5000` | 发布在以本机现有内容继续之前，等待账户其他设备已发送内容（例如其中一台刚更改了该页面）的最长时间。 |
| `forwardTimeoutMs` | `600000` | Host 等待另一设备为它开始的发布结束的时长。 |
| `forwardPollMs` | `500` | 等待另一设备发布的 Host 读取其应答的间隔。 |
| `requestPollMs` | `2000` | 保存副本的 Host 查找其所持有文件夹的发布请求的间隔；文件同步报告副本文件夹变化时也会查找。 |
| `uploadConcurrency` | `8` | 一次发布中同时发送到 Aeven API 的文件数。 |
| `databaseTimeoutMs` | `90000` | 一次 `app_database` 调用 Aeven API 的时间预算；它覆盖 API 允许应用数据库 owner 运行的最长迁移。 |
| `devServers` | `false` | 文件夹中含 Vite 或 Expo 项目的站点是否通过项目的 `dev` 脚本预览，并发布其 `build` 脚本写出的内容。[`avn-web-app`](../../bundle/web-app/README.zh.md) 启用它；托管行保持关闭。 |
| `devServerStartTimeoutMs` | `120000` | 开发服务器打印其应答地址之前可用的时长。 |
| `installTimeoutMs` | `300000` | 手机应用在设备上打开且其文件夹没有依赖包时，安装依赖包可用的时长。 |
| `devServerIdleMs` | `15000` | 没有预览连接且没有请求时，开发服务器继续运行的时长；在此时间内再次打开的应用无需等待启动。[Web 捆绑包](../../bundle/web-app/README.zh.md)将其保留十分钟。 |
| `maxIdleDevServers` | `2` | 没有预览连接时最多保留运行的开发服务器数量。 |
| `currentBuildFiles` | `5000` | 判断应用在 `dist` 中的构建是否比其源码更新时最多读取的源文件数；这样的应用显示该构建，而不启动开发服务器。设为 `0` 时，每个应用都启动开发服务器。 |
| `devCacheDir` | 未设置 | Expo 存放已编译文件的绝对目录。未设置时 Expo 使用系统的临时文件夹，macOS 会在三天后清理其中的文件。由 [`avn-web-app`](../../bundle/web-app/README.zh.md) 设置。 |
| `devCacheBytes` | `536870912` | `devCacheDir` 中最多保留的字节数；超过后，在没有 Expo 开发服务器运行时删除最久未使用的文件。 |
| `devServerGraceMs` | `3000` | 停止开发服务器或构建时，SIGTERM 与 SIGKILL 之间的时间。 |
| `devServerOutputBytes` | `16384` | 开发服务器或构建失败时，为其日志条目保留的输出最多字节数。 |
| `openInApplications` | `false` | `POST /api/app-preview/open-in` 是否在本 Host 所在桌面的浏览器中打开页面的预览地址，供 Files 窗格的“打开方式”菜单使用。[`avn-web-app`](../../bundle/web-app/README.zh.md) 启用它。 |
| `routeScanFiles` | `2000` | 为路径胶囊列出的地址最多读取的文件数：应用的源文件，或普通站点的页面。 |
| `phoneOpenTimeoutMs` | `300000` | 手机应用在模拟器上打开最多允许的时间；设备上的第一个应用还会在其中安装 Expo Go。 |
| `phoneBuildsDir` | 未设置 | 存放手机应用构建的绝对目录，每个应用一个包含原生项目的文件夹。未设置时此 Host 不构建。需要 `devServers`；[`avn-web-app`](../../bundle/web-app/README.zh.md) 会设置它。 |
| `phoneBuildTimeoutMs` | `2700000` | 手机应用一次构建最多允许的时间；电脑上的首次构建会下载 Android 或 Apple 的库。 |
| `phoneDownloadMs` | `900000` | 手机可从这台电脑下载已完成的 Android 构建的时长。 |
| `androidArchitectures` | `['arm64-v8a']` | 用于手机的 Android 构建支持的处理器类型，使用 Android 的名称；每增加一种都会增加构建时间和体积。用于 Google Play 的构建支持全部类型。 |
| `serveBuilds` | `false` | 在不运行开发服务器的 Host 上，文件夹中含 Vite 或 Expo 项目的站点是否提供项目最近一次构建写出的内容；与 `devServers` 互斥，两者都启用时加载失败。[托管 bundle](../../bundle/hosted-app/README.zh.md) 启用它。 |
| `phoneFileCommand` | `[]` | 在发起请求的账户的监狱中，为当前文件夹内的手机应用制作 Android 文件的程序及其参数；文件的位置作为最后一个参数追加。为空时，启用 `serveBuilds` 的 Host 不制作该文件。需要 `serveBuilds` 和 `phoneFilesDir`，缺少时加载失败。 |
| `phoneFilesDir` | 未设置 | 在可下载期间存放这些文件的绝对目录。 |
| `maxPhoneFileBytes` | `209715200` | 此类文件的最大字节数。 |
| `versionsDir` | 不设置 | 存放每个站点文件夹早期版本的目录，供“早期版本”列出和恢复。不设置时不保留版本。两个 bundle 都设置为 `avnHomePath('app-preview', 'versions')`。 |
| `maxVersions` | `30` | 每个站点保留的版本数；最旧的先删除。 |

<a id="understand-the-implementation"></a>
## 理解实现

### 打开站点

1. 应用把 `{ sessionId, path }` 发送到 `POST /api/app-preview`。Host 通过工作区文件服务以调用者身份查找该文件（因此另一账户的对话应答 `404`），并应答 `{ origin, url, grant, published? }`。从文件系统根写起、且位于对话工作区内的 `path` 按其相对于工作区的路径读取，因此无论调用者如何指明页面，一个文件夹只有一个站点。授权只能使用一次，有效期为 `grantTtlMs`。
2. 应用在框架中加载 `url`，即页面自身的地址。浏览器的 service worker 若持有该站点的有效凭据，就立即加载页面，第 2、3 步不再执行。没有有效凭据时，导航会以 `404` 状态收到入口文档，除非已发布副本应答该地址。在自行提供已发布副本的 Host 上，已发布站点的 `url` 是入口地址 `/__aeven/enter?to=<page path>`，它总是应答入口文档，因此所有者读到的是工作区而不是副本。在框架中时，入口文档通过 `postMessage` 向应用请求授权；由应用在单独的标签页中打开时，它从 `#__aeven_grant=` 地址片段中取得授权。
3. 入口文档在授权到来之前就在 `/__aeven/sw.js?v=<version>` 注册 service worker，把授权交给它，然后重新加载该地址。版本是 worker 文本的哈希，入口文档等待该版本的 worker，因此运行旧 worker 的浏览器会先安装这一个。worker 在这次加载中以 `X-Aeven-Preview-Grant` 请求头声明授权，Host 以页面作答，并在 `X-Aeven-Preview` 响应头中给出该授权换得的凭据：让读者进入不需要单独的请求。worker 读不到重定向的响应头，所以被 Host 或开发服务器重定向的加载不会用掉授权，worker 会在重定向指向的地址再次声明它。
4. service worker 在站点源的每个请求中以 `X-Aeven-Preview` 请求头声明凭据。Host 提供路径所指的工作区文件，按 `/api/workspace-file` 的读取规则以所有者身份解析。没有 service worker 的浏览器（例如 iPhone 应用的网页视图）把授权发送到 `/__aeven/grant` 并请求一个 cookie：`HttpOnly`、`SameSite=Lax`，且只属于该站点的主机。Host 只在请求的 `Sec-Fetch-Site` 为 `same-origin` 或 `none` 时把它当作该请求头读取，并在请求到达开发服务器之前将其移除。框架必须位于该站点自身源的文档中，因为这类网页视图不会为另一个站点的框架保留 cookie。

没有有效凭据的请求，无论站点名已分配还是从未分配，都得到相同的 `404`。授权保存在内存中。凭据保存在 `credentialsFile` 中，所以 Host 重启之后读者的浏览器只凭页面的请求就能打开站点；没有该文件的 Host 把凭据保存在内存中，重启会使其失效，入口文档在下一次导航时获取新凭据。没有有效凭据（Host 已不再持有的凭据，或没有凭据）的读取请求，只要其地址指向页面（根目录、文件夹、HTML 文件，或最后一段没有文件扩展名），无论 service worker 是否把它标记为导航，都会收到入口文档；其他地址收到普通的 `404`。

### 站点提供什么

地址路径即相对于工作区的路径；文件夹地址提供其 `index.html`，不带末尾斜杠的文件夹地址重定向到带斜杠的地址。含 `..` 段、反斜杠或 NUL 的路径不指向任何文件。响应携带 `X-Content-Type-Options: nosniff`、`X-Robots-Tag: noindex, nofollow`、`Referrer-Policy: no-referrer`、带实体标签的 `Cache-Control: private, no-cache`，以及已配置时的 `frame-ancestors`。Cloudflare 会移除它转发的每个 HTML 应答的 `ETag`，因此页面还以 `X-Aeven-Preview-Tag` 声明其标签；service worker 保留最近加载的 20 个页面并以该标签询问，未变化的页面无论多大，只需一次很小的请求即可打开。单个字节范围以 `206` 应答。只提供 `GET` 和 `HEAD`。

每个 HTML 响应都会在文档自身的脚本之前加入一个指向 `/__aeven/page.js?v=<version>` 的 script 元素；version 是脚本文本的哈希，该地址以 `Cache-Control: public, max-age=31536000, immutable` 应答，因此再次加载页面时不必等待该脚本。在应用的框架中，该脚本在 body 上以零特异性的 `overflow-x: hidden` 隐藏页面的水平滚动条，页面自己设置的 overflow 会覆盖它。它在文档解析完成时通知嵌入它的应用，并把指向站点其他 HTML 页面的链接点击交给应用，由应用在窗格中打开该文件。与链接比较的页面是文档加载时的文件：在不指向文件的路由（如 `/prices`）加载的构建应用就是站点的 `/index.html`，因此 `/#treatments` 这样的链接由它自己的路由处理。

### 在不持有其文件夹的设备上打开页面

在桌面端制作的页面，即使该桌面已关闭，也能在 Aeven Web 和该账户的其他桌面上打开。开启 `keepCopies` 后，持有页面文件夹的 Host 会把预览它时加载的每个文件存入 `copiesDir/<owner>/`：文件夹中位于 `leftOutFolders` 和点开头条目之外的文件，以及其页面、脚本和样式表引用的 `leftOutFolders` 文件，查找方式与发布相同；构建输出中以根开头的引用还会从该输出算起，Expo 把各包的图片和图标字体放在那里（`dist/assets/node_modules`）。`pages/<key>.json` 按文件在文件夹中的位置列出文件，`files/<xx>/<sha256>` 把每个文件的字节保存一次；存储名不含文件自身路径的任何部分，因此文件同步中排除 `node_modules` 或 `build` 的规则对它不起作用。副本在页面于此打开时、Created 列表在此找到该页面时（`appProjects.keepCopy`）、其对话的一轮结束时（`agent/status` `idle`）以及 Files 窗格更改其文件夹中的文件时（`workspace-files/changed`）保存，受 `maxPublishBytes` 和 `maxPublishFiles` 限制；超出的文件夹不保存副本，并只记录一次警告，直到它再次被保存。自上次列出文件夹以来文件系统版本未变的文件沿用其哈希，不再读取。列表记下保存它的设备，即 `sessionHandoff` 的 `device`。`fileSync` 以 id `page-copies-<owner 的哈希>` 共享账户的文件夹，在账户的应用加载时开始，并标为 `derived` 文件夹：两台设备对同一文件夹的列表中保留较新的一个，不保留冲突副本。只有当工作区文件服务在某个站点路径上找不到任何内容时，Host 才从副本提供该路径，因此同步时缺少 `node_modules` 的文件夹仍提供自己的文件，并从副本取得包文件。共享项目的对话把副本存放在 `copiesDir/project-<id>/` 下，供每位成员的设备使用；由创建者保存时，也存放在创建者的账户下，供较早版本的设备使用；同一文件夹的多份副本中读取最后保存的一份。副本只为其所属账户读取，项目的副本只为可以访问该对话的读者读取。本机最后一位成员离开项目时（`sync/project-left`），其副本文件夹和版本文件夹停止共享。在设置了 `apiUrl` 且不持有该文件夹的 Host 上，副本的所有者也能发布、更新、重命名和取消发布页面的站点。`sessionHandoff` 报告保存副本的设备在线时，那里的发布转交给该设备：Host 把指明该设备的 `requests/<key>.json` 写入账户自己的副本，让文件同步立即发送它，并以 `202` 应答 `{ forwarded: true, device }`，即该设备的名称；之后 `POST /api/app-preview/progress` 在 `forwarded` 中应答状态 `running`、带站点的 `published` 或带错误的 `failed`。写下副本且仍持有该文件夹的设备以该账户身份按文件当前的样子发布它，并把应答写入 `results/<key>.json`；它在文件同步报告副本文件夹变化时以及每隔 `requestPollMs` 查找请求。在 `forwardAckMs` 内未开始的设备失去该请求：作为文件提供的页面随后从副本发布（除非另一台设备刚更改的文件在此仍然缺失），把副本的文件发送到账户目录；项目以 `desktop-unreachable` 失败。设备不在线时，作为文件提供的页面立即从副本发布，项目以 `409` `{ error: 'desktop-offline', device }` 拒绝，发布对话框据此显示需要打开的设备。取消发布会撤回设备尚未开始的请求，对已开始的请求应答 `409` `publishing`。

同一文件夹中的 `sites/<key>.json` 保存各文件夹的站点在某台设备上的记录：名称、标识符、已发布副本以及最近一次重命名、发布或取消发布的时间。同样的记录也是账户或共享项目的同步文档 `app-preview/sites` 的条目，它无需等待文件即可携带发布、重命名或取消发布，并使已移除的站点保持移除；这些文件保留给较早版本的设备。账户同步一开始服务某个作用域、其文档或存储的文件发生变化、账户的应用加载时以及页面打开之前，Host 会把自己的站点与存储的站点对齐：只有其他设备记录过的文件夹在此获得那个站点；同一站点的两份记录以较晚的更改为准，更改相同时以知道账户目录持有该名称的那份为准；同一文件夹的两个不同站点以已发布的为准，否则以较早的为准，另一个被替换，其名称不再分配。共享项目的对话在页面打开、暂存、发布、重命名或取消发布之前，会对齐项目的记录、创建者的记录以及当前操作成员的记录；无论记录属于哪个账户，都与此 Host 为该文件夹保存的记录比较，因此成员未发布的站点绝不会取代已发布的站点；被采纳的站点归对话的创建者所有。因此该账户的每台设备对每个文件夹都显示同一个站点、同一个名称和同一个发布状态，发生变化时 `app-preview/published` 会通知已打开的页面和 Created 列表。

在另一台设备上制作的应用会带着源代码和最后一次构建到达，但不含其依赖包。启用 `devServers` 时，页面立即显示该构建并同时安装依赖包，安装完成后由开发服务器接管；构建则会先安装依赖包。项目自发布以来是否有更改只按源代码判断，因此构建它的设备与提供其构建的设备结论一致。启用 `serveBuilds` 的 Host 若其构建早于源代码，会请保存该文件夹的桌面端发布，而不是把较早的构建放到线上。文件同步的冲突副本不会被提供、发布或保存到版本中。

### 发布

带 `{ sessionId, path }` 的 `POST /api/app-preview/publish` 把该页面所在的文件夹复制到 `publishDir/<name>/<version>/`，排除名称以点开头的条目以及文件夹自身不包含的任何内容，然后通过一次重命名把 `current` 链接切换到新副本，并删除较旧的副本。超出 `maxPublishBytes` 或 `maxPublishFiles` 的文件夹，或含有 Host 因过大而无法读取的文件（`file-too-large`）的文件夹应答 `413`，此前提供的副本保留。同一站点已发布副本的更改按请求的顺序依次进行。代码、页面或数据中含有凭据（如 Stripe 密钥、私钥或数据库服务密钥，见 [`src/credentials.ts`](src/credentials.ts)）的文件夹，在发送任何内容之前应答 `422` 与 `holds-credential`，因为所有人都能读到它；为页面而设的密钥可以通过。拒绝说明文件和凭据种类，绝不给出其值。发布会先取得账户其他设备已发送的内容，最多等待 `receiveMs`。当另一台设备刚在该对话中更改的文件尚未到达本机时，本机不会发布任何内容：该设备已连接且保存了该文件夹的副本时，发布转交给它；否则，该设备已连接时，发布应答 `504` 与 `timeout`；未连接时，应答 `409` 与 `desktop-offline` 及其名称。再次发布会整体替换副本；`POST /api/app-preview/unpublish` 删除它，地址重新变为私有。应用的索引页面按会话把读者已发布站点的文件夹作为 `__AVN_PUBLISHED_SITES__` 全局变量携带，因此 Files 窗格从首次渲染起就把页面标为“已发布”。窗口重新获得焦点或重新可见时以及发布对话框打开时，窗格会再次请求打开路由，因此账户另一台设备所做的发布、更新、重命名或取消发布会在此显示。

发布时记录文件夹文件的摘要：按位置排序后，发布所列出的每个文件的位置与哈希的 SHA-256。本 Host 在发布时构建的项目改为按其项目文件夹列出，因为只有该构建写出要发送的内容。发布对话框打开时发送的带 `{ sessionId, path }` 的 `POST /api/app-preview/stage`，为账户目录提供的站点提前开始发送文件，并应答 `{ staged, changed }`：`changed` 表示文件夹的文件给出的摘要是否与已发布副本的不同；对没有记录摘要的站点或超过上限的文件夹为 `null`。当 `changed` 为 `true` 或 `null` 时，对话框提供“更新应用”；回答未到或为 `false` 时，提供打开已发布地址的“访问应用”。

`tools` 服务存在后，本包会注册 `publish_app` 工具：它通过与路由相同的发布流程（包括项目的构建）替换模型所指应用文件夹的已发布副本。它只发布已有已发布副本的站点，从该副本发布时所用的页面发布，并应答访客读取的地址；对没有已发布副本的站点，它什么也不发布，并说明首次发布由本人在预览中完成，因为首次发布会给应用一个公开地址。每次调用都会先请本人批准：`Publish the app "<app>": everyone who opens its address sees this version.`。它不提供在本会话其余时间内有效的授权，因此每次发布都由本人决定；`never` 审批策略也仍会询问。

`phone_app` 工具（[`phone-app-tool.ts`](src/phone-app-tool.ts)）在对话中完成手机应用“安装”和“上架”窗口所做的事。`install` 和 `launch` 为 `ios` 或 `android` 启动与其按钮相同的构建，并通过 `workspaceFiles.showPhoneApp` 在聊天旁打开该窗口；`status` 说明各构建的状态以及商店页面还缺什么。没有图标的应用不会构建。把应用发送给 Apple 的调用会先询问本人：`Build the app "<app>" for iPhone and send it to your App Store Connect.`。输入 App Store Connect 密钥、在那里添加应用以及提交审核仍由本人完成。

`app_database` 的 `call_for_sender` 动作供 WhatsApp 消息唤醒的 Bot 使用。它调用一个带 `sender` 参数的数据库函数，用 `ctx.automations.visitorOf` 给出的写信人号码填入该参数，并把模型的 `values` 作为其他参数传入；在其中指定 `sender`，或在任何其他对话中调用，都会失败。因此由函数自己决定写信人可以读取或更改什么，写信人的任何文字都无法指定另一个人。

带 `{ sessionId, path }` 的 `POST /api/app-preview/source` 应答该页面所在文件夹的 zip，供 Files 窗格的“下载源代码”使用；应用的页面以它代替“下载文件”。压缩包内是一个以站点文件夹命名的文件夹，包含除名称以点开头的条目（如 `.env`）、`leftOutFolders` 所列文件夹和应用构建输出之外的所有文件。`maxPublishFiles` 和 `maxPublishBytes` 像限制发布一样限制它，超出的文件夹应答 `413`。文件随下载读取压缩包的进度逐个读取。

未声明凭据的请求读取已发布副本：已发布文件夹内的地址以 `Cache-Control: public, no-cache` 和实体标签应答其文件，站点根目录重定向到已发布页面，其他所有地址按未发布站点的方式应答。已发布文件按写入时的原样提供，不加页面脚本。声明凭据的请求读取工作区，因此所有者在发布之前就能看到自己的编辑；声明的凭据若已不被 Host 持有，请求会被送往入口文档。

### 早期版本

设置 `versionsDir` 时，每一轮都会按该轮看到的样子保留其对话的每个站点：保留从该轮第一步开始，与模型作答同时进行，该轮的每次工具调用都会等待它完成，因此版本是该轮命令改动之前的文件夹，无论命令经由文件工具还是 shell 运行。一个版本包含源代码下载所含的文件；在启用 `serveBuilds` 的 Host 上还包含构建输出（包括 `.output`），因为预览显示的是该构建。`maxPublishFiles` 和 `maxPublishBytes` 约束版本，超出的文件夹不保留版本。自上次读取以来新鲜度标记未变的文件不会再次读取，与最新版本相同的版本不会保留。`versionsDir/<站点 id 的 sha256>/` 在 `kept/` 下为每个版本存放一个以其时间、作者和版本命名的空文件，在 `versions/` 下存放每个版本的文件哈希，在 `files/` 下存放每份内容（只存一次）；超过 `maxVersions` 的最旧版本连同只有它们列出的内容一起删除。每个名称都由内容决定，因此账户的各设备向同一个共享文件夹添加版本时，不会把同一文件写成不同内容，并且每台设备都列出所有设备的版本。早期构建的 `index.json` 及其冲突副本仍会被读取。

应用的页面在选项菜单中为整个应用提供“早期版本”。带 `{ sessionId, path }` 的 `POST /api/app-preview/versions` 按从新到旧列出页面文件夹的版本，与当前文件夹相同的版本除外；带 `version` 的 `POST /api/app-preview/versions/changes` 应答该版本中与当前文件夹不同的文本文件，构建输出除外；带 `version` 的 `POST /api/app-preview/versions/restore` 先读取该版本的文件，保留文件夹当前的样子，再通过 `workspaceFiles.restoreFiles` 写回该版本的文件并删除其余文件，因此恢复本身也可撤销，智能体的下一轮会像得知读者的保存一样得知它改动的源文件。若版本中有文件尚未从保存它的设备到达，则应答 `404` 且不作任何更改。只读文件策略或位于工作区之外的文件夹应答 `403`。

### 带开发服务器的项目

启用 `devServers` 时，若站点文件夹中有依赖 `vite` 且含 `dev` 脚本的 `package.json`，例如 Vite、TanStack Router 或 TanStack Start 项目，或有依赖 `expo` 与 `react-native-web` 且其 `dev` 或 `start` 脚本运行 `expo start` 的 `package.json`，该站点就不以文件形式提供。包管理器取 `packageManager` 字段指定的那个，否则取按 `pnpm-lock.yaml`、`bun.lock`、`bun.lockb`、`yarn.lock`、`package-lock.json` 顺序找到的第一个锁文件所对应的包管理器，再否则使用 npm。每次导航都会重新读取项目。没有 `index.html` 的项目文件夹（如 TanStack Start 应用）按其文件夹地址所代表的 `index.html` 路径打开、暂存、发布和取消发布；其他不存在的页面一律返回 `404`。

- 应用在 `dist` 中的构建比其全部源码都新时，显示该构建，不启动开发服务器（[`current-build.ts`](src/current-build.ts)）。锁文件、类型声明、`README.md` 和 `store.config.json` 不算源码。以下情况应用仍照常启动开发服务器：其 `dev` 脚本除 Vite 或 Expo 外还运行其他程序，其 Vite 或 Metro 配置写有代理、中间件或基础地址，某个依赖包可能自行应答请求或位于项目旁边，某个文件是 Expo 服务器路由，或构建带有自己的 service worker 或通过 import map 加载依赖包。构建的页面在 `/__aeven/follow` 保持一个 WebSocket；源码第一次变化时，本 Host 启动开发服务器，并在其应答后让页面从它重新加载。项目的开发服务器运行期间，其页面始终来自开发服务器。
- 打开应用的请求，或在没有服务器运行时第一个带凭据的请求，通过子进程服务启动 `dev` 脚本，并追加 `--port <free port> --strictPort --host 127.0.0.1`，然后等待输出打印出回环地址；实际使用的就是该地址，因此丢弃这些参数的脚本仍然可用。启动失败或超过 `devServerStartTimeoutMs` 时，会连同其输出末尾一起记录日志，站点改以文件形式提供。
- 所有方法的请求都会转发，去掉 `X-Aeven-Preview` 头并带上 `Accept-Encoding: identity`；HTML 应答会加入页面脚本。文件夹的 `index.html` 在该文件夹的地址 `/`（应用起始的路由）打开。
- 实时重载 WebSocket 通过主机路由的 upgrade 处理器到达开发服务器。它不携带凭据，因为 service worker 看不到它，所以只接受来自站点自身 `Origin` 的连接，并且只在该站点的开发服务器运行期间接受。
- 开发服务器在最后一个实时重载连接关闭且最后一个请求结束 `devServerIdleMs` 之后停止，因此在此时间内再次打开应用时它仍在运行。此类服务器超过 `maxIdleDevServers` 个时，先停止只被卡片图片使用过的，再停止最久未使用的；服务器在其页面最后一个请求结束 15 秒后才计入，因此仍在加载的应用不会为另一个应用而被停止。等待期间项目的依赖清单、锁文件、工具配置或 `.env` 文件发生变化的服务器会重新启动。打开应用的请求会启动其服务器，使其在页面框架加载的同时启动。`POST /api/app-preview/ahead` 在应用所在对话打开时更早地启动它，并让它编译页面及页面引用的脚本，对 Vite 还包括这些脚本导入的每个文件：Files 窗格给出读者在该对话中最后打开的应用。此类服务器在有页面使用之前，超过 `maxIdleDevServers` 时最先停止；以构建产物显示的应用不会启动服务器。卸载插件会停止所有开发服务器，中止没有请求等待的工作（保留副本、核对站点、为其他设备处理发布请求、发布前的传输），并在这些工作结束后才完成，因此之后不会再向 `copiesDir` 写入任何内容。
- 发布会运行 `build` 脚本，并发布 `dist`、`dist/client`、`.output/public`、`build` 中第一个含 `index.html` 的目录，以该文件作为页面。构建失败或没有写出这样的页面时应答 `422` 并记录日志，不发布任何内容。对这类站点，发布对话框不预先发送文件。
- 本机文件夹缺少页面引用的 `leftOutFolders` 文件时，发布、暂存和分享都从保留的副本中取用，因为账户文件同步不携带 `node_modules`。
- 发布到目录时，会为每个构建出的文件指明账户同步的项目副本中已存有它的位置：`public/` 下路径和大小相同的文件（Vite 构建会原样复制它），否则是构建输出中的该文件。API 在那里找到大小和哈希与声明一致的文件时直接采用，因此只上传同步文件夹中缺少的文件。
- 本插件为预览之外的读取方提供 `appProjects`。`projectAt(page)` 应答以本机磁盘上该页面为其 `index.html` 的项目，并附带其最新构建输出的 `index.html` 及该文件的修改时间；它只在 `package.json` 的修改时间或大小变化时重新读取该文件，且在 `devServers` 关闭时同样应答。`lend(project)` 启动或复用项目的开发服务器，并在调用方释放之前应答其回环源；释放后的服务器会为应用的下一次打开等待 `devServerIdleMs`，有借用未归还期间不会停止。`devServers` 关闭时，`lend` 应答 undefined。`published(sessionId, paths)` 根据内存中的站点注册表应答某页面所在文件夹的站点是否有已发布副本；页面可以以工作区路径、绝对路径或二者同时给出。`shareSite(sessionId, path, account, signal)` 把页面所在文件夹（先按发布的方式构建）发布到一个供共享链接使用的独立站点，并应答 `{ url }`，即页面在该站点的地址；站点的名称和标识由账户、会话和文件夹派生，因此再次共享同一页面会替换该副本。页面自身的站点、记录及其发布状态保持不变，共享站点不保留也不同步任何记录。本 Host 不持有其文件夹的页面，从另一台设备为它保留的副本发布；其中的项目从保留的构建输出发布。`keptPage(sessionId, path, account, signal)` 在账户可以访问其会话时，应答这类页面本身的大小和读取器；对没有页面文件的应用，则应答其构建写出的页面，首次构建之前大小为 0。Aeven API 没有该账户的登录时应答 `{ refused }` 为 `signed-out`，账户无法读取页面时为 `not-found`，超过 `maxPublishBytes` 或 `maxPublishFiles` 时为 `too-large`，构建失败时为 `build-failed`，没有 `apiUrl` 或 API 以其他原因拒绝时为 `unavailable`。
- 文件夹中没有 `node_modules` 的项目（例如账户的另一台设备创建的应用）不启动开发服务器：其站点像提供构建结果那样提供该项目最近一次的构建产物，没有构建产物时则把文件夹作为文件提供。每次导航都会重新读取，因此安装依赖包后开发服务器即恢复。在设备上打开这样的手机应用（`POST /api/app-preview/device`、`appProjects.openOnDevice`）时，会先用项目的包管理器在 `installTimeoutMs` 内安装依赖包；该路由在打开设备之前完成安装。同时到达的调用方共用一次安装，失败的安装会记录日志，且不留下 `node_modules`。
- 手机应用（Expo 项目）以其开发服务器同时提供的浏览器版本预览。该服务器只应答发往 `localhost` 的请求，因此 Host 以该 `Host` 发送请求；来自站点自身源的请求，其 `Origin` 也同样替换。设备启动期间，该服务器就已开始编译该设备平台的代码，预览自身的代码并不包含它。打开的站点随后带有 `phone: { devices }`，客户端在页面外绘制一部手机，并告知页面刘海与主屏幕指示条占用的空间。`POST /api/app-preview/device` 与 `appProjects.openOnDevice(session, app, device, signal)` 通过开发服务器自身的 `/_expo/open` 在模拟器上打开同一应用，它会在设备上安装 Expo Go。在对话关闭该设备之前，服务器持续运行。其构建的页面在发布和共享时带有一段脚本（[`phone-page.ts`](src/phone-page.ts)），在电脑上绘制同样的手机、深浅色切换和旋转，在手机大小的窗口中只显示应用本身。预览站点的页面也带有它，因此在 Æven 之外的浏览器中打开的应用同样显示手机。对本 Host 持有的没有页面文件的应用，打开的站点以 `held` 给出其文件夹和构建出的页面，客户端用其他应用打开该页面。
- 设置 `phoneBuildsDir` 后，`POST /api/app-preview/phone-build` 告知手机应用的 Android 构建状态（`none`、`building`、`ready`、`made` 或 `failed`），请求体含 `start: true` 时启动构建；`target` 为 `android` 时用于手机，为 `play` 时用于 Google Play。同一应用的构建依次运行，已在运行的构建会继续。构建需要设备服务找到的 Android SDK 和 Java 运行时。构建在 `phoneBuildsDir` 下自己的文件夹中运行：项目文件会复制到那里，不含依赖包、构建输出和历史；其 `.env` 文件只复制 `EXPO_PUBLIC_` 行，这些值本来就包含在应用中。依赖包和原生项目在多次构建之间保留，直到清单、锁文件或 `app.json` 发生变化。指定了图标但没有指定 Android 图层的应用，会在该副本中得到图层：整个图标置于其角落颜色之上，因此按自身轮廓裁剪图标的手机不会在其周围加白底。状态只在内存中，不会到达其他设备。没有该应用文件夹的 Host 应答 409 `unavailable`，缺少工具的应答 `no-android-tools`。
- `android` 文件使用 Expo 模板的测试密钥签名，适合试用应用，不适合任何商店。这台电脑在其网络上以无法猜测的地址提供该文件的一份副本，时长为 `phoneDownloadMs`，因此之后的构建不会破坏正在进行的下载；应答以二维码给出该地址。`play` 文件是应用包，使用 Java 的 `keytool` 为每个应用生成一次的上传密钥签名；`POST /api/app-preview/phone-file` 下载该文件。密钥是用户在此设备上的一项凭据，因此更新必须在同一设备上构建。其版本代码是自 1970 年以来的分钟数，无需存储即可递增。
- 设置 `phoneFileCommand` 后，同一路由在服务多个账户的 Host 上制作 `android` 文件（[`served-phone-builds.ts`](src/served-phone-builds.ts)），其应答包含 `cloud: true`。命令在账户的监狱中、应用的文件夹内运行，因此应用的任何代码都不会在监狱外运行，其耗时计入该账户。Host 按该账户可访问的范围读取完成的文件，将其保存在 `phoneFilesDir` 中，并在 `phoneDownloadMs` 时长内于应用预览站点的 `/__aeven/phone/<128 位随机数>/<name>.apk` 提供，无需登录，因为手机没有登录状态。以状态 3 结束的命令表示其软件包与应用不同，路由应答 409 `unavailable`。`play` 文件和 iPhone 构建在用户的电脑上制作。
- `POST /api/app-preview/phone-store` 告知手机应用在通往 iPhone 的路上处于哪一步（[`phone-store.ts`](src/phone-store.ts)），请求体含 `start: true` 时继续推进，含 `issuerId`、`keyId` 和 `privateKey` 时接收用户的 App Store Connect 密钥。Apple 接受该密钥后，它作为用户在此设备上的一项凭据存储。`start` 把应用的标识符写入 `app.json`，向 Apple 注册，让 Xcode 在不签名的情况下归档应用，再让 Xcode 用该密钥签名并上传。应用在 App Store Connect 中的记录是 Apple 不允许任何密钥完成的唯一一步，因此在用户添加之前应答为 `record`。其他状态均从 Apple 读取，因此持有密钥的每台设备给出相同的结果。构建需要装有 Xcode 和 CocoaPods 的 Mac。
- `POST /api/app-preview/phone-listing` 读取并更改应用在商店中的介绍（[`phone-listing.ts`](src/phone-listing.ts)）：名称和描述在 `store.config.json` 中（Expo 商店工具的格式），图标位于 `assets/icon.png`，图片在 `store/screenshots` 中。它们是项目的文件，随项目一起传输。响应以路径和随图片变化的标记给出每张图片，页面像加载应用的任何文件一样加载它们。`missing` 列出 Google Play 仍需要的内容。 在启用 `serveBuilds` 的 Host 上，这些文件通过将每个账户限制在其自身文件内的服务读写。商店不接受的图片和不是 JSON 的设置文件应答 422 及原因，Apple 无应答时应答 502。

### 提供构建结果的项目

启用 `serveBuilds` 时，文件夹中含同类 Vite 项目的站点把 `dist`、`dist/client`、`.output/public`、`build` 中第一个含 `index.html` 的目录当作普通站点的文件夹提供，Host 从不运行项目的脚本：由项目自己的命令构建它，例如账户监狱中 agent（智能体）的 `aeven-build`（[应用模板](../../sandbox/sandbox-jail/README.zh.md)）。每次导航都会重新查找输出，因此首次构建以及构建到另一个输出目录都会显示出来。对于输出中没有对应文件的地址，页面请求（按 `Sec-Fetch-Dest` 或 `Accept` 判断）会收到其 `index.html`，因此在浏览器中解析的路由可以加载；对缺失文件的其他请求应答 `404`。首次构建之前，站点应答 `404`。输出中路径匹配 `assets/<name>-<8 位哈希>.<extension>` 的文件（Vite 构建以此命名其脚本和样式表）以 `Cache-Control: private, max-age=31536000, immutable` 应答，因此浏览器在多次页面加载之间保留它；没有 `node_modules` 的项目所显示的构建同样如此。

打开应答把这类站点标记为应用，并在 `builds` 中列出构建会写出的页面（相对于站点文件夹）；变更流报告其中某个页面时，Files 窗格重新加载预览，那正是构建完成的时刻。发布复制当前输出而不进行构建，没有输出的项目应答 `422`。

### 站点名

站点名由页面所在文件夹名的可读形式加八个随机十六进制字符组成，长度为一个 DNS 标签。注册表文件为每个对话保存一个站点名，因此对话的页面在 Host 重启后仍保留其源和浏览器存储。其他格式版本的注册表文件在加载时被拒绝。

### 被删除的对话

所有者通过文件所在文件夹的站点分享对话中的任何文件，无论是否为页面。`POST /api/app-preview/invites`、`/invite` 和 `/uninvite` 携带 `{ sessionId, path, email? }`，分别读取、添加和撤回账户目录为该站点列出的人，并以受邀读者打开该文件的链接作答：`<app>/#!site=<name>&to=<path>`，其中 `<app>` 是 `appUrl`，未设置 `appUrl` 时是发出请求的应用的源。桌面 Host 设置 `appUrl`，因为应用通过回环地址访问它，而 Aeven API 拒绝邮寄这样的链接。邀请会像打开页面那样，为账户的其他设备保存该文件夹的副本及其站点记录，因此桌面关闭时，受邀读者也能在 Web 应用上打开该文件。`POST /api/app-preview/enter` 携带 `{ site, to }`，让账户目录准许的读者进入站点；尚未读取站点所有者记录的 Host 会先读取它们。只有当目录指明的持有者是该 Host 记录中的所有者，或是其对话所在共享项目的成员时，Host 才打开站点，否则应答 `404`，因此名称如今由另一账户持有时，不会打开先前账户的任何内容。撤回邀请会终止该读者在站点上的凭据，以及尚未兑换为凭据的授权。

带有已发布站点的对话不会被删除：插件以这些站点的公开地址应答 `api-session/published-apps`，会话控制器以 `session/delete-unavailable` 拒绝删除，由所有者先取消发布。`POST /api/app-preview/unpublish-session` 携带 `{ sessionId }`，像取消发布路由处理单个站点那样，撤下该对话中调用者拥有的每个站点的已发布副本，并以第一个拒绝作答；拒绝删除的对话框提供这一操作。站点所有者在此 Host 上没有有效登录时，会以调用者（例如站点共享项目的成员）的身份请求目录。当 `session-persistence/erased` 宣告某个对话被删除时，它的每个未发布站点随之移除：发起删除的设备移除站点的数据库，并让账户目录放弃该站点，目录随即撤回其邀请并永久保留其名称；每台设备都忘记自己的记录，以及为账户其他设备保留的该文件夹内容，发起删除的设备还会从共享项目中移除它们。插件以这些站点中没有其他对话为之建站的文件夹应答 `working-directory/erased-folders`，工作目录服务移除其中该对话产出过文件的每个文件夹。因移动或分享聊天而以新 id 被抹除的对话，在每台设备上把其站点交给那个新对话：每个站点保留名称、地址、已发布副本和受邀者（若新对话中该文件夹已有已发布站点，则移动过来的未发布站点被移除；移动过来的站点若也已发布，则在其旧对话下保持公开），其文件夹保留的副本改用新对话的名称，新对话打开这些预览并显示已发布的应用。经由另一台设备的抹除到达的已发布站点保持公开。

### 应用数据库

配置了 `apiUrl` 且 `tools` 和 `approval` 服务存在后，该包注册 `app_database` 工具。模型指定的文件夹映射到对话预览所用的站点：位于对话工作区内时相对于工作区根目录，否则从文件系统根目录算起。站点在账户目录中被认领，随后以对话所有者的令牌调用 Aeven API 的 `/api/app-databases/<site id>` 路由，开启其 PostgreSQL 数据库、以 owner 角色在一个事务中运行 SQL（来自 `sql` 参数，或来自 `file` 指定的应用文件夹内的文件），描述其 schema，部署服务端函数并设置其密钥。`adopt` 把转让给对话所有者的站点设为该文件夹的站点：它从文件夹的 `.env` 读取数据库引用，向 `/api/app-databases/sites/<reference>` 查询所有者持有该数据库的站点，并为该文件夹记录这个站点的 id、名称和已发布副本，取代文件夹原有的站点；在两个账户共用的 Host 上，它还会删除发送者对话仍持有的同一站点记录。会删除对象、清空表、撤销权限或不带 `where` 删行的 SQL 先通过 `ctx.approval` 征求同意（以应用的文件夹名称指明应用），只有得到 `allowed-once` 才运行；带 `where` 的 `delete`、外键的 `on delete` 动作、策略的 `for delete`、`grant` 以及带引号的名称不会征求同意。`deploy_function` 通过工作区文件服务读取 web-apps 技能的 `scripts/bundle-function.mjs` 写入 `<app>/.aeven/functions/<name>.mjs` 的 bundle，因此对话的文件访问规则同样适用；含有凭据的 bundle 会被拒绝，因为应用的副本会把它一起带走。`schedule_function` 让 API 按 cron 表达式的时间运行函数，`ai_limits` 读取或设置应用每天可向 Aeven 模型提出多少请求，费用由应用所有者支付。不持有该文件夹的对话（如 bot 的对话）改用应用的数据库 key 指明应用：API 只为对话所有者自己的数据库或其所在共享项目的数据库作答，需要读取文件夹的动作会被拒绝。`set_secret` 把密钥的值发送给 API，API 加密存储且从不返回它。应用页面通过 `supabase-js` 和 web-apps 技能的 `database/aeven-db.ts` 访问数据库；[Agent Note](../../../.agents/notes/implemented/feature/2026-12-07-app-databases-and-aeven-sign-in.zh.md) 记录了设计，[另一篇](../../../.agents/notes/implemented/feature/2026-12-20-app-owners-pay-for-ai-and-bots-reach-app-data.zh.md)记录了由谁支付 AI 费用，以及 bot 和定时器如何访问应用。

<a id="further-exploration"></a>
## 进一步探索

- [`@aeven/client-ui-sidebar-files`](../../client/ui-sidebar-files/README.zh.md) 在框架中加载站点，并回退到内联预览。
- [`@aeven/api-workspace-files`](../../api/workspace-files/README.zh.md) 拥有站点解析文件时遵循的读取规则。
- [`@aeven/host-webserver`](../webserver/README.zh.md) 提供站点所经由的主机路由。
- [Agent Note](../../../.agents/notes/implemented/feature/2026-12-03-app-preview-on-its-own-origin.zh.md) 记录了该决策及备选方案。

<a id="model-experience"></a>
## 模型体验

### `app_database` 工具

#### 模型看到什么

工具的名称、描述和下面的十二个参数；生成的工具目录只覆盖 `tool-*` 包，因此不列出这个工具。`enable` 和 `status` 给出应用读取数据库所用的三行 `.env` 以及应用所有者的 `auth.uid()`（调用者是共享项目成员时还有其自己的），随后说明应用是否已发布及其地址；`schema` 和 `sql` 给出 JSON，语句结果最多包含 200 行。`deploy_function` 给出函数的地址，`functions` 给出函数和密钥名称，`function_logs` 给出函数最近 20 次调用的状态和控制台输出；`adopt` 给出站点的名称和地址、新所有者的 `auth.uid()` 以及转让清除了值的密钥；任何回答都不包含密钥的值。被拒绝的调用会说明原因，无法运行的 SQL 附带 PostgreSQL 自己的错误信息。

##### 逐字参数描述

```markdown
action: What to do: "enable", "status", "schema", "sql", "adopt", "functions", "deploy_function", "delete_function", "function_logs", "schedule_function", "unschedule_function", "set_secret", "delete_secret", or "ai_limits".
app: The app's folder: the folder holding its package.json or index.html. From a conversation or bot without the folder, the app's database key: the 16 characters after AEVEN_DB_KEY= in its .env.
name: For "enable": the app's name, shown to users on the sign-in page. Defaults to the folder name.
sql: For "sql": one or more PostgreSQL statements, run together in one transaction.
file: For "sql", instead of `sql`: a file inside the app's folder holding the statements, such as ".aeven/copy/structure.sql".
function: For the function actions: the function's name, lowercase letters, digits and -, such as "book-slot".
cron: For "schedule_function": the times as five cron fields (minute, hour, day of month, month, day of week), such as "0 9 * * 1-5", at least 5 minutes apart.
timeZone: For "schedule_function": the time zone the times are in, such as "Europe/Amsterdam".
questions: For "ai_limits": the most questions the app may ask AI in a day; 0 turns them off.
pictures: For "ai_limits": the most pictures the app may have made in a day; 0 turns them off.
secret: For "set_secret" and "delete_secret": the environment variable's name, such as "STRIPE_SECRET_KEY".
value: For "set_secret": the secret's value, exactly as the person gave it.
```

#### Token 影响

固定：在配置了 Aeven API 的 Host 上增加一个工具条目，与调用无关。

#### KV Cache 影响

仅追加：该条目属于请求的工具列表，在各轮之间保持稳定。预览站点本身只向读者的浏览器提供文件和构建结果，不发送提供方请求。

### `phone_app` 工具

#### 模型看到的内容

工具名称、描述和三个参数：`app` 为应用的文件夹；`action` 为 `install`、`launch` 或 `status`；`platform` 为 `ios` 或 `android`。应答为一到三句话：构建的状态或只有本人能完成的步骤、窗口是否已在聊天旁打开，以及 `launch` 时商店页面还缺什么。已启动的构建会说明窗口会跟进，模型既不等待也不再次询问。没有 Expo 项目的文件夹和没有图标的应用会以原因使调用失败。

#### Token 影响

固定：一个工具条目。一次调用增加其参数和一条简短的文本结果。

#### KV Cache 影响

仅追加：该条目在各轮之间保持稳定，结果在调用之后加入对话。

### `publish_app` 工具

#### 模型看到的内容

工具名称、描述和下面的一个参数。已发布的应用应答 `The app is updated: visitors see its current version at <address>`；没有已发布副本的应用应答没有任何改动，并说明首次发布由本人在应用的预览中完成。被拒绝的发布（如项目未能构建或文件夹超出大小上限）以原因使调用失败。工具描述、`app_database` 的 `enable` 和 `status` 以及 web-apps 技能告诉模型在预览中而不是线上站点检查改动，并且只在本人要求发布时调用该工具。`tools/pre-execute` 关卡会在运行前拒绝任何参数中包含该会话已发布站点主机名并等待重试（`sleep`、`watch`、`until`、计时器或 `--retry`）的工具调用，拒绝理由说明站点只在本人发布时才会改变。同一关卡会把其他关卡放行的每个 `publish_app` 调用变成一个需本人在运行前回答的审批；拒绝会作为该调用的拒绝理由传给模型。

##### 参数描述原文

```markdown
app: The app's folder: the folder holding its package.json or index.html.
```

#### Token 影响

固定：在每个具有 `tools` 服务的 Host 上增加一个工具条目，与调用无关。

#### KV Cache 影响

仅追加：该条目属于请求的工具列表，在各轮之间保持稳定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 页面的脚本可以读取其源持有的凭据。在凭据有效期间，它只能打开该脚本本来就能请求的文件。
- 退出登录不会使凭据失效。使用会为凭据续期，所以它没有最后期限：只有读者 `credentialTtlMs` 没有再来时它才过期，只有在未设置 `credentialsFile` 时才随 Host 重启失效。
- 浏览器若拒绝为另一个源的框架内站点注册 service worker，或既没有 service worker 又拒绝该 cookie，就无法显示该站点；入口文档会通知应用，窗格改为显示内联预览。
- 保存的副本从不清理：更改后的文件会在 `copiesDir` 下加入新的字节，旧字节保留。从副本发布的页面是持有该文件夹的设备最后一次保存时的样子；此处不存在的项目文件夹不会从其副本运行、作为构建提供或发布。
- 一个站点只持有一个已发布副本，对应一个文件夹。从另一个文件夹中的页面发布会替换它。
- 发布只检查凭据；没有任何机制扫描文件夹中的有害内容，且任何账户都可以发布。[共享计划](../../../.agents/notes/proposed/feature/2026-11-24-artifacts-sharing-and-apps.zh.md)要求在公开提供任何内容之前进行扫描，并限制谁可以发布。
- Host 自己提供已发布文件。前置的静态文件服务器可以为不带凭据头的请求提供 `publishDir/<name>/current`，该计划出于速度要求这样做；这条代理规则尚未编写。
- 已发布的响应仍携带 `noindex` 和配置的 `frame-ancestors`。
- 受邀读者能打开所分享文件所在文件夹中的每个文件，而不只是该文件，因为一个站点提供一个文件夹。
- 项目的脚本以 Host 的用户身份、使用 Host 的环境运行，因此只有工作区属于该用户的 Host 才启用 `devServers`。服务多个账户的 Host 改为启用 `serveBuilds`，它显示构建结果，但不会随每次编辑重新加载。
- TanStack Start 应用只有在其构建写出静态 `index.html` 时才能发布，例如 SPA 模式配合 `spa.prerender.outputPath: '/index.html'`；只在服务器端渲染的构建，以及任何没有静态 `index.html` 的构建，都无法发布：公开地址只提供静态文件。
- 站点名在每个注册表文件内唯一，因此同一地址模式后面的两个 Host 需要共用一个注册表。

<a id="dev-note"></a>
### 开发备注

| 伴随包 | 状态 |
|---|---|
| — | 不发布运行时不变量伴随包；授权、凭据和站点名各自是本插件拥有的一个映射，没有可与之相互偏离的第二次观察。 |
