# Agent Note：模型读取并操作对话旁的 Files 侧栏

Status: implemented

[English](2026-12-01-model-reads-and-drives-the-files-sidebar.md) | 中文

## 问题

`sidebar_files` 过去只能在右侧栏的 Files 面板中打开一个路径，也没有任何内容告诉模型该面板显示什么。读者从产物链接打开一部 Motion 影片后问"你能看到侧栏里的视频吗"，模型用 `preview_status` 检查侧栏浏览器，发现它是空的，便回答不能，尽管影片正在 Files 面板中打开。侧栏浏览器已经把它打开的页面发送给每轮的第一步；Files 面板什么也没有发送。

## 决定

`@aeven/api-workspace-files` 用 `workspace-files/explorer` 取代单向的 `workspace-files/show` waterfall：其请求携带一个 `WorkspaceExplorerAction`（`status`、`open`、`close`、`search`、`view`），其封闭的 `WorkspaceExplorerResult` 联合报告带有打开面板的 `status`、`done`、`not-previewable`、`not-open`、`no-player` 或 `no-window`。`sidebar_files` 接受必填的 `action`，与 `sidebar_terminal` 一致，其文本位于 `src/explorer.ts`。每轮的第一步向窗口询问其 Files 标签，最多等待 `statusTimeoutMs`（默认 2000 毫秒），并与后续 pre-step 监听器同时进行，如同 `@aeven/tool-browser` 对其页面所做的那样；至少有一个标签打开时，它追加一条 `sidebar-files` 插件快照消息，因此会话日志会记录模型被告知的内容。

多个窗口可以显示同一个会话，例如桌面应用和浏览器标签页。只有正在显示该会话的窗口才会应答，因为会话的 Files 标签只在其窗口显示它时挂载。显示它的每个窗口都用每次加载生成的 `WorkspaceExplorerWindowId` 和读者最后一次点按、输入或把该窗口调到前台的时间应答 `status`；`latestStatus` 保留最近的那个，Host 发送其他操作时附上该窗口的 id，其余窗口便委托出去。不采用第一个应答，因为读者留在别处的窗口会替读者面前的窗口应答，也会代替它被更改。

在 `@aeven/client-ui-sidebar-files` 中，每个已挂载的 Files 面板注册一个 `ExplorerPaneControl`，`src/client/explorer.ts` 中的 `answerExplorer` 把操作路由到显示所指文件的面板，或屏幕上的面板。面板的状态读取其 `FileView` 用 `data-file-view` 标记的显示方式，以及其中 `hyperframes-player`、`video` 或 `audio` 元素的播放位置，因此"侧栏里的视频"会解析为一个文件和一个时间点，模型可以用 `review_motion` 渲染该帧。`preview_status` 的描述指明 `sidebar_files` 负责读取 Files 面板。

## 考虑过的替代方案

**为模型抓取面板的像素。** 影片在不透明来源的框架中播放，页面在沙盒框架中显示，因此窗口无法把二者绘入截图；而 Host 已经能渲染 Motion 影片的精确帧，模型需要的是播放位置，以便渲染读者看到的那一帧。

**每种操作一个单独的工具。** `sidebar_terminal` 已经为侧栏面板确立了单一工具加 `action` 参数的形式，单一工具也让工具列表更短。

## 影响

- 每个打开了 Files 标签的轮次都会在标签列表上花费几行上下文，其第一步最多等待 `statusTimeoutMs` 以获得窗口的应答。
- 没有窗口显示该会话时（例如无头运行），每个 `sidebar_files` 操作（包括 `status`）都会失败，并请模型让用户打开该对话。
