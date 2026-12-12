# Agent Note：应用的副本与转让

Status: implemented

[English](2026-12-12-copies-and-transfers-of-apps.md) | 中文

## 问题

项目副本会去掉每个应用 `.env` 中的数据库行，却携带应用的 `dist/`，而其构建含有发送者的数据库地址和密钥，因此在有人重新构建之前，副本的预览会读写发送者的数据库。bundle 略过 `node_modules`，所以在托管 Host 上收到的应用没有指向共享应用模板的链接，`aeven-build` 拒绝构建它。bundle 还携带发送者的 `.aeven-workspace` 标记和 Syncthing 的文件。关联到共享项目的工作区在菜单中提供转让，但成员发起时会被 Aeven API 拒绝，所有者发起时则会把应用从成员手中移走，并把共享文件夹移到回收站。

## 决定

副本略过每个去掉数据库行的 `.env` 旁边的 `dist` 文件夹；转让对使用其他账户数据库的应用同样处理，并保留它所转移应用的构建。web-apps 技能的副本步骤在写入新的 `.env` 后运行 `aeven-build`。bundle 从不携带 `.aeven-workspace`，默认 `excludes` 包含 `.stfolder`、`.stversions` 和 `.stignore`。

在有 `package.json` 而没有 `node_modules` 的文件夹中，`aeven-build` 链接 `project/package.json` 声明完全相同的 `dependencies` 和 `devDependencies` 的最新已安装模板版本，因此构建使用应用创建时的软件包和 import map。其他应用会被拒绝，并提示使用 Æven Desktop。

关联到共享项目的工作区的转让以 `not-allowed` 拒绝，工作区菜单在那里隐藏转让；发送副本仍然可用。

## 考虑过的替代方案

**所有副本都略过所有构建文件夹。** 没有数据库的应用的构建中没有地址，其副本在重新构建前将什么也不显示。

**链接 `current` 所指的模板版本。** 用旧版本创建的应用声明的是其他软件包，用较新的软件包构建可能失败或改变页面。

**允许所有者转让共享项目。** 成员会在未被询问的情况下失去他们正在使用的文件夹和应用。

## 影响

- 收到的副本在首次构建前没有预览。
- 软件包与任何已安装模板版本都不匹配的应用仍然只能在 Æven Desktop 中构建。
