# Agent Note：托管 Host 监听和检查点工作区时跳过工具缓存

Status: implemented

[English](2026-12-15-hosted-watch-and-checkpoint-skip-tool-caches.md) | 中文

## 问题

在 pink 上，托管 Host 的事件循环几乎每 10 秒都会被占用 0.3–1.3 秒，打开对话时达到 6.6 秒，导致 `POST /api/app-preview` 耗时 12 秒。原因有两个：

- `@aeven/api-workspace-files` 中的 `watchRoot` 使用 `fs.watch(root, { recursive: true })`。在 Linux 上，Node 用 JavaScript 实现它：监听启动时在主线程上用 `readdirSync` 和 `statSync` 遍历整棵树（包括 `node_modules` 和 `.git`），并监听每个文件；每删除一个文件都要重新扫描所有被监听的路径。`searchSkip` 只在事件之后过滤。一个仓库的云端副本有 266,000 个条目，在 pink 上开始监听一棵 50,000 个文件的树需要 412 毫秒。
- 受限命令的 `HOME` 是它的工作区，因此 pnpm 把它的存储（70,112 个文件）放在项目副本的 `.local/share` 下。每次工作状态检查点中的 `git ls-files --others --exclude-standard` 输出 11.5 MB，超过 `outputMaxBytes`，检查点在每轮之后都失败（一天内 1,208 次）；该副本的工作从未到达其他设备。

## 决定

`watchRoot` 接受 `native`，由 `nativeRecursiveWatch(process.platform)` 决定：在 macOS 和 Windows 上使用平台自身的递归监听，其他平台上通过 `chokidar` 逐个文件夹监听，`ignored` 由 `searchSkip` 构成并设置 `followSymlinks: false`，因此既不读取被忽略的文件夹，也不读取可能位于 Host 任何位置的链接目标。那里的 `chokidar` 后来已由[每个文件夹一个监听](2026-12-23-files-and-sync-never-hold-the-host.zh.md)取代。托管 bundle 把 `.npm`、`.local` 和 `.cache` 加入 `searchSkip`，并为在账户文件夹中工作的对话加入 `.aeven-projects`（项目副本，各自是独立的工作区）和 `.stversions`（文件同步保留的旧版本）。

`@aeven/workspace-git-sync` 新增 `checkpointSkip`：检查点不列出也不携带其中未跟踪文件的文件夹名称，以 `--exclude=<name>/` 传给 `git ls-files`。默认为空；托管 bundle 设为 `.npm`、`.local` 和 `.cache`。

## 考虑过的替代方案

**在 jail 中把工具缓存移出工作区。** 暂不采用：这需要每个账户再挂载一个可写目录，而且 pnpm 把存储硬链接到 `node_modules`，所以存储几乎不额外占用磁盘（删除 2.7 GB 的 `.local` 只释放了 0.7 GB）。

**在所有平台上使用 `chokidar`。** 不采用，因为在 macOS 上它会逐个文件夹监听，而不是使用一个 FSEvents 流。

## 后果

在 Linux 上打开对话不再遍历 `node_modules`、`.git` 或工具缓存。托管项目副本中的工具缓存留在 pink 上。`tests/host.spec.ts` 在两种监听方式下运行监听用例；`tests/checkpoint.spec.ts`（workspace-git-sync）在之前的代码上失败。
