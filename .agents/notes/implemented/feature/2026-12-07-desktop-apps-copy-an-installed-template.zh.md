# Agent Note：桌面端应用从已安装的模板复制而来

Status: implemented

[English](2026-12-07-desktop-apps-copy-an-installed-template.md) | 中文

## Problem

在桌面端，web-apps 技能让 agent 为每个新应用运行 `npm create vite@latest` 并安装依赖，或运行 `npx @tanstack/cli@latest create`。2026-12-07 在一台 M 系列 Mac 上、npm 缓存完整时测得：Vite react-ts 应用的 `npm install` 安装 28 个包用时 6.9 秒（加 `--prefer-offline` 为 1.7 秒），创建 TanStack Start 应用用时 14.5 秒。缓存为空或网络较弱时还要完整下载一遍，且 `@latest` 每次都要访问注册表，因此离线时无法创建应用。托管的 Aeven Web 已经用 `aeven-new-app` 从同一个已安装的模板创建每个应用。

## Decision

web-apps 技能附带 `scripts/new-app.mjs` 和两个模板：`vite`（create-vite 的 react-ts）和 `tanstack-start`（TanStack CLI 的默认应用，已设置把 `spa` 预渲染为 `index.html`）。`node "$SKILL/scripts/new-app.mjs" <template> <folder>` 创建应用。

- **每个模板版本只安装一次。** 首次运行把模板复制到 `<Aeven home>/app-templates/<template>/<hash>`，按提交的锁文件运行 `npm ci`；安装在暂存文件夹中进行，完成后改名到位。哈希覆盖模板的文件，因此模板变化后会重新安装，旧版本会被删除。
- **复制而非链接。** 每个应用都是一份拥有自己 `node_modules` 的副本，由带 `COPYFILE_FICLONE` 的 `fs.cpSync` 制作：APFS、Btrfs 和 XFS 克隆文件，其他文件系统复制文件。桌面端的 agent 可以添加包，若像托管端那样链接模板的 `node_modules`，添加的包会写进每个应用。
- **全新的 `package.json`。** 克隆保留源文件的创建时间，而"已创建"页面只列出 `package.json` 创建于 Session 开始之后的应用，因此该命令把 `package.json` 和 `package-lock.json` 写成新文件，并以文件夹命名。
- **与其他脚手架一样被列出。** artifacts 收集器的脚手架模式包含 `new-app.mjs`。
- **模板不属于仓库的程序和文档。** `.oxlintrc.json` 忽略这些模板，双语配对范围也排除它们。每个模板像 create-vite 一样把顶层点文件存为以 `_` 代替点的名字，因为打包后的包会丢失 `.gitignore`，而 oxlint 会把 Vite 模板的 `.oxlintrc.json` 当作仓库的嵌套配置读取。

在同一台 Mac 上测得：新建 Vite 应用用时 0.3 秒，TanStack Start 应用 1.45 秒；macOS 用 `cp -c` 复制同一文件夹用时 1.1 秒。

## Alternatives considered

- **在 Host 启动时安装模板。** 无论用户是否制作应用，每台桌面设备都要下载约 250 MB 的包；改为由第一个应用承担一次安装，这正是此前每个应用都要付出的代价。
- **像托管端那样在 PATH 上提供 shell 命令。** `avn-shell-env` 只提供 `AVN_*` 变量，而 Claude Code 对话运行自己的 `Bash`；技能文件夹中的脚本可通过 `$SKILL` 同时到达两者。
- **调用 `cp -c` 或 `cp --reflink`。** 在 macOS 上约省 0.3 秒，但每个平台需要单独的路径；Node 的复制在各平台是同一条路径。

## Consequences

- 模板的包只有在有人于本仓库中重新生成模板及其锁文件时才会变化，在此之前应用一直使用这些版本。
- NTFS 不支持克隆，因此在 Windows 上新建应用要复制约 90 MB（Vite）或 150 MB（TanStack Start）的文件；该路径未经测量。
- npm 注册表不可达时，只有当模板版本尚未安装且 npm 缓存缺少其包时，`new-app.mjs` 创建应用才会失败。
