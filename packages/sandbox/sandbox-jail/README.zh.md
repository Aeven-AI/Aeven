---
description: "面向运营服务多个账户的 Linux Host 的运维者的按账户进程监狱：受限命令能看到什么、在什么限制下运行，以及它需要的主机设置。"
kind: "package-reference"
---

# @aeven/sandbox-jail

[English](README.md) | 中文

## 概述

`avn-sandbox-jail` 为运行多个账户命令的 Linux Host（例如托管版 Aeven Web）提供 `ctx.sandbox` 后端。每条受限命令都在 bubblewrap 下运行，使用全新的 user、mount、PID、IPC、UTS、cgroup 和 network 命名空间。它只能看到配置的只读系统路径、调用账户自己的文件夹，以及私有的 `/tmp` 和 `/dev/shm`，并且没有自己的网络；配置 `egress` 后，命令通过一个为每个账户设限的代理访问列出的主机。Landlock launcher 再次限制同一视图，命令加入其账户的 cgroup，由它限制 CPU、内存和进程数。策略的 `additionalReadableRoots`（会话所有者的其他工作区文件夹）位于同一账户文件夹内，或是该账户在本 Host 上参与的共享项目的文件夹时，会以只读方式挂载在工作区旁；命令启动时已不存在的文件夹会被略过。共享项目的文件夹 `<accountsRoot>/.projects/<项目 id>` 是会话的工作区根目录，前提是该会话的账户在本 Host 上参与该项目。工作区根目录位于账户根目录之外、跨越两个账户，或是会话账户在此未参与的项目的文件夹时，以 `SANDBOX_UNAVAILABLE` 失败关闭，因此命令绝不会在账户监狱之外运行。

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

当一个 Host 为彼此不能访问对方文件或 Host 自身数据的人运行命令时，用本提供方替代 [`avn-sandbox-local`](../sandbox-local/README.zh.md)。[托管 bundle](../../bundle/hosted-app/README.zh.md) 在 `AVN_HOSTED_SANDBOX=1` 时挂载它，同时启用 [`avn-working-directory`](../../session/working-directory/README.zh.md) 的托管账户文件夹，并在 [`avn-sandbox-policy`](../sandbox-policy/README.zh.md) 上设置 `workspace-write` 上限。

### 何时选择

多账户 Linux Host 选择它。个人自己的电脑选择 `avn-sandbox-local`：它的 profile 让整个磁盘可读、网络开放，适合单一所有者，对多人不安全。

### 最小配置

```yaml
- id: sandbox-jail
  name: '@aeven/sandbox-jail'
  config:
    accountsRoot: /srv/aeven/sandbox/accounts
    cgroup:
      root: /sys/fs/cgroup/system.slice/aeven-hosted.service
      total: { memoryMax: 32G, pidsMax: '4096', cpuMax: 1200000 100000, cpuWeight: '100' }
      account: { memoryMax: 2G, pidsMax: '256', cpuMax: 200000 100000, cpuWeight: '100' }
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `accountsRoot` | 必填 | 其直接子目录即账户文件夹；每个工作区根目录都必须位于其中之一 |
| `bwrap` | `/usr/bin/bwrap` | bubblewrap 的主机路径 |
| `launcher` | npm launcher | Landlock launcher 的主机路径 |
| `readOnlyPaths` | `/usr` 与最小的 `/etc` 集合 | 以相同路径只读挂载的主机路径；不存在的路径会被跳过 |
| `symlinks` | `/bin`、`/sbin`、`/lib`、`/lib64` 指向 `/usr` | 在监狱根目录中创建的符号链接 |
| `env` | `PATH`、`LANG`、`TMPDIR`、单线程 BLAS、无界面 matplotlib | 受限命令的完整环境；`HOME` 为工作区文件夹，在共享项目的文件夹中则为监狱私有的 `/tmp`，使一个成员的设置和历史不会被其他成员读到，Git 信任监狱挂载的每个仓库（`safe.directory=*`），因为监狱外的所有者显示为 `nobody` |
| `tmpSizeMb` | `512` | `/tmp` 与 `/dev/shm` 各自的大小上限 |
| `cgroup` | 无 | 委派的 cgroup 目录，以及总限制与单账户限制；任一限制中可选的 `ioMax` 限制磁盘 I/O，可选的 `memoryHigh` 在 `memoryMax` 终止一个组之前先让它变慢 |
| `quotaCommand` | 无 | 限制账户文件夹磁盘用量的 argv，末尾依次追加以 KiB 计的限额、文件数限额和该文件夹，在命令自身的启动步骤中运行，直到 `quotaRecord` 以该限额列出该账户；失败则拒绝该条命令 |
| `quotaRecord` | 无 | 配额辅助程序列出已限制账户及其限额的文件；省略时每条命令都运行配额步骤 |
| `diskLimit` | 无 | `{ kib, files }`，在记录尚未列出某账户文件夹且没有 `sandbox-jail/disk-limit` 监听器为该账户作答时使用；配置 `quotaCommand` 时必填 |
| `unlimitedAccounts` | `[]` | 其 cgroup 使用合计 `total` 限制、出站代理只对其应用合计上限的账户文件夹名，例如运营者自己的账户；监狱与磁盘配额仍然适用 |
| `modelNote` | 无 | 描述命令可用内容的系统提示词文本 |
| `seccompFilter` | 无 | bubblewrap 安装的 BPF 系统调用过滤器的主机路径；文件不存在则启动失败 |
| `sessionAttachments` | `false` | 以只读方式在存储路径上挂载对话的用户消息与工具结果引用的附件 |
| `sessionSkillResources` | — | `{ maxFiles, maxBytes }`：以只读方式在原路径上挂载对话自身 `skill` 结果与技能调用所记录资源目录下的文件，所有者可执行的文件保持可执行；超出任一上限的文件不挂载。省略时不挂载 |
| `commandUser` | 无 | 以独立沙箱用户运行被隔离命令与 zygote 的 `exec`、`group` 与 `accountsPath` |
| `egress` | 无 | 被隔离命令的网络访问：代理的 `node`、`script`、`relay`、`socketDir`，以专用用户运行它的可选 `exec` 辅助程序，中继的 `port`，`allow` 主机列表（`*` 表示所有主机）、即便如此仍被拒绝的 `deny` 主机、`ports`，以及其中允许用公网 IP 地址代替主机名的 `addressPorts`（默认无），其 Git 请求携带账户凭据的 `gitHosts`，可选的只读 `githubApi: { requestsPerHour }` 路由，单账户与总体的连接数和字节数上限、超时，以及代理的 cgroup `limits`；需要 `cgroup` |
| `pythonZygote` | 无 | 运行被隔离 `python3` 命令的预加载 Python 解释器的 `python`、`script`、`preload`、`socketDir` 与 cgroup `limits`；需要 `cgroup` 和 `seccompFilter` |
| `usageIntervalMs` | `60000` | 两次 `sandbox-jail/usage` 报告各账户 CPU 时间之间的毫秒数；仅在配置 `cgroup` 时读取 |

生成的 [配置目录](../../../docs/config-catalog.zh.md#aevensandbox-jail) 是每个可接受字段及其 JSDoc 的完整来源。

### 主机设置

每一步每台机器执行一次，除特别说明外以 root 身份执行。

1. 安装 bubblewrap：`apt-get install bubblewrap musl-tools`。
2. Ubuntu 限制非特权 user 命名空间。只为 bubblewrap 放开，写入 `/etc/apparmor.d/bwrap`，再用 `apparmor_parser -r /etc/apparmor.d/bwrap` 加载：

   ```text
   abi <abi/4.0>,
   include <tunables/global>

   profile bwrap /usr/bin/bwrap flags=(unconfined) {
     userns,

     include if exists <local/bwrap>
   }
   ```

3. 以 Host 的用户身份，在部署的 checkout 中构建 Landlock launcher：`pnpm --dir native/landlock-run run build:native`。
4. 在带有 `Delegate=yes`、`DelegateSubgroup=host` 和 `KillMode=mixed` 的 systemd unit 中运行 Host（[`host/systemd-dropin.conf`](host/systemd-dropin.conf)）。systemd 在 `<unit>/host` 中启动 Host，本提供方在其旁边创建 `<unit>/jail/acct-<account>`。`KillMode=mixed` 只把停止时的 SIGTERM 发给 Host，由它自行停止辅助进程和监狱中的命令；使用默认值时，辅助进程会先结束，Host 会再次启动它们，直到 systemd 杀死整个 unit。以专用用户（例如 `aeven-hosted`）运行它，该用户除配额辅助程序外没有任何 sudo 权限（[`host/systemd-user.conf`](host/systemd-user.conf)、[`host/sudoers`](host/sudoers)），因此被攻破的 Host 进程不是 root。在 unit 中把 `AVN_HOME` 设为 Host 此前使用的 Aeven 主目录，并归该用户所有，因为它默认是 `~/.aeven`，否则更换用户会移走所有会话、附件和账户文件夹。
5. 把 `accountsRoot` 放在带项目配额的独立 ext4 文件系统上，例如用 `mkfs.ext4 -O quota,project` 创建、以 `loop,prjquota,nosuid,nodev` 挂载的 loop 镜像，使命令无法占满 Host 的磁盘。以 `quotaCommand` 通过 `sudo -n` 调用的 root 所有的辅助程序为每个账户文件夹分配项目 id（`chattr -R +P -p <id>`）和限额（`setquota -P`）；监狱中的进程无法更改项目 id。每个账户的限额由 `sandbox-jail/disk-limit` 监听器设置，例如按账户方案存储空间作答的 [`avn-cloud-meter`](../../host/cloud-meter/README.zh.md)：答复变化后的下一条命令应用新限额，监听器尚未作答的账户保留现有限额。
6. 用 [`host/seccomp-filter.c`](host/seccomp-filter.c) 生成系统调用过滤器（`apt-get install libseccomp-dev`，然后 `cc -O2 -o seccomp-filter seccomp-filter.c -lseccomp`），并在 `seccompFilter` 中填写其输出路径。更新源码后重新运行并重启 Host；正在运行的命令保留其启动时的过滤器。
7. 把命令可用的只读程序和库安装到 `readOnlyPaths` 列出的路径下，例如 `/opt/aeven-sandbox` 下的 Python 虚拟环境和 Node `node_modules` 目录。用 `python3 -m compileall` 预编译 Python 字节码，因为监狱无法写入 `.pyc` 文件，否则 pandas 的导入会慢五倍。
8. 如需动画和视频，以 root 身份运行 [`host/install-motion.sh`](host/install-motion.sh)。它安装无头 Chromium（`playwright-core`）、GSAP、HyperFrames 的 producer 和开放许可字体（SIL Open Font License 下的 Google Sans Flex 等 Google Fonts 字体族，以及覆盖所有文字、CJK 和彩色 emoji 的 Noto），并把 `render-motion` 放入镜像的 `bin`。`render-motion page.html film.mp4` 用 HyperFrames 的 producer 渲染 HyperFrames 合成，保留其音轨和视频片段，并从工作目录读取页面以相对路径引用的媒体；其他页面则逐帧推进其 GSAP 时间线或其 `window.seek(seconds)`，再用 ffmpeg 的 libx264 编码这些帧；页面为 `-` 时从标准输入读取，`--stills` 与 `--json` 以一行 JSON 返回均匀分布的帧与影片信息，供 [`avn-motion-sandbox`](../../motion/motion-sandbox/README.zh.md) 读取。更新 `render-motion` 后需重新运行该脚本；它用已安装的副本响应 CDN 上的 GSAP 请求，其他请求一律失败。在 `readOnlyPaths` 中列出 `/var/cache/fontconfig`，并在 `env` 中设置 `PLAYWRIGHT_BROWSERS_PATH`。
9. 如需快速的 Python，以 root 身份运行 [`host/install-python-zygote.sh`](host/install-python-zygote.sh)，在 `env` 的 `PATH` 中把 `/opt/aeven-sandbox/shim` 放在最前，并设置 `pythonZygote`。该脚本把静态的 `python3` 与 `python` shim 构建到 `<image>/shim`，并在其旁安装 `script` 所指的 `python-zygote.py`；更新这两个文件后需重新运行它。提供者在所有监狱之外、`<root>/zygote` 中启动一个解释器，它只导入一次 `preload`；shim 通过每个监狱挂载在 `/run/aeven/zygote` 的套接字把每次 `python3` 调用交给它。每次调用时它会 fork，通过套接字对端的 pidfd 识别调用者，移入调用者的账户组，加入调用者的命名空间，丢弃所有 capability，为调用者的可写挂载安装启动器的 Landlock 规则并加载监狱的系统调用过滤器，再以调用者的描述符、目录、环境与 umask 运行程序。这样 `import pandas, matplotlib.pyplot` 约需 30 毫秒而不是 0.9 秒。zygote 无法精确重现的调用，例如交互会话、不常见的参数、被改动的 `PYTHON*`、区域设置、线程数或 Matplotlib 变量，或未提及任何预加载模块的 `-c` 代码，改由镜像的解释器运行；zygote 停止期间的所有调用也是如此。超出单个账户 8 个、或总计 256 个等待请求的连接同样如此，因此泛洪套接字的账户只会拖慢它自己的调用。zygote 结束后一秒重启；一分钟内结束五次后，下一次重启等待五分钟。
10. 如需以不同于 Host 的用户运行命令，以 root 身份运行 [`host/install-sandbox-user.sh`](host/install-sandbox-user.sh) `<accountsRoot>`，在 Host 的 unit 中要求两个账户挂载（[`host/systemd-dropin.conf`](host/systemd-dropin.conf)），设置 `commandUser`，然后重启 Host。该脚本创建 `aeven-sandbox` 并把 Host 的用户加入其组。它把 [`host/sandbox-exec.c`](host/sandbox-exec.c) 构建为 `/usr/local/libexec/aeven-sandbox-exec`，只有 Host 的组可以执行它，且它只持有 `cap_setuid` 与 `cap_setgid`。它还为两个用户在每个账户文件夹及任一方之后在其中创建的内容上设置 ACL，把账户根目录再挂载一次到 `/srv/aeven-accounts`（沙箱用户可以穿过但不能列出），并创建 zygote 的套接字目录 `/var/lib/aeven-zygote`。此后每次启动都在 bubblewrap 之前切换到沙箱用户。bubblewrap 从第二个挂载点挂载账户的文件夹，附件则从 Host 打开的描述符复制进来。逃出监狱的命令会发现 Host 的数据目录是关闭的。切换每条命令约耗时 1.6 毫秒。
11. 如需让命令访问网络，以 root 身份运行 [`host/install-egress.sh`](host/install-egress.sh) 并设置 `egress`；更新中继或代理后重新运行它，然后重启 Host。该脚本构建静态中继并把代理安装到 `<image>/shim`，创建 `aeven-egress` 用户、切换到该用户的辅助程序 `/usr/local/libexec/aeven-egress-exec`，以及由其用户组拥有的 setgid 套接字目录 `/var/lib/aeven-egress`，把 Host 的用户加入该组，把 pip 加入镜像，并安装 [`host/aeven_user_site.py`](host/aeven_user_site.py)：它让 `pip install` 写入调用者的 `~/.local`，并把该文件夹放在导入路径中镜像软件包之后。`allow` 中只列出每个账户都可以读写其全部内容的主机；`PIP_ONLY_BINARY`、`npm_config_ignore_scripts` 等安装策略放在 `env` 中。
12. 如需构建 Web 应用，以 root 身份运行 [`host/install-app-template.sh`](host/install-app-template.sh) `[image] [vendor-origin]`；修改 [`host/app-template/`](host/app-template/) 后重新运行它。它在所有监狱之外用 `npm ci` 把模板固定版本的软件包一次性安装到 `<image>/app-template/<version>/node_modules`，并把 `current` 指向该版本。[`host/app-template/build-vendor.mjs`](host/app-template/build-vendor.mjs) 把模板中较大的运行时软件包预构建为 `vendor/` 中压缩后的 ESM 文件，并把指向 `<vendor-origin>/<version>/`（默认 `https://vendor.aeven.app`）的 import map 写入 `node_modules/.aeven/importmap.json`；请在该地址以不可变文件形式提供 `vendor/`，并带上 `Access-Control-Allow-Origin: *`，因为页面以跨源模块加载它们。脚本把 `aeven-new-app`、`aeven-build`，以及作为 `npm` 和 `pnpm` 的 [`host/package-manager-guard.sh`](host/package-manager-guard.sh) 放入镜像的 `bin`。`aeven-new-app <folder>` 复制模板项目，并把其 `node_modules` 链接到 `current` 所指的版本；`aeven-build` 直接用 Node 运行 `vite build`，并让 Node 自行加载 `vite.config.ts`（`--configLoader native`），因为 Vite 默认的加载器会向只读的共享 `node_modules` 写入临时文件。在有 `package.json` 而没有 `node_modules` 的文件夹中（例如从其他账户复制来的应用），`aeven-build` 先链接 `project/package.json` 与应用的 `dependencies` 和 `devDependencies` 完全相同的最新已安装版本，没有这样的版本时拒绝构建；项目的 `vite.config.ts` 把预构建的软件包排除在 bundle 之外并把 import map 写入 `index.html`，因此构建初始应用约耗费 0.3 s CPU 和 180 MB。该守卫拒绝向这类应用安装软件包（否则 npm 会用所有软件包的副本替换该链接），其他调用都交给真正的包管理器。[Agent Note](../../../.agents/notes/proposed/feature/2026-12-03-hosted-apps-build-in-the-jail.zh.md) 记录了测量结果。
13. 如需手机应用，在第 12 步之后以 root 身份运行 [`host/install-phone-template.sh`](host/install-phone-template.sh) `[image] [android]`；修改 web-apps 技能的 [Expo 模板](../../preset/agent-presets/presets/aeven/skills/web-apps/templates/expo/)后重新运行它。它以同样的方式把该模板安装到 `<image>/phone-template/<version>`，版本以模板内容命名。`aeven-new-app --phone <folder>` 复制该项目并链接其软件包，未安装手机模板时会拒绝执行。`aeven-build` 用 `expo export` 构建这类应用的浏览器版本，使用两个工作进程，并把打包器的缓存放在应用自己的 `.cache/expo` 中（文件同步会跳过它），因为每条命令中的 `/tmp` 都是空的：初始应用的首次构建约需 6 秒、19 秒 CPU 和 850 MB，下一次约需 1 秒。`aeven-build --android <file.apk>` 则仅用 Node.js 把应用制作成 Android 文件：它打包应用的代码，并把代码连同应用的名称、图标、标识符和链接 scheme 放入一个事先构建好的 Android 应用（[`host/make-android-app.mjs`](host/make-android-app.mjs)）。图标以每种尺寸放入，并作为较新手机用来裁剪自身轮廓的两个图层放入。安装后的应用只响应一个链接 scheme；`app.json` 中有多个时，使用以 `aeven-` 开头、登录后返回所用的那一个。该应用包含模板的软件包，由 [`host/build-android-base.mjs`](host/build-android-base.mjs) 在装有 Android SDK 和 Java 的电脑上构建，因为 Google 的构建工具无法在 ARM Linux 上运行；把其输出文件夹复制到 Host 并以 `[android]` 指明，模板的软件包变化后重新构建，脚本会检查这一点。软件包不同的应用，或没有该应用的映像，以状态 3 结束。

### 失败与恢复

launcher 无法强制执行 Landlock、bubblewrap 无法创建监狱的命名空间（缺少 AppArmor profile）或 cgroup 目录未被委派时，启动会明确失败。工作区根目录不在某个账户文件夹内的调用抛出 `SANDBOX_UNAVAILABLE`。账户被某个 `sandbox-jail/admit` 监听器拒绝的调用同样抛出 `SANDBOX_UNAVAILABLE`，消息为该监听器给出的原因。命令在其文件夹、`/tmp` 或 `/dev/shm` 之外写入时，以 `Read-only file system` 或 `Permission denied` 失败，bash 工具将其报告为沙箱拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置、启动探测、账户检查、每次调用的包装 |
| [`src/profile.ts`](src/profile.ts) | 单次调用的 bwrap 挂载与 Landlock 授权 |
| [`src/cgroup.ts`](src/cgroup.ts) | 委派目录下的总 cgroup 与按账户 cgroup |
| [`src/zygote.ts`](src/zygote.ts) | Python zygote 进程，在自己的组中启动 |
| [`src/egress.ts`](src/egress.ts) | 出站代理进程、它的连接令牌与提问，以及中继的 argv 与环境变量 |
| [`src/git-credentials.ts`](src/git-credentials.ts) | `ctx.sandboxGitCredentials`：代理所发送 Git 凭据的来源 |
| [`src/supervised.ts`](src/supervised.ts) | 两个辅助进程共用的带冷却的重启 |
| — | 不发布运行时不变量伴随包；提供方不持有可被第二次观察推翻的事件序列或可变关系。 |

### 一次调用

`confine()` 规范化工作区根目录，取其在 `accountsRoot` 下的第一个路径分量作为账户，并构建 `bwrap … -- /run/aeven/landlock-run … -- <argv>`。配置了 cgroup 时，先由一个 `/bin/sh` 步骤把自身移入账户的组，再 `exec` bubblewrap，因此监狱及其启动的一切都计入该组。移入失败时以 125 退出并输出一行 `sandbox-jail:`，消费方将其归类为 runner 失败。

对于 `.projects/<项目 id>` 下的根目录，账户是调用会话的轮次所代表的账户（通过 `ctx.agents` 取 `Session.actor`：发起该轮次的成员），并且 `ctx.sync.projectMembers(projectId)` 必须列出它：没有会话的调用，或项目未列出的账户，都会失败关闭。Host 自己在那里的工作，例如 Git 同步，在其策略中设置 `upkeep`，只要本 Host 上有账户同步该项目，就以项目的身份运行：使用项目自己的 cgroup 和出口身份，没有任何来源为其持有凭据，不做准入检查，其 CPU 时间也不由 `sandbox-jail/usage` 报告。以 `read` 权限列出的成员只读绑定该文件夹，且没有额外可写根目录；项目调用的额外根目录留在项目文件夹内。命令仍加入该账户的 cgroup 和出口身份，并适用该账户的准入检查。

bubblewrap 在新会话中启动每次调用，使命令无法向它与 Host 共用的终端注入输入。策略设置了 `ownTerminal` 的调用运行在专为它分配的终端上，例如侧边栏终端的 shell；它把该终端保留为控制终端，因此 Ctrl-C 与 Ctrl-Z 向其前台作业发送信号，shell 具备作业控制，而该终端只通向被监禁的 shell 自身。

包装调用之前，`confine()` 携带账户分发同步的 `sandbox-jail/admit` bail 事件；返回原因即拒绝该调用。配置了 cgroup 时，提供方每隔 `usageIntervalMs` 读取本次 Host 生命周期内创建的每个账户组 `cpu.stat` 中的 `usage_usec`，停止时再读一次，并发出 `sandbox-jail/usage`，携带该账户自上次报告以来使用的 CPU 秒数。其他插件发出 `sandbox-jail/report-usage` 时，它立即发出同样的报告。[`@aeven/cloud-meter`](../../host/cloud-meter/README.zh.md) 监听前两个事件并发出第三个。

### 主机文件

[`host/`](host/) 存放设置步骤安装的内容：AppArmor profile、用于委派和 Host 用户的 systemd drop-in、带 sudoers 规则的配额辅助程序、系统调用过滤器源码、动画安装脚本与 `render-motion`，Python zygote（`python-zygote.py`，其中记录了协议）、它的 shim 源码和 shim 安装脚本、沙箱用户的安装脚本和切换到该用户的辅助程序，以及应用模板及其安装脚本、命令和包管理器守卫。配额辅助程序从 root 所有的 `/etc/aeven-sandbox/accounts-root` 读取账户根目录，因此调用者无法选择它限制的目录树。

### 两道屏障

bubblewrap 构建的根目录只包含列出的路径，因此其他账户的文件夹和 Host 的文件在监狱中不存在。在其内部，Landlock 授予该根目录下的读权限，写权限只授予账户文件夹、`/tmp`、`/dev/shm` 和 `/dev/null`。通过 mount 命名空间逃逸到达的路径不在授权层级之内，仍被拒绝。`--disable-userns` 阻止命令再创建 user 命名空间，network 命名空间只有一个回环接口。

### 出站访问

监狱保留其空的 network 命名空间。配置 `egress` 后，每条命令都在 `aeven-egress-relay` 之后启动：它在监狱内监听配置的回环端口，脱离为独立进程，然后执行命令；命令环境中的代理变量指向该端口。中继把每个连接复制到其账户自己的代理套接字：每个账户在 `socketDir` 下有一个子目录，只读挂载于该账户监狱内的 `/run/aeven/egress`，提供方指明该账户后代理便在其中监听。连接到达的套接字决定其账户，每个套接字最多容纳账户连接上限两倍的连接（无论是否已表明身份），因此一个账户无法为其他账户耗尽代理；两秒内未发送任何内容的连接会被关闭。每个连接开头发送一行账户、对话及其令牌；令牌是这两者在提供方生命周期内持有的密钥下的 HMAC。命令可以读到自己的令牌，得到的只是自己账户的访问权。

代理只为 `allow` 中（`*` 表示所有主机）且不在 `deny` 中的主机、`ports` 中的端口提供 `CONNECT`。主机必须是至少两段、不带末尾点号的完全限定 DNS 名称；IP 地址、单段名称或带末尾点号的名称都会被拒绝，因此无法用所列主机的另一种写法绕过 `deny`。在 `addressPorts` 中的端口上（例如用于 SSH 连接没有名称的服务器的 22），主机可以是公网 IP 地址；内部地址在那里同样被拒绝，`deny` 中按完整名称列出的主机当时解析到的地址也被拒绝。`deny` 的 `*.suffix` 条目以及其主机在别处应答的地址无法按地址识别，因此 HTTPS 不接受地址。[`host/ssh_config`](host/ssh_config) 由 `install-egress.sh` 安装，并由 `symlinks` 条目 `/etc/ssh/ssh_config` 指向；它让 `ssh`、`scp`、`sftp` 和基于 SSH 的 Git 经由中继，并把密钥与已知主机保存在 `HOME` 下的 `.ssh` 中。它自行解析名称，拒绝回环、私有、链路本地及其他内部地址，并连接它检查过的地址，因此任何名称都到不了 Host 自己的服务。它限制每个账户的打开连接数、每秒字节数和每个 UTC 日的字节数，以及所有账户合计的连接数和每秒字节数。超出连接上限的请求最多等待 `connectTimeoutMs` 以获得空出的名额，因此一次大型安装只会拖慢其账户的其他命令，而不会让它们失败；拒绝是一条写明原因的 HTTP 响应。它在 `<root>/jail/egress` 中按自己的限制运行，当 `exec` 指定切换到专用用户的辅助程序时以该用户身份运行，因此逃出监狱的命令无法访问它及其携带的凭据。中继在命令运行期间占用约 0.3 MB，并随监狱结束。

对 `gitHosts` 中的每个主机，监狱内的 `git` 把 `https://<host>/` URL 改写到代理的 Git 路由，该路由在同样的地址检查和字节上限下通过 TLS 转发 Git 的 smart HTTP 请求。代理向提供方询问账户的凭据，提供方查询注册在 `ctx.sandboxGitCredentials` 上的来源；[`avn-host-account-integrations`](../../host/account-integrations/README.zh.md) 注册账户已连接的 GitHub 账户。凭据从提供方到代理、再到 Git 主机，绝不进入监狱；没有凭据的账户只能访问公开仓库。转发推送之前，代理读取其引用更新。以下推送会等待：提供方在发出推送命令的对话中请求批准，除非用户允许，否则以 `403` 应答——该对话对此仓库的第一次推送，或涉及 `main`、`master` 或仓库默认分支（代理从 GitHub API 读取）、`refs/heads/` 之外的引用（例如标签），或删除引用的推送。批准一次之后，同一对话向该仓库推送其他分支会直接通过。自带凭据的 URL 不会被改写，走普通隧道，只有 `allow` 列出该主机且 `deny` 未列出时才能到达；不把 Git 主机列入 `allow`，或在 `allow: ['*']` 之外把它列入 `deny`，命令就无法用自己的凭据推送。

设置 `githubApi` 后，代理还以只读方式提供 GitHub API。`install-egress.sh` 安装 `gh`，并把一个 `gh` 包装脚本放在监狱 `PATH` 的最前面；它设置 `GH_HOST=github.localhost` 和一个占位令牌，使 `gh` 通过中继以明文 HTTP 请求 `api.github.localhost`。代理在同样的地址检查与上限下把请求转发到 `https://api.github.com/`，并以账户的 `github.com` 凭据替换占位令牌，因此凭据从不进入监狱。只有 REST 的 `GET` 与 `HEAD`，以及文档中只含查询与片段的 `POST /graphql` 能够通过。文档按 GraphQL 词法语法切分，遇到语法之外的任何记号即被拒绝，因此注释、块字符串、逗号、字节顺序标记或片段都无法隐藏变更操作。其他任何方法、变更、订阅、`GET /graphql`，以及经过压缩或过大的 GraphQL 请求体，都会得到 `403`、`413` 或 `415`。每个账户每个整点小时最多发出 `requestsPerHour` 个请求，把 GitHub 速率限额的其余部分留给其连接器工具；没有 GitHub 连接的账户得到 `401`。对 GitHub 的修改仍走需要批准的路径：连接器工具，以及上文的推送批准。

### cgroup

`<root>/jail` 为全部受限命令设置总上限，因此 `<root>/host` 中的 Host 保有其 CPU 份额和内存。每个 `acct-<account>` 组为一个账户设置上限和权重。组在账户第一条命令时创建，在销毁时若为空则删除。账户组设置 `memory.oom.group`，因此耗尽账户内存的命令会与该账户的其他进程一同结束，而不是留下半条管道继续运行。任一限制中的 `ioMax` 会为容纳 `accountsRoot` 的整块磁盘写入 `io.max`（分区解析为其所在磁盘）并启用 `io` 控制器；与内存控制器一同启用时，缓冲写入计入弄脏页面的账户。`accountsRoot` 不在块设备上时启动失败。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [进程沙箱子系统](../../../docs/subsystems/sandbox.zh.md) — 模式、按调用策略与分类方言。
- [托管沙箱 Agent Note](../../../.agents/notes/implemented/feature/2026-11-06-hosted-sandbox-jail.zh.md) — 为什么监狱是 `ctx.sandbox` 后端，以及它是如何测量的。
- [本地沙箱提供方](../sandbox-local/README.zh.md) — 在托管 Host 上被本包替代的单一所有者后端。

-----

<a id="model-experience"></a>
## 模型体验

通过 [`avn-bash-sandbox`](../../shell/bash-sandbox/README.zh.md) 和 [`avn-tool-bash`](../../shell/tool-bash/README.zh.md) 间接影响，它们渲染本提供方的拒绝事实。命令把账户文件夹视为工作目录和主目录，并看到预装的程序。没有 `egress` 时它们没有网络，`pip install` 或下载失败是命令自身的输出；有 `egress` 时，访问 `allow` 之外的主机或超出上限的请求会失败，代理给出的原因出现在调用程序的输出中。部署方通过 `modelNote` 告诉模型哪些主机和安装可用。

#### KV Cache 影响

不会直接使 KV Cache 失效；请求前缀变更由上述消费方负责。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限 Linux，共享内核** — 监狱与 Host 共享内核，因此从内部发起的内核提权会到达整台机器。把 Host 放在除其服务内容外不保存其他东西的机器上，或把执行移到单独的机器。
- **zygote 运行共享 zygote 的启动状态** — 从同一 zygote fork 出的每次运行都有相同的字符串哈希种子，其 `os.getppid()` 为 0，启动时导入的模块保留当时读取的环境，因此改动导入期变量的调用改由解释器运行。
- **没有 zygote 时每条命令都启动自己的解释器** — Python 命令每次调用都要支付导入开销（pandas 与 Matplotlib 约 0.9 秒）。
- **命令从 Host 进程派生** — fork 一个大的 Host 每条命令要花几毫秒；从小型执行器进程派生尚未实现。
- **托管的 `AVN_*` 变量不会到达命令** — 监狱用 `env` 设置完整环境。
- **系统调用过滤器是拒绝列表** — 它拒绝挂载、命名空间、跟踪、密钥环、BPF、模块与句柄类调用，隐藏 `io_uring` 与 `clone3`，并且只允许 Unix、IPv4、IPv6 与路由 netlink 套接字；其余调用仍被允许，命名空间、丢弃的 capability、`no_new_privs` 和 Landlock 仍是主要屏障。
- **内核属于 Host** — 从监狱发起的内核提权会触及所有账户以及机器上的其他一切。让 Host 运行在不存放其他内容的机器上，或把执行移到单独的机器或 gVisor 这样的用户态内核中。
- **允许的主机可双向传输数据** — 代理转发 TLS 而不读取内容，因此命令可以把它能读到的任何内容发送到接受上传的允许主机，并且在用户于对话中批准某个仓库之后，可以通过 Git 路由把分支推送到账户凭据可写的该仓库。
- **推送批准需要一个打开的回合** — 批准记录在对话的当前回合中，因此存活时间超过其回合的后台命令发出的受限推送会被拒绝。被拒绝的推送以不带原因的 HTTP 403 到达 `git`。
- **Git 路由只提供 fetch 和 push** — Git LFS、主机的 REST API 和压缩的推送请求不会携带账户凭据转发。
- **出站计数器保存在代理中** — 每日字节计数在代理或 Host 重启后重新开始，令牌在提供方生命周期内一直有效。
- **安装的 Python 软件包不会替换镜像中的软件包** — 账户的 `~/.local` 在导入路径上排在镜像软件包之后，pip 无法升级预装的软件包，安装的软件包运行时没有字节码文件。
- **按用户计的内核限制是共享的** — 内核把 inotify 实例（默认 128 个）等按用户计的资源算在沙箱用户名下、跨所有监狱累计，因此一个账户就能耗尽所有账户的份额。在服务许多账户的 Host 上调高 `fs.inotify.max_user_instances` 与 `fs.inotify.max_user_watches`。
- **一个沙箱用户服务所有账户** — 启用 `commandUser` 后，逃出监狱的命令无法访问 Host 的数据，但仍持有沙箱用户对其能找到名称的账户文件夹的访问权；在监狱内，命名空间把各账户隔开。
- **未授予组权限创建的文件在该轮结束前对 Host 不可读** — 在账户文件夹的 ACL 下，命令以 `0600` 模式创建的文件或以 `0700` 创建的文件夹不给 Host 的用户任何访问权，因此 Host 无法分享、预览或同步它。会话的一轮结束时，以沙箱用户身份运行的一条受限命令会在该轮命令可写的根目录中为这类文件加上组读权限、为这类文件夹加上组访问权限。名为 `.ssh` 和 `.gnupg` 的文件夹保持关闭，没有会话的命令写入的内容也是如此。
- **附件被复制进每个监狱** — 启用 `commandUser` 后，每条命令都以副本形式在其监狱根目录中收到对话的附件，耗费的时间与内存与其大小成正比。
- **额外可写根目录留在账户内** — 命令可以影响的根目录（例如链接 git 工作树的共享目录）若位于账户文件夹之外，会被排除。
- **共享项目文件夹没有磁盘配额** — 配额助手只限制账户根目录的直接子目录，因此 `.projects` 下文件夹的磁盘用量不计入任何账户。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：未决方向与开放问题。它明确不具权威性——已交付的行为、限制与既定理由以上文、包代码和相关 Agent Note 为准。

#### 未来：预 fork 的解释器

在托管机器上测量，预加载 pandas 和 matplotlib、按命令 fork 并应用 Landlock 的进程运行一条 pandas 命令只需 12 毫秒，而非 381 毫秒，每条并发命令约 5 MB，而非 42–50 MB。它需要监狱内按命令的解释器入口，尚未决定。

</details>
