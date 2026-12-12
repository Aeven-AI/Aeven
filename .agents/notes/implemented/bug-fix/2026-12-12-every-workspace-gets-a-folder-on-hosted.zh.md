# Agent Note：Web Host 上的每个 workspace 都有文件夹

Status: implemented

[English](2026-12-12-every-workspace-gets-a-folder-on-hosted.md) | 中文

## 问题

在 Web 上创建的 workspace，菜单里没有“发送副本”“转移”和“一起工作”，而从桌面端同步来的 workspace 三项都有。Web Host 用 `createVirtual` 创建命名 workspace，不记录文件夹。这三项操作都会携带或共享 workspace 的文件夹：[`project-offer`](../../../../packages/host/project-offer/src/index.ts) 拒绝不是 `kind: 'folder'` 且带路径的 workspace，[workspace 行](../../../../packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx) 在分组没有 `cwd` 时隐藏它们。workspace 的菜单因而取决于它在哪台设备上创建。其会话生成的文件也落在账户共享的 `chats` 文件夹，而不在 workspace 中。

## 决定

- [`WorkspaceRegistry`](../../../../packages/workspace/workspace/src/index.ts) 接受 `managedRoot`。设置后，账户拥有的每个 workspace 都有文件夹：`createVirtual` 在返回前通过 `placeManagedWorkspace` 把新 workspace 绑定到 `<managedRoot>/<owner>/.aeven-projects/<workspace id>`；启动时以及每次账户同步后的一轮检查，会绑定每个仍没有文件夹的账户 workspace。Chats 等内置 workspace 不获得文件夹。无法创建的文件夹会记录日志，并在下次启动或同步时重试。
- [`WorkspaceEntity.bindDirectory`](../../../../packages/workspace/workspace/src/entity.ts) 既接受其他设备登记的 workspace，也接受没有文件夹的 workspace。header 不记录目录的会话，仍是列出它的文件夹 workspace 的成员，因此 workspace 获得文件夹后其会话仍留在其中。准入规则不变：新会话只能凭 cwd、作为副本或通过移动加入文件夹 workspace。
- [Web Host bundle](../../../../packages/bundle/hosted-app/cordis.patch.yml) 以与 `working-directory` 相同的条件设置 `managedRoot`，因此这类 workspace 中的会话在其文件夹中、在账户的 jail 内工作。

Web Host 上从桌面端同步来的文件夹 workspace 早已使用 `.aeven-projects/<workspace id>`。在 Web 上创建的 workspace 现在经过同样的文件同步、项目分享和 jail 路径。

## 考虑过的替代方案

**在无文件夹的 workspace 上显示这些操作，选择时再创建文件夹。** 每项操作都需要按需创建的步骤，而在此之前会话仍在共享的 `chats` 文件夹中工作，副本仍会缺少它们的文件。

**只在 `workspace-controller` 中创建文件夹。** 这无法覆盖变更之前创建的 workspace，也无法覆盖从其他设备收到的无文件夹 workspace。

## 影响

- 在 Web 上创建的 workspace 会通过 workspace 文件同步把文件夹同步到账户的桌面端，在那里像其他桌面端创建的 workspace 一样被放置和绑定。
- workspace 在获得文件夹之前其会话生成的文件仍留在账户的 `chats` 文件夹；把它们移入新文件夹是本变更之外的数据步骤。
- 在 workspace 获得文件夹之前列出的会话，现在在该文件夹中工作。
