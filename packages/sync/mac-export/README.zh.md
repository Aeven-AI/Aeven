---
description: "在账户的一台 Mac 上为另一台设备（如 Aeven Cloud）上的对话制作 Pages 与 Keynote 文件，以及 export_on_mac 工具。"
kind: "package-reference"
---

# @aeven/mac-export

[English](README.md) | 中文

## 概述

`ctx.macExport` 服务让没有 Pages 或 Keynote 的设备（如 Aeven Cloud）请账户的一台 Mac 从简历页面制作 Pages 文件，或从演示文稿页面制作 Keynote 文件。`@aeven/mac-export/tool` 插件在其之上为模型提供 `export_on_mac` 工具；简历与幻灯片技能在其导出器打印 `Pages file not made` 或 `Keynote file not made` 时调用它。

账户的 `mac-export` 同步文档包含三个映射。Host 设置了 `exporter` 的 Mac 在本机 `mac-export` 设置分区允许请求时（`allowRequests`，默认 true；设置 → 通用 → 高级仅在 Mac 上显示该开关），把自己连同 Spotlight 找到其应用的格式列在 `exporters` 中。另一台设备上的 `make(owner, format, source, signal)` 选出一台列有该格式且在线的桌面设备，让文件同步扫描页面，再把页面在账户 Aeven 文件夹内的路径及其 SHA-256 摘要作为请求写入 `requests`。被请求的 Mac 等到该内容到达，用 Host 自身的运行时对其运行随附技能的 `scripts/export.mjs`，然后把 `done` 连同所制作文件的路径和摘要、或把 `failed` 连同原因写入 `results`。请求设备等到具有该摘要的文件到达页面旁边，若此前没有同名文件则报告为新建，并且无论结果如何都删除两条记录。

Mac 只接受发给它的请求，一次一个，只处理 Aeven 文件夹内的 HTML 页面，并且只运行所请求格式的固定导出器；请求不指定任何命令或参数。撤回的请求会停止其导出。

| 配置 | 默认值 | 含义 |
|---|---|---|
| `exporter` | `false` | 本设备为账户的其他设备制作文件；仅在 macOS 上生效 |
| `scripts` | 随附 `cv` 与 `slides` 技能的 `scripts/export.mjs` | `pages` 与 `keynote` 各自的导出器脚本 |
| `exportMs` | `300000` | 一次导出在 Mac 上最多可用的毫秒数，含等待页面到达 |
| `answerMs` | `360000` | 请求设备等待 Mac 答复的最多毫秒数 |
| `arriveMs` | `120000` | 请求设备在答复后等待所制作文件到达的最多毫秒数 |

桌面组合以 `exporter: true` 挂载该服务；托管组合在文件同步运行时（`AVN_SYNCTHING`）挂载该服务，并在 aeven 预设中启用该工具。

## 目录

- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="model-experience"></a>
## 模型体验

### `export_on_mac` 工具（aeven 预设启用时）

#### 模型看到的内容

一个工具，带两个必填参数：`file`，简历或演示文稿页面的绝对路径或相对工作目录的路径；`format`，`pages` 或 `keynote`。 每种结果一行，`<Mac>` 为该 Mac 的设备名，`<App>` 为 Pages 或 Keynote；制作出的文件还会像声明的 bash 输出一样，通过 `producedFiles` 加入本轮的新建或编辑文件。

##### 该字段的原文

```markdown
Make the Pages file of a CV page or the Keynote file of a deck page on the user's Mac, for when this environment cannot make it: the exporter printed "Pages file not made" or "Keynote file not made". The user's Mac with the Æven desktop app makes it from the page and it appears beside the page. Call it once per page, after the export made the other files, and hand over what it reports.
```

##### 结果原文，依次为已制作、无 Mac、失败、未答复、未到达

```markdown
<Mac> made <path>. Hand it over with the other files.
No Mac of the user with <App> and the Æven desktop app is online, so no <App> file was made. Hand over the other files and say in one line that the <App> file needs their Mac with Æven running.
<Mac> made no <App> file: <reason>. Hand over the other files and tell the user why in one line.
<Mac> did not answer in time, so no <App> file was made. Hand over the other files and say the <App> file can be made later from their Mac.
<Mac> made the <App> file, but it has not arrived here yet; file sync brings it to the user's devices. Hand over the other files and say the <App> file follows in the same folder.
```

#### Token 影响

启用该工具的每次请求约有 120 个 token 的工具定义；每次调用一行结果。

#### KV 缓存影响

前缀稳定：定义在一个会话内不变。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **本轮会等待 Mac。** 请求会让工具调用一直等到 Mac 答复且文件到达，最长 `answerMs` 加 `arriveMs`；锁屏的 Mac 可以制作 Pages 文件，但 Keynote 导出可能要等用户。
- **请求设备因崩溃而放弃的请求会留在文档中。** Mac 的时限检查（`answerMs`）使它不再被处理，但没有机制删除它。
- **应用检查在每次 Host 启动时运行一次。** 桌面应用运行期间安装 Pages 或 Keynote，要到下次启动才生效。
- **尚无真实组合测试。** 测试用共享的 Yjs 文档和假的同步、文件夹与文件同步服务驱动该服务；由 Loader 启动的桌面与托管组合测试延后。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

设计及其对“机器人不混合运行”决定的例外记录在 [Mac 导出 Agent Note](../../../.agents/notes/implemented/feature/2026-12-03-pages-and-keynote-from-a-mac.zh.md) 中。

</details>

**运行时不变量：** 不发布运行时不变量配套模块，因为每个请求及其答复各由一台设备写入并由请求方删除；同一值不存在可能分歧的两个观察。
