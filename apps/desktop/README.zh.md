# Aeven 桌面端

[English](README.md) | 中文

桌面应用是共享 avn Web UI 的 Electron 壳。Web 与 Electron 通过内核控制的启动互斥及已认证 HTTP 端点，在每个 Aeven 主目录复用一个 GUI Host。没有现有 Host 时，Electron 使用内置的上游 Node.js 启动 Host。Electron 退出或崩溃时，该 Host 随之停止，除非另一个进程持有它的客户端租约；浏览器标签页不持有租约。有 Agent 轮次正在运行时退出，会先请求确认。由 `avn web` 启动的 Host 属于其终端，继续运行。桌面启动的 Host 优先使用回环端口 3080；该端口被其他进程占用时，它监听操作系统分配的端口，并在之后的启动中复用该端口，因此与来源绑定的浏览器存储（包括登录状态）得以保留。

被接入的 Host 拥有其后端包依赖图。打包后的 Desktop 会停止服务于其他 avn 版本且没有客户端租约的桌面启动 Host，并启动自己的 Host，因此更新后绝不会呈现旧后端；`avn web` 启动的 Host 则无论版本都会被接入。Desktop 包更新要求被接入的 Host 在验证与激活之前停止；接入运行中的 Host 不会替换其包。第一个启动器决定提供服务的 profile 与能力。两个客户端使用同一份 Session 和工作区状态。

在安装 profile、启动或接入 Host 之前，Electron 会向用户的登录 shell（`$SHELL -ilc`，限时十秒）查询其 PATH，并把这些条目放在继承条目之前。该 shell 随 Electron 一同启动，并在启动画面加载和选择后端期间运行，因此较慢的启动文件只会把启动推迟其超出这些步骤的那部分时间。从 Finder、Dock 或桌面启动器启动时，应用只带有会话的最小 PATH，因此 Host 找不到 `npm` 或用户安装的任何工具：通过 `npm exec` 启动的 `chrome-devtools-mcp` 与 Playwright 从未运行，shell 命令也缺少用户的工具。shell 失败或超时时，Host 保留继承的 PATH，桌面壳记录一条警告。

在这些步骤之前，Electron 就已创建窗口，并从自己的 `avn-app://shell` 来源绘制启动画面；待 Host 就绪后，再把应用地址加载进同一个窗口，由客户端自己的预加载界面接续。启动画面在预加载界面的底色与墨色上绘制标记与加载标记，配色取自“外观”设置：shell 从 Aeven 主目录下 Host 的 `settings.yaml` 读取 `ui-theme.preference`，缺失或无法读取时跟随系统配色；安装发行版或排入一次更新检查的启动会在画面下方写一行短文案，该行脱离画面的排布流，并在加载标记的位置显示单色进度条：shell 只报告步骤而非字节数，因此每个发行版步骤把进度条推进到固定位置，排入的检查则以滑动显示；交接时不会发生位移：无论后面还要等待多久，进程启动后数百毫秒内就会画出产品自己的画面。任何平台都不给窗口标题栏，因此拖动窗口的条带由页面自己负责：shell 的 preload 在解析器创建文档元素时即标记该文档所属平台的窗口装饰，启动画面与客户端自己的首帧样式表各自绘制 macOS 红绿灯条带，使窗口自首次绘制的一帧起即可拖动，而不必等到客户端框架首次渲染。

通用设置中的 **后台运行** 默认开启；开启后，最后一个窗口关闭时应用会以菜单栏或系统托盘图标的形式继续运行，macOS 上的 Dock 图标会隐藏，直到再次打开窗口。运行中的桌面壳让其 Host 继续提供服务，因此 Agent 轮次与自动化会一直执行，直到从图标或应用菜单选择 **退出 Aeven**。该选项保存在 Electron 的用户数据目录中。

应用在启动后不久检查一次发行流，之后每 30 分钟检查一次；发现新版本时在后台下载，不影响读者继续工作，并在退出应用时安装。已下载的版本只通过一个原生对话框询问一次——立即重启，或留待下次退出时安装；应用菜单中的 **检查更新…** 会报告最新版本、正在进行的下载或失败原因。一个发行版是签名的应用、与之匹配的 avn 种子、Node.js 与 pnpm 组成的整体，不会分开更新。在 macOS 上，更新器安装 `latest-mac.yml` 指定的签名 ZIP，并将它的 Developer ID 签名与正在运行的应用校验；未签名的构建在发行流中没有 ZIP，无法自我更新。启动失败的那次启动仍会检查发行流：失败窗口用一行显示检查与下载进度，并用一个原生对话框询问一次是否重新启动到已下载的版本，因此无法启动的构建也能替换自己。

**关于 Aeven** 报告正在运行的应用、Electron 与已安装后端的版本：在 macOS 上位于应用菜单，在 Windows 与 Linux 上位于“帮助”菜单。

[Desktop Host overlay](../desktop-host/config/desktop.cordis.patch.yml) 为登录、推理、搜索、媒体和账户集成提供生产服务 URL；安装后的应用不需要 `.env` 文件。API 默认为 `https://aeven.io/api`；Web、媒体和 OAuth 使用 `https://aeven.io`。显式设置的 `AEVEN_API_URL`、`AEVEN_WEB_URL`、`AEVEN_MEDIA_URL` 和 `AEVEN_OAUTH_{X,APPLE,GOOGLE}_URL` 环境变量会覆盖这些默认值。提供方登录在默认浏览器中进行，浏览器最终停在 Aeven 站点，由外壳收取结果（[决定](../../.agents/notes/implemented/bug-fix/2026-10-26-desktop-sign-in-is-collected-by-the-app.zh.md)）。此后外壳在有无窗口时都保持会话，Aeven 不可达时读者仍保持登录（[决定](../../.agents/notes/implemented/bug-fix/2026-10-26-desktop-keeps-the-aeven-session.zh.md)）。参见[端点决策](../../.agents/notes/implemented/bug-fix/2026-10-14-desktop-production-service-endpoints.zh.md)。

## 关键技术决策

| 决策 | 原因 | 直接结果 |
|---|---|---|
| 发布身份 | 桌面壳 API、Web 客户端、后端与插件依赖图作为一个组合完成验证；独立版本会产生未经验证的组合，并让更新可用性含糊不清。 | Electron 与 `@aeven/cli` 始终使用同一精确版本。即使桌面壳代码不变，升级 avn 也必须发布新 Desktop 版本。 |
| 运行时 | Electron 的 Node.js 带有 Electron 补丁、fuse、ABI 与生命周期约束，而系统运行时和包管理器状态不可控。 | avn 通过内置的上游 Node.js 运行，所有包操作都使用内置 pnpm。Electron 的 Node.js、系统 Node.js、系统 pnpm 与用户的包管理器配置都不进入执行路径。 |
| 包来源 | 必须能在发布到 npm 之前从同一次源码构建打包精确的 avn，并支持离线安装；插件则需要保留为用户选择的普通 npm 包。 | 已签名应用携带本地打包的第一方 avn 包与离线 seed 存储。桌面插件仍是从固定 Desktop 注册表解析的普通 npm 依赖。 |
| Seed 传输 | Apple 公证会检查归档内的代码；把 pnpm 存储的每个文件分别放入应用，还会让应用签名记录数万个缓存条目，而单个压缩归档会放大小幅包变更。 | macOS 打包先签署每个 Mach-O CAS 对象、重写其 pnpm 哈希并再次证明离线安装，再把存储文件分配到 16 个确定性的未压缩 tar 分片。外层安装包负责压缩，差分更新可以复用未变化的分片。 |
| 状态归属 | 共享可执行依赖图会让 CLI（命令行界面）与 Desktop 相互改变 avn、Cordis、插件或原生模块版本，而两个桌面进程还可能争用同一个 profile。 | Electron 在访问任何 profile 前获取进程生命周期单实例锁，并独占 `$AVN_HOME/profiles/desktop` 及其包管理器状态。CLI 与 Desktop 共享 `$AVN_HOME` 下受支持的产品数据，但绝不共享可执行包、插件激活、锁文件或 `node_modules`。 |
| 通信 | 一个提供服务的 Host 拥有 Session 执行与持久账户状态；两个客户端都需要它的已认证端点。 | Electron 与普通浏览器使用同一个 HTTP 应用。Node IPC 承载子进程启动、显式关闭与代理询问；桌面壳自定义协议提供桌面壳自己拥有的资源。 |
| 出站网络 | 渲染进程经由 Chromium 访问网络，它遵循系统代理、PAC 脚本和系统证书库；Node.js 直接连接且只信任自带的根证书，因此要求代理或检查 HTTPS 的网络会放行渲染进程而拦下 Host。 | Host 信任系统证书库（`NODE_USE_SYSTEM_CA=1`），并为每个非回环请求通过 Node IPC 询问桌面壳 Chromium 选择的路由（HTTP、HTTPS 或 SOCKS5 代理，或直连）；代理无法连接时像 Chromium 一样回退到下一条路由（[Agent Note](../../.agents/notes/implemented/bug-fix/2026-11-16-desktop-host-follows-system-network-settings.zh.md)）。 |
| 激活 | 依赖解析、生命周期脚本、原生模块与插件启动都可能失败，目录替换期间进程也可能中断。 | 更新与插件变更先安装到 staging，并启动完整后端执行健康检查；只有成功后才替换活跃 profile，中断替换由事务日志和一个 rollback profile 恢复。 |
| 更新 | 桌面壳与 avn 独立更新会重新产生版本分裂，而桌面壳未变化的数据块不应强制完整传输。 | Electron 壳、匹配的 avn seed、Node.js 与 pnpm 组成一个已签名更新单元。平台更新产物可以复用未变化的数据块，但运行时版本选择绝不脱离 Desktop 发布。 |

[Electron 打包与更新 Agent Note](../../.agents/notes/implemented/architecture/2026-08-25-electron-desktop-packaging-and-updates.zh.md) 记录了这些决策背后的理由、替代方案、安全约束和发布验证要求。

## 安装归属

Electron 拥有保留 profile `$AVN_HOME/profiles/desktop`。其 manifest（元数据清单）通过 `avn.profile.bundles` 列出内置与已安装插件 bundle，`node_modules` 则同时包含精确版本的 `@aeven/cli`、与之匹配的私有 `@aeven/desktop-host` 和所有桌面插件。把 Electron 专用进程入口与 overlay 放入私有应用包，可以避免 Desktop 实现成为公共 CLI 包的一部分。CLI 不能启动或修改该 profile。Electron 始终调用自身内置的 Node.js 与 pnpm，并把存储固定在 `$AVN_HOME/desktop/pnpm/store`；它绝不使用系统 pnpm 或调用方的 npm/pnpm 配置。

avn 主渲染进程只获得桌面协议标记。独立插件窗口获得结构化的列出、安装、移除、更新和更新检查操作；两个渲染进程都拿不到文件系统、原始 Electron IPC、shell 或任意 pnpm 参数。

链接点击与右键菜单同样分工。窗口自己不打开任何浏览器：内容请求打开的地址会被上报给页面（`external-links.ts`），由页面在侧边栏浏览器、agent 所驱动的 Host Chromium，或系统浏览器中打开；从未订阅的页面仍走操作系统交接。右键菜单在本进程中绘制，但由页面描述（`app-menu.ts`、`context-menu.ts`），因为页面才知道自己的链接与文件名意味着什么：shell 校验这些行，弹出原生菜单，并把读者所选的行回传给页面。一行可以带勾选标记，或指定一个编辑操作（撤销、重做、剪切、拷贝、粘贴、全选），由 shell 像其自身的右键菜单那样在页面上执行。侧边栏地址栏与 agent 导航接受 HTTP(S) 和 `file:` URL；本地页面仍使用 guest 的沙箱、上下文隔离，并禁用 Node integration。agent 驱动 guest 期间及其最后一次操作后的一分钟内，该 guest 关闭后台节流（`browser-guests.ts`）：被节流的 guest 在隐藏或被遮挡的窗口中不绘制帧，agent 关闭的菜单或对话框便永远关不完，其遮罩会截走下一次点击。

Electron 根据应用 locale 选择类型化的英文或中文桌面壳文案，并以英文作为 fallback。菜单、原生对话框与插件管理渲染进程使用同一 locale 数据；仓库的 Client UI i18n gate 会检查这些桌面源文件。

### Seed 安装

Windows 最多并发解包十六个已验证的存储分片，因为 `tar` 会在每个 Windows 解包器内部串行写入文件。清理失败的解包目录之前，所有写入器都会完成；POSIX 保留每个解包器内部的文件并发。

Windows 的 seed 准备会先合并经评审的 CommonJS 依赖，再记录 profile 布局。原有模块路径、具名导出与类身份保持不变；原生模块与依赖平台相对路径的资源保留原文件。经评审的 ES module 包把每个原有模块路径保留为同一个共享分片之上的 facade，因此深层导入仍可解析，Host 也只需加载一个模块而不是数百个。Electron 以 `$AVN_HOME/runtime/compile-cache` 下的 `NODE_COMPILE_CACHE` 启动后端，因此之后的启动会为同一模块图复用已编译字节码。staged 健康检查 Host 不使用该缓存，因为 Node.js 按模块路径为缓存代码建键，而 staging 路径不会再次加载。该[依赖合并决策](../../.agents/notes/implemented/process/2026-10-30-host-dependency-bundles.zh.md)记录了排除项与验证证据。

安装包内的 seed 是安装工具包，不是可以直接运行的 `node_modules` 目录。生成的 pnpm workspace 与仓库策略一致：明确允许必要的原生依赖构建，并拒绝 onnxruntime-node 的 CUDA provider 下载。它的 `overrides` 移除 Host 从不加载的依赖边，即 Web 前端 `dist` 与插件客户端 bundle 已经包含的浏览器库；Transformers.js 与附件读取器共用同一个 `sharp` 版本。Intel macOS 的 seed 还会把 Transformers.js 固定的 onnxruntime-node 版本替换为 1.23.2，即最新一个提供 darwin/x64 绑定的版本；其他目标保留固定版本，其绑定不再在退出时中止 Host。打包过程会生成锁文件，在禁用生命周期脚本的情况下在线物化生产依赖图，从存储中裁剪运行时从不加载的第三方文件，删除 `node_modules` 以及所有临时 pnpm cache、配置和 state 目录，然后只使用最终存储完成一次完整离线安装，并验证私有 Desktop Host 的入口与 overlay 均存在。macOS 构建随后暂存 pnpm 内容寻址存储中的每个 Mach-O 对象，最多并发签署四个独立副本，并且只在所有签名成功后才更新受影响的 SHA-512 索引记录。再一次离线安装会在分片前证明重写后的存储；准备过程随后解包最终归档，并验证每个内嵌签名。签名 seed 保留发布身份、本地第一方 tarball 及其描述文件、项目元数据、锁文件、完整性清单，以及在用户机器上重复该安装所需的 pnpm 存储内容。

| Seed 内容 | 可写目标或用途 |
|---|---|
| `integrity.json` 与 `desktop-packages.json` | 在修改包状态前验证清单记录的每个 seed 文件、本地 tarball 哈希以及绑定的 avn 与 Desktop Host 版本。 |
| `store-archives.json` 与 `store-archives/*.tar` | 验证确定性的未压缩分片，把存储中缺少的文件解包到唯一的 Desktop staging 目录，通过重命名移入存储，并以事务方式把 pnpm 的版本化 SQLite 包索引合并进 `$AVN_HOME/desktop/pnpm/store`，且不移除已经为 Desktop 插件下载的包。 |
| 项目元数据与 `desktop-packages/` | 复制到唯一的 `$AVN_HOME/desktop/staging/<transaction-id>/profile` 项目。 |
| Windows `profile-layout.json` | 通过硬链接 seed 存储对象并重定位 pnpm 元数据，重建打包时验证过的包目录树；不运行初始 pnpm 安装或构建脚本。 |
| 锁文件与本地包映射 | 驱动内置 pnpm 完成安装，且不会从 npm 解析已打包的核心包名。 |

启动过程把 seed 安装或校准为一个串行事务：

1. 恢复中断的激活事务日志，读取 seed 的本地包集描述文件，并要求 seed 版本等于 Electron 应用版本。
2. 如果活跃 profile 的 `desktop-release.json` 与 `desktop-packages.json` 与 seed 中的文件逐字节相同，且已安装的 avn 与 Desktop Host 版本匹配，则直接复用，既不重新安装，也不对 seed 或任何 tarball 计算哈希。预发布构建会在重新构建与 Host 协议变更之间沿用同一版本号，因此由 tarball 摘要与协议号而非版本号单独决定。
3. 否则验证完整 seed 清单、本地包集与每个归档条目，把私有存储中缺少（同路径同大小的文件不存在）的存储文件解包到 Desktop 拥有的临时 staging 目录，通过重命名把这些文件移入存储并合并 SQLite 包索引记录，再创建 staging profile。Windows 重建[预计算 profile 布局](../../.agents/notes/implemented/bug-fix/2026-10-29-windows-precomputed-profile-layout.zh.md)，布局未经解包而复用的每个存储对象都会在链接第一个文件之前通过 SHA-512 校验；POSIX 通过内置 Node.js 与 pnpm 执行 `pnpm install --offline --frozen-lockfile --trust-lockfile`。Seed 记录替换匹配的索引键，插件专属记录继续保留。
4. Electron 升级时，从旧活跃 profile 读取每个插件的名称和精确版本，再通过现有 Desktop pnpm 状态以 `--offline` 把这些版本加入 staging。只读取旧 profile 的 `package.json` bundle 列表与已安装插件清单，因此由较旧 Host 协议或工作区格式写入的 profile 仍可升级。首次安装不执行插件恢复。
5. 停止活跃后端，启动并停止完整的 staging 后端执行健康检查，再在激活前重新启动活跃后端。这种串行方式避免两个桌面后端共享 `$AVN_HOME`；安装错误或插件不兼容会删除 staging，并保持活跃 profile 不变。在 macOS 或 Linux 上启动时尚无后端运行，因此改为在激活期间从最终 profile 启动一次提供服务的后端；启动失败会拒绝并撤销激活。Windows 保留 staging 启动，因为启动失败后留在 profile 目录中的进程可能阻止撤销时的重命名。
6. 在每次目录移动前先持久化下一个激活阶段，把活跃 profile 移到 `$AVN_HOME/desktop/rollback/profile`，再把 staging 移到 `$AVN_HOME/profiles/desktop`。恢复过程同时检查日志与真实的 profile、rollback 和 staging 目录，因此在写入后、移动前的任一间隙中断后仍会恢复或保留一个完整 profile。
7. 仍持有事务锁时，删除活跃、rollback 或 prepared profile 的任何 `pnpm-lock.yaml` 都未列出其 integrity 的存储包：先在一个事务中删除它们的索引行，再删除剩余行都不再引用的内容对象。不使用 pnpm 的 `store prune`，因为它会删除每个只有一个硬链接的对象，而 APFS 克隆让每个对象都只有一个链接。同一轮收集还会删除这些 lockfile 都未列出其 tarball 的每个 `file+desktop-packages+<tarball>` integrity 目录。若某个已存在的 profile 没有 lockfile，存储保持不变；收集失败也绝不会让激活失败（[说明](../../.agents/notes/implemented/bug-fix/2026-11-16-desktop-store-collection.zh.md)）。

每个事务都在 Electron 进程自己的一个 worker 线程（`src/release-worker.ts`）中运行，因此哈希计算、解包、目录删除与存储收集都不占用主线程。主线程执行第 2 步的比较（profile 已是当前版本时不启动 worker），以及第 5、6 步的后端生命周期钩子，worker 通过消息请求这些钩子（[说明](../../.agents/notes/implemented/architecture/2026-12-06-desktop-package-transactions-run-in-a-worker-thread.zh.md)）。

GUI 插件修改会在把注册表包安装到共享 Desktop pnpm 存储后，使用相同的 staging、健康检查、激活与 rollback 路径。

进程生命周期 Electron 锁是桌面端的主要 owner。事务锁用于纵深防御：准备本地状态时记录 Electron，在 pnpm worker 仍可能写入时记录该 worker，worker 退出后再把 owner 交还 Electron。后续进程不会把仍然存活的孤儿 worker 误判为陈旧事务。

## 开发

`dev:desktop` 会构建当前 Host、客户端 bundle、Web 前端和 Electron 壳，把已构建的 CLI 包、私有 Desktop Host 包及其 workspace 依赖投影为一次性桌面 npm 项目，然后直接启动 Electron；这条路径不下载安装包内的 Node.js，也不从 npm 解析 avn：

```sh
pnpm run dev:desktop
```

开发时使用读者自己的 Aeven home，因此开发应用显示与 CLI 和 Web 相同的会话和工作区；若已有 `avn web` Host 服务该 home，外壳会接管它，而不会在其上启动第二个 Host。Host 在开始启动时即占用该 home 的租约，因此在其启动期间打开的外壳会最多等待 30 秒，直到被租约记录的 Host 公布其 URL 并响应；若外壳改为启动自己的 Host，会打印原因。开发启动会刷新一次性 npm 项目的内容，同时保留项目目录，让仍在运行的 Host 继续使用其工作目录。一次性 npm 项目位于 `apps/desktop/.desktop-build/development/project`，Electron 浏览器数据则位于 `apps/desktop/.desktop-build/development/electron-user-data`。显式 `AVN_HOME` 可选择另一个 Aeven home。Renderer DevTools 默认自动打开，Main、Renderer 和 avn Host 调试端口依次为 9229、9222 和 9230。`AVN_DESKTOP_MAIN_INSPECT_PORT`、`AVN_DESKTOP_RENDERER_DEBUG_PORT` 与 `AVN_DESKTOP_HOST_INSPECT_PORT` 可以替换这些端口，`AVN_DESKTOP_OPEN_DEVTOOLS=0` 则保持 Renderer 调试窗口关闭。

显式构建完成后，`start:desktop` 会重新生成一次性项目，并跳过构建直接启动已有产物：

```sh
pnpm run start:desktop
```

Workspace 开发使用调用命令的 Node.js 运行当前 CLI 与私有 Desktop Host 包，并禁用桌面包修改；只有该模式明确链接的一次性 profile 可以从自身目录外解析 bundle。需要验证内置 Node.js、内置 pnpm、发布 seed、插件安装、staging 和 rollback 时，应运行未打包应用。

## 打包

正常打包只需执行一条完整命令。该命令会先准备发布资源，再生成宿主平台的安装包与更新元数据。所有目标都要求通过 `AVN_DESKTOP_APP_ID` 提供反向域名形式的应用 ID。所有目标还要求提供 `AEVEN_API_URL`；打包会把它连同已设置的 `AEVEN_WEB_URL`、`AEVEN_MEDIA_URL`、`AEVEN_OAUTH_X_URL`、`AEVEN_OAUTH_APPLE_URL`、`AEVEN_OAUTH_GOOGLE_URL`、`AEVEN_OAUTH_PASSKEY_URL` 与 `SLACK_CLIENT_ID` 作为 `aevenDeployment` 记录在应用的 `package.json` 中；已安装的副本没有 `.env`，因此外壳会把这些值传给它的 Host，启动环境已设置的值优先。在本地，打包与 `AVN_DESKTOP_APP_ID` 一样从仓库根目录的 `.env` 读取它们。macOS 目标还要求通过 `AVN_DESKTOP_MACOS_SIGNING_IDENTITY` 提供 electron-builder 证书限定名，通过 `AVN_DESKTOP_MACOS_TEAM_ID` 提供对应的 10 字符 Apple Team ID，并提供一套完整的 notarytool 凭据方案。App Store Connect API Key 方式使用以下变量：

```sh
export AVN_DESKTOP_APP_ID='<reverse-DNS application ID>'
export AVN_DESKTOP_MACOS_SIGNING_IDENTITY='<certificate name without the Developer ID Application prefix>'
export AVN_DESKTOP_MACOS_TEAM_ID='<10-character Apple Team ID>'
export APPLE_API_KEY='<absolute path to the .p8 file>'
export APPLE_API_KEY_ID='<App Store Connect API Key ID>'
export APPLE_API_ISSUER='<App Store Connect issuer UUID>'
```

无需提前执行 `prepare:desktop`：

```sh
pnpm run package:desktop
```

发布自动化使用固定目标命令，确保运行时准备、seed 安装与 electron-builder 接收相同的平台和架构：

```sh
pnpm run package:desktop:mac:arm64
pnpm run package:desktop:win:arm64
pnpm run package:desktop:win:x64
```

应用要求 macOS 14 或更高版本，即内置 onnxruntime-node 二进制文件的最低版本；Desktop Host 以 `--expose-internals` 启动 Node.js，因为 Cordis Loader 的回退依赖 node-addon-require-builtin 发布的 darwin-arm64 构建只能在 macOS 15 上加载。macOS arm64 命令要求 Apple Silicon；Intel Mac 不是 Desktop 构建目标，因为 MemOS embedding 所需的 onnxruntime-node 不发布 Intel macOS 二进制文件。每个 Windows 命令都要求 Windows 宿主上的 Node.js 进程与目标架构一致：`win:arm64` 使用 arm64 Node.js，`win:x64` 使用 x64 Node.js。Windows on ARM 也可以构建 `win:x64`，在模拟下运行 x64 Node.js 运行时与 Whisper worker；除 ARM64 工具外还需要 Visual Studio 的 x64 构建工具（`MSVC … x64/x86 build tools`）。Linux arm64 与 x64 命令要求架构相同的 Linux 宿主。

每个目标都在 `apps/desktop/.desktop-build/targets/<target>/` 下持有自己的打包输入、已准备运行时、包集合、seed、pnpm 准备状态、未打包应用、更新元数据和最终产物。Node.js 归档缓存继续由 `.desktop-build/downloads` 共享，因为每个归档文件名都包含版本、平台和架构，并且在解包前经过验证。目标构建绝不读取其他目标的可变准备状态。

### 图标

`resources/` 存放应用图标，`installer/assets/` 存放 NSIS 侧边栏图片；每个位图都按自身边长从同目录的 SVG 渲染。macOS 的应用与挂载后的 DMG 卷使用 `icon-macos.icns`，Windows 的可执行文件、安装程序与卸载程序使用 `icon-windows.ico`，Linux 包使用 `linux/icons/`，为 16 至 512 px 的每个图标主题尺寸各提供一个 PNG，未打包的 Linux 运行则使用 `icon-macos.png`。`installer-sidebar.bmp` 填充 Windows 安装程序与卸载程序的欢迎页和完成页。`installer/appx/` 存放 Microsoft Store 磁贴图片，每张都从 `resources/icon-windows.svg` 按包清单解析的某个缩放比例或目标尺寸渲染。后台运行图标在 Windows 上使用 `tray-windows.ico`（16–64 px），在 macOS 上使用菜单栏模板图 `trayTemplate.png`（19 px，附 `@2x`），在 Linux 上使用 `linux/icons/24x24.png`。

### Linux 软件包

Linux 目标会生成未经代码签名的 AppImage 与 `.deb`。可以在架构匹配的 Linux 宿主上构建，也可以在任意 Docker 宿主上使用 `:docker` 命令构建：

```sh
pnpm run package:desktop:linux:arm64:docker
pnpm run package:desktop:linux:x64:docker
```

Docker 命令会为目标架构构建 `linux-builder.Dockerfile`，把 git 会提交的文件连同 `.git` 以流的形式送入容器，在容器中全新安装依赖后运行 Linux 打包命令，再把顶层产物复制到 `apps/desktop/.desktop-build/targets/<target>/artifacts`。它会转发 `AVN_DESKTOP_APP_ID`，并把 pnpm store 保存在 `avn-desktop-linux-pnpm-store` 卷中。目标架构与 Docker 宿主不同时会在模拟下运行。`.deb` 会安装 Chromium 沙箱辅助程序；Ubuntu 24.04 等限制非特权用户命名空间的发行版在缺少它时可能拒绝启动 AppImage。发布 workflow 在原生 runner 上构建两个 Linux 目标。

### 发布版本

发布版本是 `Aeven-AI/Aeven` 的 GitHub Release，由 `.github/workflows/release-desktop.yml` 构建并发布。推送与根目录 `package.json` 版本一致的标签（例如 `v0.3.5-alpha`），或手动启动该 workflow，并通过其 `targets` 输入以逗号分隔列出要构建的发布目标（`all` 表示全部）；手动运行只把安装包保留为 workflow artifact，除非设置了 `publish` 输入，而该输入需要全部目标。它在 `windows-latest` 上构建 `win-x64`、在 `windows-11-arm` 上构建 `win-arm64`、在 `macos-15` 上构建 `mac-arm64`、在 `macos-15-intel` 上构建 `mac-x64`、在 `ubuntu-24.04` 上构建 `linux-x64`、在 `ubuntu-24.04-arm` 上构建 `linux-arm64`，另外每种 macOS 架构都有一个始终不签名的构建，在公证尚未完成时提供其 `-unsigned` DMG。每个完成的目标通过 `.github/workflows/release-desktop-target.yml` 上传，无需等待其他构建。上传作业串行排队，先上传安装包，再上传更新元数据。版本在所有目标上传完成前保持草稿，因为 electron-updater 只读取最新的公开版本，缺少某平台更新元数据的版本会让该平台看不到所有更早的更新；重新运行失败的目标即可发布。带预发布标识的版本会以 prerelease 发布。Linux 立即发布其目标专用的更新元数据。Windows 与 macOS 各自只在两个架构都上传后发布共享更新元数据，因为当前架构的安装包缺失时，electron-updater 可能选择其他架构。带架构后缀的元数据保留为发布资产，供 `scripts/merge-update-manifests.ts` 合并；不签名的 macOS 目标只提供 DMG。

每个 Windows 与 macOS 目标在全部对应 secret 存在时签名，全部缺失时以 `--unsigned` 构建，只存在一部分时失败；Linux 包不带代码签名。Windows 签名使用 Azure Trusted Signing（见下文）；macOS 签名需要 `MACOS_CERTIFICATE_P12`（base64 编码的 Developer ID Application 证书与私钥）、`MACOS_CERTIFICATE_PASSWORD`、`AVN_DESKTOP_MACOS_SIGNING_IDENTITY`、`AVN_DESKTOP_MACOS_TEAM_ID`，以及 App Store Connect API key：`APPLE_API_KEY_P8`（`.p8` 文件内容）、`APPLE_API_KEY_ID` 与 `APPLE_API_ISSUER`。仓库变量 `AVN_DESKTOP_APP_ID` 设置应用 ID，默认为 `com.aeven.desktop`。本地打包时，shell 未设置 `AVN_DESKTOP_APP_ID` 时会从仓库根目录 `.env` 读取它，这是唯一读取的打包设置。

macOS 配置使用必填发布环境，不会接受钥匙串中最先发现的证书。空值、格式错误的 Team ID、包含 electron-builder 不支持的 `Developer ID Application:` 前缀的签名身份，以及不完整的公证凭据都会被拒绝。macOS 打包要求已配置的身份及其私钥可用。打包会在打包 Whisper worker 与 WhatsApp 连接器的平台包之前，把该身份、安全时间戳与 hardened runtime 应用到它们的可执行文件，seed 准备则把它们应用到 pnpm 存储中的每个 Mach-O 文件；应用签名完成后，深度严格检查会拒绝其他叶证书 Authority 或 Team ID，验证通过才生成发布产物。签名后钩子会在封装前公证应用并为其票据钉票，只重试 Apple 丢失的票据查询；DMG 由 electron-builder 签署。DMG 的 artifact-completion 钩子随后会公证它并钉票，再要求其身份、票据与 Gatekeeper 验证全部通过；只有钩子成功，electron-builder 才能发布该文件。私钥可以来自登录钥匙串或 electron-builder 的标准 `CSC_LINK` 输入；环境中的 `CSC_NAME` 与证书发现顺序都不能选择发布所有者。公证凭据也可以使用 electron-builder 支持的完整 Apple ID 或钥匙串 profile 方式。手动执行 `pnpm --dir apps/desktop run verify:mac-signature -- <path-to-app>` 重复应用检查时，也必须提供两个 macOS 身份变量。

### Windows 签名

签名的 Windows 构建会通过 Azure Trusted Signing，使用 electron-builder 的 `win.azureSignOptions` 签署可执行文件、安装包及卸载程序。它读取 `AZURE_TRUSTED_SIGNING_ENDPOINT`、`AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`、`AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME` 与 `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`，Azure SDK 则通过 `AZURE_TENANT_ID`、`AZURE_CLIENT_ID` 与 `AZURE_CLIENT_SECRET` 认证服务主体。构建主机上不存放证书或令牌。打包会把这些字段从构建与 seed 准备子进程中移除，只交给 electron-builder；缺少它们时，签名的 Windows 构建会在预检时停止，`--unsigned` 则不签名构建。

### Microsoft Store 包

每条 Windows 打包命令还会把未打包的应用打成 `aeven-<version>-win-<arch>-store.appx`，供 Partner Center 以 "Æven" 预留的 Microsoft Store 产品（Store ID `9P7Q0BFG2Z9B`）使用。第二次 electron-builder 运行带 `--prepackaged` 与 `AVN_DESKTOP_STORE_PACKAGE=1`，打包安装程序所携带的应用（包括已签名的可执行文件），包本身保持未签名：Store 会为其分发的包签名，而 Windows 不会安装来自其他来源的未签名包。`scripts/electron-builder-config.mjs` 中的 `MICROSOFT_STORE_IDENTITY` 保存 Partner Center 分配的身份；身份或显示名称不一致的包会被 Store 拒绝。

Store 包使用 electron-builder 自带的清单模板，要求 Windows 10 1809（`10.0.17763.0`）或更高版本，除 `runFullTrust` 外不声明任何受限功能。因此应用对 AppData 和 `HKCU` 的所有写入，包括代理的工具在那里的写入，Windows 都会虚拟化：Store 安装保留自己的 `%APPDATA%\Aeven` 配置和单实例锁，与 NSIS 安装互不相干，卸载该包时它们会被删除。Aeven 主目录位于 AppData 之外，从不被虚拟化。浏览器扩展通过回环 WebSocket 连接 Store 安装：应用为旧扩展写入的原生消息主机键落在包的虚拟化注册表中，浏览器不会读取那里。Store 安装在清单中声明 `aeven://` 协议，且从不运行 electron-updater，因为由 Store 替换它的包。发布工作流把每个架构的包作为 `store-win-<arch>` 工作流产物上传，而不是发布资产；两个包都放进同一个 Partner Center 提交。

使用对应的 `:dir` 命令可以生成可直接运行的应用目录，而不是安装包，例如：

```sh
pnpm run package:desktop:dir
pnpm run package:desktop:mac:arm64:dir
```

没有 Apple Developer ID 或 Windows 代码签名证书时，使用对应的 `:unsigned` 命令构建产物：

```sh
pnpm run package:desktop:mac:arm64:unsigned
pnpm run package:desktop:win:arm64:unsigned
pnpm run package:desktop:win:x64:unsigned
```

未签名构建会跳过 seed 签名、应用与安装包签名、macOS 公证、以及 DMG 公证钩子。在 macOS 上，由于 Apple Silicon 不会启动没有签名的代码，electron-builder 会以不启用 hardened runtime 的方式对应用进行 ad-hoc 签名；测试者移除下载副本的隔离属性之前，Gatekeeper 会拦截它。Windows SmartScreen 会在未签名安装包运行前发出警告。每个目标仍要求在其对应的宿主平台上构建，并要求 `AVN_DESKTOP_APP_ID`。

未签名产物带有 `-unsigned` 后缀，例如 `aeven-<version>-win-arm64-unsigned.exe`，因此在共享的产物目录中不会被误认为发布安装包。

每条打包命令都会先检查 desktop 与 avn 版本一致，为目标生成 electron-builder 配置（应用 ID、macOS 签名与公证设置、Windows Azure Trusted Signing 字段），并运行 `tar`、`npm`、Go 与 CMake，在任何构建步骤开始前报告全部问题。仅准备的运行会跳过签名设置。加上 `--check` 可在检查后停止：

```sh
pnpm run package:desktop:win:arm64:unsigned --check
```

需要检查或诊断为宿主目标准备的资源而不调用 electron-builder 时，可以让同一流水线在准备完成后停止：

```sh
pnpm run prepare:desktop
```

这条诊断命令是另一种停止位置，并非两条命令构建流程的前半段。之后执行 `package:desktop*` 时仍会重新完成正式构建与准备，避免使用陈旧的 avn 包、运行时文件或 seed 内容。

每条打包命令都会先执行仓库的正式构建，打包 avn 与 vendored 包族，在本地打包私有 Desktop Host 包，并打包 Landlock 入口，然后再准备发布资源。`prepare:packages` 选择分别以 `@aeven/cli` 和 `@aeven/desktop-host` 为根的第一方生产依赖闭包之并集，验证私有 Host tarball 同时包含 `lib/index.js` 与 `config/desktop.cordis.patch.yml`，把选中的 tarball 复制到 seed 输入，并记录其大小与 SHA-512 完整性。Host 包不会发布到 npm；它的 `files` manifest 只包含该运行入口与 overlay。公共包 tarball 仍是由各包发布 manifest 控制的正式 `pnpm pack` 输出，因此 Desktop 不增加第二套过滤规则，会保留 `lib/types` 等已发布声明，也不会独立删除或增加 source map。注册表包则在 seed 分片之前移除所有 Desktop 代码路径都不会加载的文件：source map、TypeScript 声明与源码、Windows 调试符号、发布历史 Markdown、其他平台与架构的预编译二进制，以及 `scripts/seed-store-prune.ts` 中按版本固定的逐包条目（未使用的 Tesseract 内核、未使用的 Tesseract 语言模型、pdf.js 浏览器构建、非 Windows 目标上 node-pty 的 ConPTY 载荷、Claude Code CLI 二进制文件，以及 LibreOffice 引擎；后两者由各自的包在首次使用时下载）。裁剪会重写每条受影响的 SHA-512 索引记录，并删除不再被任何记录引用的内容，因此离线安装验证、macOS 签名和 `integrity.json` 都覆盖裁剪后的存储；按版本固定的规则若未移除任何文件，构建会失败，直到有人对照升级后的包重新审查该规则。复用 seed 中注册表包的插件安装会得到裁剪后的文件集合。avn 发布版本更新会同步更新两个私有 Desktop manifest、仓库根与可发布 workspace；打包还会要求根 avn 包、Desktop Host 包与 Electron 包使用同一版本。构建 Desktop 应用前不要求 avn 或私有 Host 已发布到 npm。`prepare:runtime` 从 Node.js 官方发行服务下载 Node.js 24.17.0，在解压前验证其 SHA-256 条目，并在兼容的构建宿主上执行准备完成的目标二进制文件以验证其报告版本。它复制桌面包声明的 pnpm 版本，并把两个运行时版本记录进发布 seed。它还从固定的上游 `cua-driver-rs` 发行版下载目标平台的 Cua Driver 可执行文件，验证其 SHA-256 条目，并放入 `runtime/cua-driver`；除非启动环境已指定驱动，打包后的外壳会把 `AVN_CUA_DRIVER` 设为该驱动并设置 `AVN_CUA_DRIVER_EMBEDDED=1`，因此计算机使用无需单独安装，macOS 也会直接为 Aeven 本身请求辅助功能与屏幕录制权限。`prepare:seed` 运行该目标 Node.js 与内置 pnpm，因此按平台和 CPU 过滤的可选依赖会使 pnpm 存储与 seed 成为目标专用内容。它生成本地核心包映射、禁用全局 virtual 存储、从 npm 物化外部生产依赖并禁用生命周期脚本、删除 `node_modules` 以及所有临时 pnpm cache、配置和 state，证明完整依赖图可以离线安装并包含私有 Host 的入口与 overlay，在适用时执行 macOS 重写，再通过一次离线安装证明重写后的存储，删除临时 pnpm 项目注册，删除字节与随附第一方 tarball 完全相同且没有 registry 包引用的存储对象，然后把松散存储替换为 16 个确定性的未压缩 tar 分片。在用户机器上，种子激活会在合并之前从 `desktop-packages/*.tgz` 把这些对象恢复到 staging 存储中。它会解包这些最终分片，并在生成清单前验证每个内嵌 macOS 签名。后续 GUI 插件操作保留本地核心包映射，同时从固定的 Desktop npm 注册表解析插件包及其外部依赖。`electron-builder` 把各目标的平台产物写到 `apps/desktop/.desktop-build/targets/<target>/artifacts`；后续版本会保留不同名称的不可变安装包与 blockmap，但会替换该目标的未打包应用、诊断文件、完成记录与频道元数据。

未打包产物包含四块相互独立的体积：只保留客户端 `en` 与 `zh` 语言对应 Chromium 语言包的 Electron、离线 seed 存储分片与本地 avn tarball、上游 Node.js 与 pnpm 运行时，以及很小的桌面壳应用。分片不压缩，使外层 DMG、ZIP 或 NSIS 压缩器与差分更新器可以处理稳定的数据区间。文件系统占用不等于安装包下载大小，因此必须分别测量。打包应用首次启动时还会先把 seed 存储解包到 `$AVN_HOME/desktop/pnpm/store`，再安装可写 profile，因此发布验证必须同时测量应用与 Aeven home 的磁盘占用。

## 更新

打包应用会在主窗口打开十秒后检查目标专用的发布流；本地化的 **检查更新…** 菜单项会手动触发同一检查。应用自己的弹窗是唯一的更新界面：它随检查打开，用共享的加载标记与百分比跟随下载，并在已签名的发布落到磁盘后询问 **重启并安装** 还是 **稍后**。自动检查发现的发布会在读者继续工作的同时下载，并在下载完成后打开该弹窗一次。重启会停止 avn 子进程，并把替换交给 electron-updater；退出时不会安装任何东西，因此无人回答的发布会保持暂存，并在下次启动时清理。下次启动还会先校准版本绑定的 seed，再重新打开产品窗口。

Electron-builder 生成 GitHub provider 频道元数据（`latest.yml`，预发布版本则为 `alpha.yml` 等），打包后的更新器读取 `Aeven-AI/Aeven` 的最新 Release。NSIS 差分包与 macOS ZIP 目标让 electron-updater 可以复用未变化的数据块；供手动安装的 DMG 经过公证，但不生成 blockmap，因为它不是 macOS updater 的载荷。Seed 与桌面壳仍属于同一个 Desktop 发布，在配置了平台签名时签名。

## 底层开发覆盖项

`AVN_DESKTOP_NODE_BINARY`、`AVN_DESKTOP_PNPM_ENTRY`、`AVN_DESKTOP_SEED_DIR` 和 `AVN_DESKTOP_DEV_PROJECT_DIR` 可以为未打包 Electron 进程选择明确的资源。打包应用会忽略这些变量，并从 `process.resourcesPath` 解析签名资源。

## 已知限制

- Desktop 禁用 Web 的「在本地应用中打开…」操作，因为其 Host 插件依赖 HTTP 路由，而 Desktop 不提供 `webServer`。
- 发布签名、公证、更新托管和跨上一版本的已安装产物验证需要生产发布环境。
- 在 Windows 上，停止来自其他发布版本的桌面启动 Host 会直接终止进程而不执行其销毁流程，因为 Windows 不会发送进程可以处理的终止信号。
- 桌面启动的 Host 若在一次启动后的 30 秒内既不应答也不停止，会被直接结束而不执行其销毁流程并被替换，因此它仍在运行的回合会丢失。由终端运行的 Host 绝不会被结束；启动会失败并给出其进程 id。
- 呈现其他进程所启动 Host 的桌面壳退出时不会请求运行中任务的确认，因为只有启动该 Host 的桌面壳能向它查询运行中的轮次。
- 依赖包含 lifecycle script 的桌面插件，只有其包名进入桌面项目经过评审的 `allowBuilds` 策略后才能安装。
- 桌面壳与 CLI avn 共享 `$AVN_HOME` 下的会话、设置、凭据、工作区和存储，但可执行包、插件激活、锁文件与包管理器状态彼此隔离。
