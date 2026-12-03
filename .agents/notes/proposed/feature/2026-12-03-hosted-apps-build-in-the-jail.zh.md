# Agent Note：托管应用从共享模板在账户 jail 中构建

Status: proposed

[English](2026-12-03-hosted-apps-build-in-the-jail.md) | 中文

## 问题

在桌面端，对话可以创建 Vite 应用，Files 面板通过开发服务器显示其运行效果（[应用预览使用独立源](../../implemented/feature/2026-12-03-app-preview-on-its-own-origin.zh.md)）。托管版 Aeven Web 做不到：那里禁用了 `app-preview`，而开发服务器会成为所有账户的长期进程，运行在同时承载 API 和数据库的同一台机器上。2026-12-03 为本记录所做的调研发现，Lovable、v0 和 Replit 将每个预览运行在租用的 microVM 中，每预览小时约 0.06–0.12 美元；2026-12-03，用户明确表示 Æven 处于开发者预览阶段期间不承担任何费用。

账户 jail（[`avn-sandbox-jail`](../../../../packages/sandbox/sandbox-jail/README.zh.md)）已经在每账户的 CPU、内存、进程和磁盘限制下为每个托管账户运行 Node，其出站代理允许 `npm install` 访问包仓库。每个应用安装一次会占用账户 5 GiB、200,000 个文件配额中的 200–400 MB 和约 30,000 个文件，并消耗一分钟以上的 CPU。

## 提议

托管对话在自己的账户 jail 中用 `vite build` 构建应用，项目的包来自机器上一个只读模板，Files 面板从应用的预览站点显示构建输出。托管应用是用 Vite 构建的新 React 应用，需要路由时使用 TanStack Router；在托管端，构建轻量比包的选择更重要。带有自身包的已有应用在桌面端构建，桌面端保留开发服务器并安装项目所需的任何包；在托管 Host 上，智能体会说明这一点，而不是安装这些包。

### 模板

运行时镜像在 `/opt/aeven-sandbox/app-template/<version>/` 中保存一个固定版本的应用模板：`project/` 文件夹包含初始源码，`node_modules/` 文件夹依据仓库中与 jail 其他主机脚本放在一起的锁文件安装一次，另有一个 `vendor/` 文件夹。新的 `host/install-app-template.sh` 以 root 身份在所有 jail 之外安装某个版本，并将 `current` 指向它；旧版本保留到没有账户文件夹链接它为止。第一个版本包含 Vite 8、TypeScript 7、React、Tailwind CSS 及 `@tailwindcss/vite`、TanStack Router、TanStack Query、shadcn/ui 组件导入的包（Radix UI、`class-variance-authority`、`clsx`、`tailwind-merge`、`tw-animate-css`）、`lucide-react`、Zod、React Hook Form、`date-fns`、Recharts、Sonner 和 Motion。

`vendor/` 保存由 Rolldown 一次性预构建的模板各运行时包，均为压缩后的生产环境 ESM，每个导入说明符一个文件并共享公共 chunk，另附列出这些文件的 import map。`https://vendor.aeven.app/<version>/` 由 pink 的 nginx 以不可变文件形式提供该文件夹，并带上 `Access-Control-Allow-Origin: *`，因为页面以跨源模块加载它们，因此浏览器对其打开的所有预览和已发布应用只需下载一次 React 或 Radix UI。`lucide-react`、Tailwind CSS 和 `tw-animate-css` 留在每个应用自己的 bundle 中，因为应用只用到 Lucide 1,600 个图标中的少数几个，而 Tailwind 的输出取决于应用自身的类名。

项目的 `vite.config.ts` 使用模板中的一个插件 `aeven-app/vite`：它把预构建的包排除在 bundle 之外，把 import map 写入 `index.html`，启用 Rolldown 的 lazy barrel 优化，使 Lucide 其余图标这类未使用的再导出永不编译，由于 jail 以只读方式挂载镜像而把 Vite 的 `cacheDir` 保持在项目内的 `.vite`，并把 `@/` 映射到 `src/`。路由是用 `createRoute` 声明的基于代码的 TanStack Router 路由，因此构建时不运行路由生成器；路径栏的路由列表读取它们的 `path` 字段。

### 创建和构建应用

jail `PATH` 上的命令 `aeven-new-app <folder>` 将 `project/` 复制到该文件夹，并把 `node_modules` 设为指向带版本号模板 `node_modules` 的链接，因此移动 `current` 不会改变已有应用。无法添加模板之外的包。即使缓存离线，npm 也会用所有包的私有副本替换该链接，因此镜像在 jail 的 `PATH` 上为 `npm` 和 `pnpm` 放置一个守卫：在 `node_modules` 链接到模板的文件夹中，它拒绝安装、更新或删除，并给出指向 Æven Desktop 的提示，其他调用都交给真正的包管理器。

智能体每次修改后通过 bash 工具运行 `aeven-build`，与其他命令一样，因此构建失败就是同一轮中该命令的输出，账户的 cgroup 像限制所有 jail 命令一样限制构建。`aeven-build` 不经 npm、直接用 Node 启动 Vite 构建，且不做类型检查；智能体需要类型错误时运行 `npm run check`，由 TypeScript 7 检查。aeven 预设中构建应用的指引（一个 skill）告诉模型：在托管 Host 上用 `aeven-new-app` 创建应用，只使用模板中的包，用 `createRoute` 声明路由，每次修改后构建。

### 构建开销

2026-12-03 在 2 核 Linux arm64 虚拟机上用 Node 24 和 Vite 8.4 测量，构建对象为模板的初始应用，含两个路由、一个图表、一个表单、图标和消息提示。峰值内存取构建的 cgroup `memory.peak` 或进程的最大常驻内存，以实际测量的为准。

| 构建 | 耗时 | CPU 时间 | 峰值内存 |
|---|---|---|---|
| 默认 Vite 与 TanStack 设置：全部打包，使用路由插件 | 0.8 s | 1.15 s | 565 MB |
| 全部打包，不用路由插件，lazy barrel | 0.6 s | 0.85 s | 400 MB |
| 预构建包外置，不用路由插件，lazy barrel（本提议） | 0.3 s | 0.3 s | 180 MB |
| 下限：一行 React 页面 | 0.2 s | 0.24 s | 155 MB |

模板的包若为每个应用单独安装，占用 296 MB 和 25,740 个文件；共享后整台机器只占用一次。各步骤的节省分别测量：TanStack Router 插件无论是否自动代码分割都耗费 0.3 s CPU 和 70 MB，不启用 lazy barrel 时打包 Lucide 耗费 0.33 s 和 125 MB，React 插件和 Node 的编译缓存没有可测量的影响，`npm run` 增加 0.07 s 和一个 65 MB 的进程。

### 托管预览

`app-preview` 为没有开发服务器的 Host 新增 `serveBuilds` 设置。启用后，`package.json` 含 `build` 脚本的文件夹视为应用：其站点提供第一个含 `index.html` 的构建输出，请求的页面在其中没有对应文件时返回该 `index.html`，因此客户端路由可以加载。路径栏中的路由列表与桌面端一样可用。打开应答列出构建写入的页面，工作区变更流报告其中之一时（即构建完成时），Files 面板重新加载预览框架。发布这样的应用时复制该构建输出，而不是源码文件夹。

托管 bundle 启用带 `serveBuilds` 的 `app-preview`，预览源为 `https://{name}.aeven.app`，即已发布站点经 pink 的 nginx 已经使用的地址。该 nginx 站点将预览 worker、页面脚本和入口路径，以及所有携带 `x-aeven-preview` 凭据头的请求发送给 Host，其余请求提供已发布副本。Cloudflare 的免费证书已覆盖 `*.aeven.app`，因此这一设置没有费用。

## 曾考虑的替代方案

**租用 microVM（E2B、Modal、Vercel Sandbox）。** 它们为每个应用提供真实机器，支持实时重载和任意包，一旦可以花钱，上述调研推荐采用它们。它们按预览小时收费，用户已排除这一点；预览接口保持不变，因此之后的 microVM 提供方可以替换构建步骤而不改变面板。

**每轮结束后由 Host 排队构建。** 由 Host 在一轮结束时启动的构建对智能体隐藏了一条流水线，智能体要到下一轮才知道构建失败，而且在 bash 工具之外又增加了一条进入 jail 的路径。智能体自己的命令已经在同样限制下于 jail 中运行，智能体的工作属于 skill，而不是 Host 流水线。

**通过出站代理为每个应用执行 `npm install`。** 这在今天可行，但每个应用占用账户配额中数百兆字节和数万个文件，并消耗一分钟 CPU，而且 `npm_config_ignore_scripts` 会破坏需要安装脚本的包。共享模板只为所有账户占用一次磁盘。

**在 jail 中运行开发服务器。** 每个打开的预览对应一个 150–300 MB 的长期进程，且 jail 的网络命名空间为空，Host 需要为 HTTP 和实时重载在每个 jail 中建立套接字中继。在所有账户共享的一台 4 vCPU 机器上，空闲的开发服务器会与 API 及其他账户的命令争抢资源。

**浏览器内运行时（WebContainers、esbuild-wasm）。** WebContainers 用于 Æven 这类产品需要商业许可，且在 Chromium 中效果最好，而智能体运行在服务器上，需要驱动一个不属于它的浏览器。使用 CDN 包的 esbuild-wasm 打包器不是 Vite，因此应用在桌面端和 Web 端会有差异。

**常驻构建进程。** 保持 Vite 已加载的进程可省去每次构建启动 Node 和 Vite 的 0.24 s。若每个账户一个，空闲时各占约 150 MB；若所有账户共享，它会在该账户的 jail 之外运行智能体可编辑的项目配置。

## 验收标准

- 在托管 Host 上，被要求创建小型 TanStack Router 应用的对话在其 jail 中运行 `aeven-new-app` 和 `aeven-build`，不为获取包发出任何网络请求，Files 面板显示构建后的应用，路径栏中列出其路由。
- 在之后的一轮中修改并重新构建后，面板在构建完成时显示新构建，无需手动重新加载。
- 构建错误出现在运行该构建那一轮的智能体 bash 输出中。
- 在这样的应用中执行 `npm install <package>`、`npm ci` 和 `pnpm add` 会以守卫的提示失败，应用保持指向模板的链接。
- 发布应用后在 `https://<name>.aeven.app` 提供构建输出，没有预览凭据的访问者看到已发布副本，而不是实时预览。
- 桌面组合仍通过开发服务器预览同一个应用。
- 在 pink 上，模板初始应用的一次构建最多耗费 0.5 s CPU 和 250 MB 内存，其页面从 `vendor.aeven.app` 加载预构建的包。

## 风险

**只能使用模板中的包。** 在新模板版本加入之前，应用无法使用模板之外的包，因此第一组包需要覆盖常见应用。对缺失包的请求会显示应加入哪些包。

**仅限前端。** 构建出的应用没有自己的服务器；需要后端的应用要等待 [artifact 分享与应用](2026-11-24-artifacts-sharing-and-apps.zh.md) 中的后端方向。

**没有实时重载。** 预览每次构建更新一次，而不是每次按键；对于每轮修改多个文件的智能体，这正是用户查看的时刻。

**共享内核。** 构建在 jail 中运行不受信任的生成代码，该 jail 与 API 和数据库共享 pink 的内核，与所有 jail 命令现状相同。jail 中不运行安装脚本，这去掉了应用依赖树中任意代码的最大来源。

**CPU 争用。** 一次构建约耗费 0.3 s CPU，因此 pink 的四个核心每秒约能完成十几次构建。账户 cgroup 将单个账户限制在两个核心，jail 的总组保留 Host 的份额，因此同时进行的多个构建相互放慢，而不是拖慢 Host。

**边缘缓存。** Cloudflare 的缓存键不包含凭据头，因此缓存的预览响应可能被访问者看到。预览响应携带 `Cache-Control: no-store`，且任何缓存规则都不得覆盖 `*.aeven.app` 的 HTML。

**所有者本人的访问。** 预览 worker 在所有者浏览器中为 `<name>.aeven.app` 保持注册，因此所有者打开自己的发布地址时看到的是实时预览，而不是已发布副本。

**预览中使用生产版 React。** 预构建的包是生产构建，因此预览中的 React 错误显示 React 的简短错误码，而不是开发环境的说明。

**`vendor` 名称。** `vendor.aeven.app` 与站点名称处于同一层级，因此 `vendor` 是保留名称，任何站点都不能使用或改名为它。
