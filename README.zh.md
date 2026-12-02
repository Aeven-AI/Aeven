# Æven

[English](README.md) | 中文

**你的 AI，在你拥有的每一台设备上——带着你的记忆、对话和文件。**

Æven 是一个开放、不绑定模型的 AI 智能体，在你工作的地方工作：你的电脑、网页和你自己的浏览器。它读写你的文件、使用你的应用、记住重要的事，并让这一切在你的设备之间保持一致。用通行密钥保护账户后，同步的对话、记忆和设置就是**端到端加密**的：密钥由你的设备持有。

[**下载**](https://github.com/Aeven-AI/Aeven/releases) · [**Microsoft Store**](https://apps.microsoft.com/detail/9p7q0bfg2z9b) · [**在网页上使用**](https://chat.aeven.io) · [帮助中心](https://helpcenter.aeven.io/) · [浏览器扩展](https://chromewebstore.google.com/detail/aeven/cpgmlafibkmklfnpjpjbdgoegpljfofa) · [Discord](https://discord.gg/6fmTDy6hYV) · [开发者](#open-by-design)

## 🌐 [**在浏览器中打开 Æven → chat.aeven.io**](https://chat.aeven.io)

无需安装，手机也能用。保持桌面应用打开，网页上的对话就在你自己的电脑上运行。

![Æven 应用主屏幕：Æven 字标下方是输入框，随时可以开始任务](.github/assets/aeven-home.png)

> ⚠️ **Æven 处于开发者预览阶段。** 功能和数据格式可能改变。在让它访问你的文件、账户或电脑之前，请阅读[安全说明](SAFETY.zh.md)。

## 目录

- [为什么选择 Æven](#why-æven)
- [每台设备上的数据：同步如何工作](#how-sync-works)
- [端到端加密](#end-to-end-encryption)
- [你可以用它做什么](#what-you-can-do)
- [属于你的记忆](#memory)
- [连接你的世界](#connect-your-world)
- [运行](#run)
- [开放设计](#open-by-design)
- [参与贡献](#contributing)
- [社区与支持](#community-and-support)
- [许可证](#license)

-----

<a id="why-æven"></a>
## 为什么选择 Æven

| | |
| --- | --- |
| 💾 **数据在每台设备本地** | 在另一台设备上安装 Æven 并登录，你的对话、记忆和设置会复制到该设备上。同步让每份副本保持一致。 |
| 🖥️ **网页版运行在你自己的电脑上** | 在任意浏览器中于 chat.aeven.io 输入，对话就在你的电脑上运行，使用你的文件和应用。 |
| 🌍 **几乎无处不在** | 在笔记本上开始，在手机上继续。网页上输入的消息可以在你的台式机上运行，使用它的文件和应用。 |
| 🔐 **端到端加密（需开启）** | 用通行密钥保护账户后，密钥留在你的设备上。Æven 的服务器保存的是它们无法读取的内容。 |
| 🧠 **长期记忆** | 跨对话记住你的项目、偏好和工作方式，你可以查看、更正和删除全部内容。 |
| 🔄 **任意模型** | 使用内置的 Æven 模型、你自己的 API 密钥或你自己的端点。更换模型，历史、记忆和连接保持不变。Claude Pro 或 Max 订阅只能在你自己电脑上的桌面应用中使用，不能在 chat.aeven.io 托管版中使用。 |
| 🎙️ **语音与会议** | 语音输入、朗读回答，转录会议并区分说话人，通话中没有机器人。 |
| 🛠️ **真正干活** | 应用内浏览器和浏览器扩展、电脑操作、终端和文件、文档、幻灯片、Motion 短片、图像、机器人和已连接的应用。 |
| 🧩 **开放且可扩展** | Apache-2.0。一切皆插件，包括智能体循环本身。 |

-----

<a id="how-sync-works"></a>
## 每台设备上的数据：同步如何工作

同步是 Æven 的核心。你的数据并非只是从服务器上显示出来：**你安装 Æven 的每台设备都持有自己的本地副本**。这就是 Æven 中 **Æ** 的含义：**Almost Everywhere（几乎无处不在）**。

### 网页版可以运行在你自己的电脑上

保持桌面应用打开并登录，然后在任意浏览器（包括手机）中于 [chat.aeven.io](https://chat.aeven.io) 输入。**对话在你的电脑上运行**，而不是在服务器上：你的文件夹、应用、电脑操作和对话旁的浏览器。无需任何设置。有多台台式机时，在 **选项 → 选择桌面设备** 中选择。没有开启的台式机时，Æven 在 Æven Cloud 的沙箱中回答，你不会一直等待。[工作原理](https://helpcenter.aeven.io/docs/using/desktop-from-web)

你也可以不使用 chat.aeven.io，直接在自己的机器上提供网页界面：参见[从源码运行](#run-from-source)。

### 在新设备上安装，数据随你而来

1. 在新设备上安装 Æven 并登录。如果账户受通行密钥保护，用通行密钥解锁。
2. 记忆、对话、设置和个性化内容会复制到该设备。对话列表先到达；各对话的历史随后在后台到达，打开时则立即获取。
3. Æven 为你生成的文件到达该设备；当持有文件夹工作区的设备在线时，可以把工作区带过来。

此后已到达的内容就在本设备磁盘上，无网络也能阅读，离线期间的改动在重新连接后同步。API 密钥和连接器令牌留在输入它们的设备上，因此需要在新设备上重新连接。

### 变更如何传输

```mermaid
flowchart LR
    laptop["💻 Æven Desktop"]
    desktop["🖥️ Æven Desktop"]
    web["📱 chat.aeven.io"]
    relay[("🔐 Æven relay")]
    cloud["☁️ Æven Cloud"]

    laptop <-->|🔐| relay
    desktop <-->|🔐| relay
    cloud <-->|🔐| relay
    laptop <-.->|LAN · Tailscale| desktop
    web --> cloud
```

你的电脑运行 Æven 桌面版；任意浏览器经 chat.aeven.io 访问 Æven Cloud。它们都通过 Æven 中继交换加密的变更，同一网络中的电脑还会直接通信。

**变更以加密形式传输。** 每台设备在变更离开前先将其加密。中继保存加密后的变更并转发。设备在线时通常一秒内跟上；离线的设备在回来后补齐。

**能直连时设备直接通信。** 在同一局域网或 tailnet 上，设备用你的账户密钥相互认证并直接交换变更，不经过中继，因此即使中继不可达，对话仍持续流式传输。

**对话在其工作所在处运行。** 对话生成的文件和启动的任务位于某一台机器上，因此它继续在那里运行。从任何其他设备输入，消息会传给那台机器；回答在写出时出现在所有设备上。没有回答进行中时，你随时可以把对话移到另一台设备。

**多台设备同时使用。** 没有任何东西被锁定。在另一台设备回答期间发送的消息会排队，并在你的设备上显示为等待中。如果某台设备在断网时回答，而其他设备已经继续，它的消息会在共享历史上重新提出。

### 同步什么，如何同步

| 数据 | 传输方式 |
| --- | --- |
| 对话 | 经由中继，并在同一网络的设备间直接传输 |
| 记忆 | 经由中继，逐行同步 |
| 设置和个性化 | 经由中继，逐字段合并 |
| Æven 为你生成的文件 | 设备间文件同步，另有加密的文件云副本 |
| 你的文件夹工作区 | 由桌面应用在设备间直接传输 |
| 你的 Git 仓库 | 通过 Git；`.env` 等被忽略的环境文件经加密的账户同步传输 |
| **API 密钥和连接器令牌** | **不同步，只留在本设备上。** |

详情见[账户同步文档](packages/sync/README.zh.md)。

-----

<a id="end-to-end-encryption"></a>
## 端到端加密

账户同步的内容——对话、记忆、设置和个性化——在离开设备前用 **AES-256-GCM** 加密。文件另行传输，使用 [Syncthing](https://syncthing.net/) 的加密连接。由谁持有账户密钥由你决定。

| | 标准（默认） | 通行密钥保护 |
| --- | --- | --- |
| 谁持有账户密钥 | Æven 创建并以包装形式保存 | 你的设备；Æven 只保存用你的通行密钥包装的副本 |
| Æven 的中继能读取你的同步数据吗？ | 它持有密钥，技术上可以 | **不能** |
| 设置新设备 | 登录 | 登录并用通行密钥解锁 |
| 如果丢失所有设备**和**所有通行密钥 | 重新登录即可 | 使用你的**恢复密钥**。没有恢复密钥时，**数据丢失，任何人都无法恢复。** |

**开启方法**：在 **设置 → 账户** 的**账户安全**中选择**使用通行密钥保护**，然后保存恢复密钥——一段保存在密码管理器或纸上的代码。你需要支持 WebAuthn PRF 扩展的通行密钥提供方；否则账户保持标准模式，应用会告知你。

每个文档用自己的密钥加密，文档名称对中继隐藏。设计见[账户同步文档](packages/sync/README.zh.md)。

### 这不包括什么

说得准确比说得好听更重要：

- **你自己设备上的数据不由 Æven 加密。** 请使用操作系统的磁盘加密。
- **在网页上使用 Æven 意味着有服务器替你工作。** 当你在 chat.aeven.io 解锁受保护的账户时，Æven Cloud 主机持有你的密钥，以便显示和回答你的对话。
- **模型看得到你发给它的内容。** 任务内容会发送给回答它的模型提供方。

阅读[端到端加密指南](https://helpcenter.aeven.io/en/docs/account/encryption)、[全部已知限制](packages/sync/README.zh.md#known-limitations-and-deferred-work)和[隐私政策](https://helpcenter.aeven.io/docs/privacy)。

-----

<a id="what-you-can-do"></a>
## 你可以用它做什么

你的工作很少只在一个地方。用你自己的话告诉 Æven 想要的结果：

> “比较这些方案，核实其中的说法，写一份说明取舍的文档。”
>
> “找出属于这个项目的文件，提出整理方式。”
>
> “调查这个缺陷，实现修复，并运行相关测试。”
>
> “阅读项目讨论，为团队起草一份进展更新。”

以下功能均随 Æven 提供。桌面应用包含全部功能；网页版不包含需要你自己电脑的部分，除非对话正由你的台式机运行。

### 🎙️ 语音输入与朗读

按下麦克风说话：文字出现在输入框中，可修改后发送；只采集语音，不采集静音。桌面应用中，识别通过 [whisper.cpp](https://github.com/ggml-org/whisper.cpp) **在你自己的电脑上**运行，首次需下载模型；网页版会把音频发送到 Æven 服务器转录。回答可以用你选择的音色和语言朗读，使用 Microsoft Edge 的在线语音。[指南](https://helpcenter.aeven.io/en/docs/using/dictation)

### 👥 区分说话人的会议转录

**录音机**在会议进行时实时转录：你的声音来自麦克风，其他人的声音来自电脑音频，无论通话在 Zoom、Google Meet、Teams 还是浏览器标签页中。**没有机器人加入通话。** 其他人的声音会被区分并编号（说话人 1、说话人 2……），语言自动识别，转录和说话人分离都在你的电脑上进行。录音连同音频保存，随账户同步到你的其他电脑，并可添加到对话中：“列出待办事项”、“起草跟进邮件”。适用于 macOS、Windows 和 Linux 桌面应用。[指南](https://helpcenter.aeven.io/docs/using/recorder)

### 🌐 应用内浏览器

- **就在对话旁边：** 带标签页的内置浏览器。Æven 操作前，你能看到指针移向每个链接、按钮和输入框；登录状态会保留。
- **敏感步骤由你掌控：** 遇到登录、验证码或付款，它会停下来请你完成。它从不输入你的密码。
- **不只是点击：** 它阅读页面、填写表单、上传和下载文件、截图；读取剪贴板、搜索历史记录或清除 Cookie 前会先询问。

[指南](https://helpcenter.aeven.io/docs/using/browser)

### 🧩 浏览器扩展：你自己的浏览器和登录状态

适用于 Chrome、Brave、Edge、Arc 等 Chromium 浏览器的 [**Æven 扩展**](https://chromewebstore.google.com/detail/aeven/cpgmlafibkmklfnpjpjbdgoegpljfofa)让 Æven 在你已登录的网站上工作。它在你面前的 **Æven** 标签组中操作，不读取你的其他标签页。操作时页面显示光晕和状态标签，需要你或完成时会通知你。桌面应用和 chat.aeven.io 都可使用。经你批准，它还可以搜索你的浏览历史和书签。

**设置方法：** [从 Chrome 应用商店添加 Æven](https://chromewebstore.google.com/detail/aeven/cpgmlafibkmklfnpjpjbdgoegpljfofa)，并保持该浏览器打开。在桌面应用中，**设置 → 通用设置 → 浏览器扩展** 显示已连接的浏览器，可同时连接多个。Safari、Firefox 和手机浏览器无法添加。

### 🖱️ 电脑操作

Æven 在 **macOS、Windows 和 Linux** 上操作桌面应用：读取应用窗口，点击、输入和滚动，然后核实操作是否生效。适用于没有连接器也没有网页的任何事情。需要一次性安装 [Cua Driver](https://github.com/trycua/cua)（Æven 会引导你完成），并授予系统要求的权限。[指南](https://helpcenter.aeven.io/en/docs/using/computer-use)

### 📱 手机与模拟器

在对话旁打开 iOS 模拟器或 Android 模拟器，点按你的应用并索取截图。需要 Xcode 或 Android Studio。[指南](https://helpcenter.aeven.io/docs/using/devices)

### 💻 终端、文件与代码

- **终端：** 右侧边栏中的真实交互式命令行，可同时开多个；切换对话时它们继续运行。
- **文件：** 浏览和搜索 Æven 正在处理的文件夹，预览代码、Markdown、图像、视频和音频。每个完成的回答都会列出它创建或修改的文件。
- **代码：** 读取、搜索、编辑和运行命令；用 `/plan` 先规划再改动，用 `/goal` 设定目标，输入 `@` 指向某个文件或之前的对话。
- **多智能体协作：** 把任务分给子智能体和多步工作流，配置后也可使用 Claude Code 和 Codex。耗时工作显示在**任务**列表中，你可以继续做别的事。

### 🎬 Motion 动画短片

可以要求“做一个 30 秒的动画讲解这三个数字，带上我们的标志”。与生成式视频不同，Motion 短片是**用你自己的素材逐帧绘制**的，因此每个字都拼写正确，每个数字都准确。它在对话中播放，边看边改，并可导出为 MP4。[指南](https://helpcenter.aeven.io/en/docs/using/motion-films)

### 🎨 文档、幻灯片、图像与视频

Word 文档、电子表格、36 种模板的演示文稿（PDF、PowerPoint、Keynote）、40 种模板的简历、基于你数据的图表、网页和小应用、图像、图像编辑和短视频。任何回答都可以分享为只展示该回答的公开链接。

### 📎 读懂你给的内容，并搜索网页

可附加 PDF、Word、Excel、PowerPoint、代码、图像、截图、扫描页（带文字识别）和短视频，可以同时附加多个。任务需要最新信息时，它会搜索并阅读网页；经你允许还可使用你的位置。

### ⏰ 机器人：自动运行的工作

用自然语言描述例行事务——晨报、收件箱分拣、会议准备——机器人会按计划或在某事发生时完成它。在你确认它可以使用什么之前，不会保存。

- **电脑关机时照常运行。** 只需要网络和已连接账户的机器人在 Æven Cloud 运行；需要你的文件、浏览器或应用的在你的电脑上运行。
- **因事件唤醒：** 新邮件、日历事件、GitHub 动态、其他服务发来的 **webhook**，或另一个机器人。
- **机器人可以组队。** **看板**让一个研究、一个撰写、一个审阅，在共用的每日预算内交接工作，运行时链条清晰可见。

[机器人](https://helpcenter.aeven.io/docs/automation/automations) · [组建机器人团队](https://helpcenter.aeven.io/en/docs/automation/bot-board)

### 🛡️ 重要操作由你批准

在执行有后果的操作前，Æven 会用直白的语言说明并询问：允许一次、本任务内允许，或不允许。严格程度由你决定。可用功能取决于你的设备、已连接账户和授予的访问权限。

-----

<a id="memory"></a>
## 属于你的记忆

模型提供智能。Æven 保存让它对**你**有用的上下文：你的偏好和已确认的事实、你的项目和环境、可用的工具和技能，以及从已完成任务中学到的流程。

记忆跨对话召回相关上下文，后台学习器把完成的工作变成可复用的流程。在 **设置 → 记忆** 中查看、更正或遗忘任何内容。它属于你的账户，跟随你到每台设备。

**换模型，保留你的 Æven。** 你的会话、记忆和集成不属于某个模型提供方。参见[模型指南](docs/user/guide/providers.zh.md)。

-----

<a id="connect-your-world"></a>
## 连接你的世界

在 **设置 → 连接器** 中：

**GitHub · Gmail · Google Drive · Google 日历 · Outlook · OneDrive · SharePoint · Teams · 邮箱账户 · WhatsApp · Telegram · Discord · Slack · 任意 MCP 服务器**

**技能** 导入可复用的指令，包括你在 Claude Code 或 Codex 中已有的。部分连接需要在主机上配置。Æven 界面提供英语、中文和西班牙语。

-----

<a id="run"></a>
## 运行

### 网页

**[chat.aeven.io](https://chat.aeven.io)** — 在任意浏览器（包括手机）中打开并登录，无需安装。

### 桌面应用

从 [**Releases**](https://github.com/Aeven-AI/Aeven/releases) 下载最新版本：

| 平台 | 文件 |
| --- | --- |
| macOS（Apple 芯片或 Intel） | `.dmg` |
| Windows（x64 或 ARM64） | [**从 Microsoft Store 获取**](https://apps.microsoft.com/detail/9p7q0bfg2z9b)，或下载 `.exe` |
| Linux（x64 或 ARM64） | `.AppImage` 或 `.deb` |

[![从 Microsoft 获取](https://get.microsoft.com/images/zh-cn%20dark.svg)](https://apps.microsoft.com/detail/9p7q0bfg2z9b)

登录即可使用内置的 Æven 模型和同步，或在 **设置 → 提供方** 中添加你自己的模型提供方。

### 第一个任务

1. 登录，或添加模型提供方及其密钥。
2. 选择要工作的文件夹。
3. 发送任务：

> 总结这个仓库，并指出它的主要包。

<a id="run-from-source"></a>
### 从源码运行

安装 Node.js 22.x 系列的 22.19 及以上版本或 Node.js 24 及以上版本，以及 [package.json](package.json) 声明的 pnpm 版本。

```sh
git clone https://github.com/Aeven-AI/Aeven.git aeven
cd aeven
pnpm install
```

然后运行网页界面或桌面应用：

**网页界面** — 构建一次，然后启动：

```sh
pnpm run build
pnpm avn web
```

它在 `http://127.0.0.1:3080` 启动并打开浏览器。传入 `--no-open` 可不打开浏览器；通过 SSH 时它会打印主机 URL 供端口转发。`pnpm avn web` 启动已构建的产物，不会重新构建。

**桌面应用** — 一条命令完成构建并打开：

```sh
pnpm dev:desktop
```

开发版应用显示与网页界面相同的会话和工作区；如果网页服务器已在运行，会直接使用它。参见[桌面端指南](apps/desktop/README.zh.md)和[开发指南](docs/development.zh.md)。

-----

<a id="open-by-design"></a>
## 开放设计

你可以自己审查、运行、修改和扩展 Æven。一切皆插件：智能体循环、模型适配器、工具、权限、会话持久化、同步和 UI。[Cordis](https://github.com/cordiverse/cordis) 将它们组合成运行中的应用，配置档选择组合方式，配置补丁替换或扩展它。

添加工具、拦截模型请求、提供上下文、更换命令执行位置，或基于会话事件流构建客户端。开发者还可以运行一次性无界面任务，并通过 ACP 连接自动化客户端；参见 [CLI 参考](apps/cli/README.zh.md)。

- [架构](docs/architecture.zh.md) — 配置档、智能体循环、会话事件和扩展点。
- [插件开发](docs/user/develop/basic/index.zh.md) — 构建 Cordis 插件。
- [扩展手册](docs/cookbook/extension-cookbook.zh.md) — 找到某项能力的扩展点。
- [TypeScript SDK](packages/sdk/client/README.zh.md) 和 [Python SDK](docs/user/guide/python-sdk.zh.md) — 在你的应用中嵌入智能体会话。
- [账户同步](packages/sync/README.zh.md) — 中继协议、密钥和相关包。
- [开发指南](docs/development.zh.md) — 处理源码；编码智能体遵循 [AGENTS.md](AGENTS.md)。

Cordis 的设计见 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

<a id="contributing"></a>
## 参与贡献

Æven 处于开发早期，目前不接受外部拉取请求。在开始任何面向本仓库的工作前，请阅读 [CONTRIBUTING.md](CONTRIBUTING.zh.md)。

你可以通过报告可复现的缺陷、在 [GitHub Discussions](https://github.com/Aeven-AI/Aeven/discussions) 分享反馈和真实用例，或在本仓库之外构建技能、插件和集成来提供帮助。给插件仓库添加 [`avn-plugin`](https://github.com/topics/avn-plugin) 主题，便于他人发现。

<a id="community-and-support"></a>
## 社区与支持

在 [GitHub Discussions](https://github.com/Aeven-AI/Aeven/discussions) 或 [Æven Discord 社区](https://discord.gg/6fmTDy6hYV) 提问并分享你正在构建的内容。

<a id="license"></a>
## 许可证

[Apache-2.0](LICENSE)。Æven 所衍生代码的署名见 [NOTICE](NOTICE)。依赖许可证在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 中披露。
