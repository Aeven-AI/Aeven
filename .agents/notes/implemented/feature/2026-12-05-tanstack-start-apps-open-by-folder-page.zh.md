# Agent Note：TanStack Start 应用按其文件夹的页面打开、列出和发布

Status: implemented

[English](2026-12-05-tanstack-start-apps-open-by-folder-page.md) | 中文

## 问题

TanStack Start 项目没有 `index.html`：它的文档是由服务器渲染的 React 组件。Created 卡片、卡片图片、Files 面板、`sidebar_files` 工具和发布都按页面文件寻址应用，并且都拒绝背后没有文件的路径。预览的开发服务器已经能运行这样的项目，但没有任何入口可以请求它。

2026-12-05 用 `start-basic` 示例（Vite 8.4、`@tanstack/react-start` 1.170）实测：`vite dev --port <port> --strictPort --host 127.0.0.1` 对 `/` 返回渲染后的文档，对 `/index.html` 返回 `404`。默认构建在使用 Nitro 时写出 `.output/`，不使用时写出 `dist/client` 和 `dist/server`，且没有任何 HTML 文件。配置 `spa: { enabled: true, prerender: { outputPath: '/index.html' } }` 后，构建写出 `dist/client/index.html`，使用 Nitro 时写出 `.output/public/index.html`，两者都已在 `BUILD_OUTPUTS` 中。

## 决策

没有页面文件的应用沿用其他应用的地址：`<folder>/index.html`。该路径代表文件夹的地址，预览本来就把它作为 `/` 打开。

- **`app-preview`** 在 open、open-in、stage、publish 和 unpublish 路由中接受所在文件夹是其可运行项目的不存在的 `index.html`。其他不存在的页面仍返回 `404`。
- **`artifacts`** 在 `appProjects.projectAt` 认可其文件夹且 `package.json` 写于 Session 开始之后时，列出没有文件的候选应用页面；卡片的版本取自 `package.json`。脚手架模式还涵盖直接运行的包的 `create` 命令，例如 `npx @tanstack/cli@latest create`。
- **`artifact-previews`** 把这样的页面按应用绘制，在图片 id 中由 `package.json` 代替页面文件。
- **`workspace-files`** 让 `sidebar_files` 打开所在文件夹含有 `package.json` 的不存在的 `index.html`；该文件夹是否是应用由面板的预览请求决定。
- **`ui-sidebar-files`** 在文件读取失败且预览站点以应用应答时保持页面视图并隐藏源码切换按钮。
- **web-apps 技能** 写明脚手架命令、要打开的路径以及发布所需的 SPA 设置。

## 考虑过的替代方案

- **按 `package.json` 或文件夹寻址应用。** 每个使用方都以 HTML 页面为键：类型表、卡片链接、图片渲染器、面板的查看器以及站点注册表的文件夹。第二种地址形式会波及它们每一个以及已存储的站点记录。
- **向项目写入 `index.html`。** Vite 把根目录的 `index.html` 当作入口，这会改变项目的构建结果。
- **运行已发布 Start 应用的服务器。** API 把已发布站点作为静态文件提供；每个站点一个 Node 运行时是另一个托管产品。

## 影响

只在服务器端渲染的 Start 应用可以预览和列出，但在构建出静态 `index.html` 之前无法发布。`sidebar_files` 会为任何含有 `package.json` 的文件夹的不存在的 `index.html` 打开标签页；若该文件夹不是预览可运行的项目，标签页显示文件未找到。项目图片路径没有单元 spec，因为它需要浏览器和开发服务器。
