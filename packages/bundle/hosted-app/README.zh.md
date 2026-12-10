---
description: "avn 托管版 bundle：面向 Aeven 自己运营、服务多个账号的 Host，把 Web 补丁层收窄——不在按账户监狱之外执行任何命令，也不在 Host 自己的机器上执行文件操作，也不保留任何能被一个账号改到其他账号的设置。"
kind: "package-bundle"
---

# @aeven/hosted-app

[English](README.md) | 中文

## 概述

`@aeven/hosted-app` 是用一个 Host 向许多人提供 Aeven Web 时的 bundle 层。它叠加在 `@aeven/web-app` 之后，并把两条规则写成行：会话不在 Host 自己的机器上运行任何东西，一个账号改动的任何东西也不作用于另一个账号。文件系统、Host 的浏览器、设备、computer-use、代码运行时、workflow 工作线程、代码子代理、技能目录与工作区文件夹关闭；`preview_*` 浏览器工具保留，并通过 Aeven 扩展作用于读者自己的浏览器，shell 与右侧边栏的终端只在 `AVN_HOSTED_SANDBOX=1` 时运行，每条命令与每个终端 shell 都在其账户的[监狱](../../sandbox/sandbox-jail/README.zh.md)中；网页搜索与抓取、imagine、附件、记忆以及同进程内的子代理委派保留。账号设置按登录账号解析，同步提供者为每个在此登录的账号保持一条加密连接。每个页面还会把边缘 `countryHeader`（Cloudflare 的 `cf-ipcountry`）给出的读者国家写成 `__AVN_READER_COUNTRY__`，作为 WhatsApp 国家代码框的初始值。设置了 `googleAnalyticsId` 时，每个页面还会加载该 Google Analytics 4 属性的 gtag；本 bundle 设置的是 aeven.io 属性，其他组合都不加载。其事件携带固定页面标题 `Æven`，因为页面标题会写出当前打开的对话。本 bundle 以 info 级别挂载控制台日志器，使 Host 插件的警告与错误进入服务日志。当 `AVN_SYNCTHING` 指向 Syncthing 可执行文件时，Host 是它持有其密钥的每个账户的文件同步设备（因为中继持有该密钥，或用户在此解锁了受通行密钥保护的账户）：它保存每个账户的 [Aeven 文件夹](../../sync/aeven-folder-sync/README.zh.md)，因此桌面设备离线时 `/api/workspace-file` 也能提供 Aeven 在账户桌面上制作的文件。设置 `AVN_HOSTED_SANDBOX=1` 时，该文件夹就是账户的托管文件夹，即 Host 主目录中的 `sandbox/accounts/<account>`，账户在此的聊天在其中的 `chats/` 里工作，所以它们制作的文件会到达账户的每台桌面设备；归入文件夹工作区的会话在 `.aeven-projects/<workspace id>/` 中工作，文件同步不把它放进账户文件夹；在那里，Host 通过[工作区文件同步](../../workspace/workspace-file-sync/README.zh.md)与[工作区 Git 同步](../../workspace/workspace-git-sync/README.zh.md)成为该工作区自身的一台设备，它们无需请求即获取账户的每个工作区，并在该账户的监狱中运行每条 Git 命令以及每次进出它的复制；否则它是 `aeven-folders/<account>`；`AVN_SYNCTHING_LISTEN` 设置其监听地址。

以 `avn hosted` 启动，它组合 base、web 与这个 bundle，端口默认 3085，除非 `AVN_HOSTED_PORT` 指定另一个。`AVN_HOME` 决定这次部署把状态放在哪里，`AVN_HOSTED_HOST` 决定服务器绑定的地址，`AVN_HOSTED_TRUSTED_HOSTS` 决定浏览器可以用哪些公开名字访问它；TLS、公开名字与请求限制属于前面的代理。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

只支持用 `avn hosted` 启动。部署把 `AEVEN_API_URL` 与 `AEVEN_SYNC_URL` 指向它服务的 API 与中继，并把 `AEVEN_SOCKET_URL` 指向 API 的账户 socket（默认 `wss://aeven.io/socket`）；图片与视频生成通过 `http://localhost:9000` 访问网关，除非 `AEVEN_GATEWAY_URL` 指定其他地址，因为经公开域名返回的图片会卡在 Cloudflare。它在 `AVN_HOSTED_TRUSTED_HOSTS` 中写明公开主机名，并让代理指向绑定地址，同时为 `/sync` 与客户端 socket 打开 WebSocket 升级。会话、工作区、记忆、个人化、自动化、连接器、邮件与同步都按登录账号归属；通过浏览器发起的设置写入会被拒绝，因为设置文档属于 Host。`AVN_HOSTED_PREVIEW_BROWSER` 指明为 Created 页面绘制网页、Markdown 与文本文件卡片图片的 Chromium 可执行文件；未设置时，这些卡片没有图片。在 AppArmor 限制非特权用户命名空间的系统上（如 Ubuntu 23.10 及以后），该可执行文件需要一个授予 `userns` 的 AppArmor profile，否则 Chromium 以 `No usable sandbox` 退出。

<a id="understand-the-implementation"></a>
## 理解实现

这个 bundle 就是叠加在 Web 层之上的一份 `cordis.patch.yml`。补丁会替换目标行的整个 `config`，所以这里的每一行都重述它拥有的全部键，预设的工具行也在同一个文件中一并禁用，免得某个预设把它们重新打开。`src/limits.ts` 按账号和总量准入模型流，把请求排在该账号自己的队列后面，并拒绝超过任一上限的请求。

<a id="further-exploration"></a>
## 进一步探索

- [Agent Note：多账号的托管版 Aeven Web](../../../.agents/notes/implemented/feature/2026-11-05-hosted-web-host.zh.md)
- [Web app bundle](../web-app/README.zh.md)

<a id="model-experience"></a>
## 模型体验

无。本 bundle 不增加任何自己的提示词段落或工具：它移除会触及 Host 机器的工具，因此托管会话的模型只看到对话、网页、记忆与附件相关工具。

#### KV Cache 影响

本身没有；请求沿用其余工具与系统提示词已经形成的缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **公开注册尚无配额与速率限制**——请求准入只限制每账号与总量的并发流，不限制建号、花费或请求频率。
- **账号数据没有静态加密**——每个账号的会话、记忆与同步数据库都在部署家目录下各自的目录里，运营 Host 的人可以读取。
- **代码只在账户的监狱中运行**——没有 `AVN_HOSTED_SANDBOX=1` 时，托管会话不能运行命令；有它时，命令在磁盘受限的账户文件夹中运行，通过监狱的出站代理访问公开的 HTTPS 站点，并通过其凭据路由访问 GitHub，代理限制每个账户的连接数和字节数，命令列为输出的文件在调用处展示，上传的文件以只读方式挂载，模型可以读取该文件夹中的文件与图片，Files 侧栏以只读方式显示它，而文件写入、文件搜索和 Host 的浏览器保持关闭。
- **卡片图片在 Host 上运行账户的页面**——设置 `AVN_HOSTED_PREVIEW_BROWSER` 后，[预览插件](../../host/artifact-previews/README.zh.md)在监狱之外的一个无头 Chromium 中打开每个账户的网页，因此页面脚本可以从这台机器的网络发出请求，包括访问它的回环服务。只有该插件启动这个浏览器；在账户监狱中绘制留待以后。
- **图片按会话提供**——部署拒绝仅凭指纹的读取，因此托管图片没有永久缓存 URL。
- **记忆同步和会话工作共用 Host 的事件循环**——记忆核心运行在八个工作线程上，嵌入运行在一个工作线程上，但记忆同步、会话持久化和每个 agent 循环都运行在 Host 的单一线程上，因此一个账号在那里的繁重工作仍会占用其他账号的时延。当该线程在一个 `eventLoopLagIntervalMs` 窗口（10 秒）内被占用达到 `eventLoopLagWarnMs`（默认 250 毫秒）时，运行时插件会记录一条警告。


### 开发备注

不发布 invariant 伴随模块：这个 bundle 不拥有独立的运行时关系，只是它自己的组合与测试所观察的行配置。
