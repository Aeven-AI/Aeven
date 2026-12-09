# Agent Note：构建应用的 Turn 指明其应用及地址

Status: implemented

[English](2026-12-08-app-turns-name-their-app-and-its-address.md) | 中文

## Problem

2026-12-07，一个托管对话用八个 Turn 构建了一个沙龙预约应用。其中四件事会让不写代码的人停下来：

- 新应用的第一次 `app_database` `sql` 调用就要求批准。`deletesData` 匹配裸词 `delete`，而外键的 `on delete set null` 和策略的 `for delete` 都包含它。批准卡片用的是站点的生成名称，例如 “talent-beef-drive”，用户从未见过。
- 只有第一个 Turn 显示应用卡片。后续 Turn 通过 `bash` 修改 `.tsx` 和 `.css` 文件并构建；产出文件检查只记录命令文本中点名的受关注文件类型，而没有命令点名 `.html`，所以这些 Turn 没有记录页面，最新的 Turn 没有 Preview 按钮。
- 被问到应用的登录地址时，模型回答 `https://something.aeven.app`。没有任何工具结果或提示文本包含站点的地址或是否已发布。
- 模型为试用应用而写的脚本保存在对话的文件夹中，它们会与应用一起列给用户。

## Decision

`deletesData` 先去掉带引号的名称、`on delete` 和 `for delete` 子句以及 `grant` 语句，再查找 `drop`、`truncate` 和 `revoke`，以及语句中不带 `where` 的 `delete`。带 `where` 的 `delete` 不征求同意即运行：第二个对话在模型删除自己测试产生的预约时又停了一次，而所有者要求构建过程不再等待卡片。这样的 `delete` 仍可能删除并非模型创建的行。批准卡片以模型传入的文件夹名称指明应用。

`tool-bash` 新增 `detectAppBuildOutputs`（默认 `dist`、`build`）。未声明 `output_files` 的前台命令若在含有 `index.html` 的文件夹中工作，会检查 `<folder>/<output>/index.html`；命令使其新建或变化时，该文件夹自身的 `index.html` 以“已修改”加入 `producedFiles`。不保存也不共享它的副本，因此模型可见的结果不变。现有的应用卡片于是出现在每个构建应用的 Turn 上。

`app_database` 的 `enable` 和 `status` 在末尾说明应用是否已发布及其地址，并说明访客看到的是最后发布的版本。web-apps 技能的 `backend.md` 要求模型给出该地址且绝不猜测，技能还要求它用 heredoc 运行自己的测试脚本。技能还要求它使用图库照片，只有用户要求生成图片时才调用 `generate_image`：同一天的另一个对话为一个没人要求配图的应用接连生成了多张图片。

在这些改动之后运行的第三个对话没有要求批准，也没有生成图片，却在一条被 PostgreSQL 以 `42501` 拒绝的访客预约上花了十次调用：页面用 `.select()` 插入，这需要 select 策略，而策略中查找空闲时间的函数以访客身份读取预约。`backend.md` 现在写明这两条规则，并说明 `app_database` 无法以访客身份执行。技能还说明 `/tmp` 在下一条命令中会被清空，此前对保存在那里的照片的四次 `read_image` 调用都失败了。所有者随后要求由用户在图库照片和生成图片之间选择：技能让模型在制作任何图片之前先问一次。

在该对话的预览中，应用菜单里指向首页某一部分的链接（例如 `/#shop`）没有反应。页面脚本把所有指向不同于 `location.pathname` 的 `.html` 页面的链接都交给应用，而文件夹的索引页显示在 `/`，链接却解析为 `/index.html`。脚本现在把两者都按页面文件比较，因此指向当前页面的链接会滚动页面。

## Alternatives considered

**在 `session-turn-outline` 中从 Turn 的命令推导应用。** 该投影只读取事件；它无法判断某个文件夹是应用或构建已运行，`cd` 的目标也给不出与其他产出文件形式一致的路径。

**记录构建页面 `dist/index.html`。** 卡片会被命名为 `dist`，并打开构建输出，而不是预览所服务的应用页面。

**仅在数据库已有行时才要求批准。** 这需要在每条语句前再向 Aeven API 发一次请求，而且第二次迁移时仍会对同样的建表语句要求批准。

## Consequences

应用文件夹中的每个前台命令，在命令前后对每个构建输出多两次 `stat` 调用。在后台运行或分离后完成的构建不记录页面。没有数据库的应用仍然没有能给出其地址的工具。
