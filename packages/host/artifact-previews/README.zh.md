---
description: "Artifacts 页面的卡片图片：每个文件版本一张 WebP，由浏览器、pdf.js、sharp 或内嵌缩略图绘制，以账户各设备算出相同的 id 保存，并在设备之间共享。"
kind: "package-reference"
---

# @aeven/host-artifact-previews

[English](README.md) | 中文

## 概述

Artifacts 页面把 Aeven 生成的每个文件显示为一张卡片，`avn-host-artifact-previews` 负责绘制卡片图片。它在 Connection 的 fetch 表上注册 `GET`／`HEAD` `/api/artifact-preview?sessionId=…&path=…`，按与 `/api/workspace-file` 相同的所有权与读取规则经 [workspace 文件服务](../../api/workspace-files/README.zh.md) 解析文件，并以 WebP 作答：网页、Markdown 文件或文本文件在共享的无头浏览器中截图，PDF 的第一页由 pdf.js 在 worker 线程中绘制，图片被缩小，Office 或 iWork 文件显示旁边同名的 PDF，否则显示其自带的缩略图。每个文件版本只绘制一次，并以账户各设备算出相同的 id 保存在 `cacheDir` 中；在运行文件同步的地方，账户的图片会与其其他设备共享，因此一台设备画过的图片不会在另一台设备上重画。没有图片的文件回答空的 204，绝不回答错误状态。插件提供 `artifactThumbs`，为 [Artifacts 列表](../artifacts/README.zh.md) 给出每个文件的图片 id，并为[消息分享插件](../message-share/README.zh.md)给出文件的图片，用于其链接的卡片；不在本设备上的文件给出最后存入的图片。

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

在提供 Artifacts 页面的 Host 中组合本插件。它注入 `connection`、`workspaceFiles` 与 `fs`；只有存储副本才会读取 `sessionPersistence`、`attachments` 与 `identityUsers`，`@aeven/motion-hyperframes` 是可选 peer，用于查找或下载浏览器。

### 最小配置

```yaml
- id: artifact-previews
  name: '@aeven/host-artifact-previews'
  config:
    cacheDir: !!js avnHomePath('artifact-previews')
```

[`avn-web-app`](../../bundle/web-app/README.zh.md) 挂载这一行，使用已安装的 Chrome 而不下载浏览器；桌面 Host 的补丁加上 `browserCacheDir: avnHomePath('motion', 'browser')`，使页面预览共用 Motion 下载的无头 shell。[`avn-hosted-app`](../../bundle/hosted-app/README.zh.md) 用 `AVN_HOSTED_PREVIEW_BROWSER` 设置 `browserPath`。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `cacheDir` | 必填 | 缓存图片的目录。 |
| `browserPath` | 未设置 | 页面与文本预览使用的 Chromium 可执行文件；未设置时使用已安装的 Chrome、Chromium、Edge 或 Brave。 |
| `browserCacheDir` | 未设置 | 未安装浏览器时下载无头 shell 的目录；未设置时不下载任何内容。 |
| `width` / `height` | `480` / `600` | 图片尺寸（像素），最小 64；卡片为 4:5。 |
| `posterWidth` | `1280` | 视频海报图的宽度（像素）。 |
| `quality` | `80` | WebP 质量，1 到 100。 |
| `concurrency` | `2` | 同时运行的绘制数；其余按到达顺序等待。 |
| `timeoutMs` | `15000` | 一次截图或 PDF 绘制的时间预算；整个绘制在两倍于此的时间后取消。 |
| `browserIdleMs` | `60000` | 没有待绘制预览时无头浏览器保持打开的时长。 |
| `networkIdleMs` | `3000` | 截图前等待已加载页面网络安静下来的最长时间。 |
| `settleMs` | `800` | 截图前给已加载页面完成绘制的时间。 |
| `maxSourceBytes` | `64 MiB` | 为绘图读取的最大文件；本机磁盘上的页面不受此限，只读取其开头这么多字符。 |
| `builtPages` | `['dist/index.html', 'build/index.html']` | 相对于应用源页面所在文件夹依次尝试的构建页面。 |
| `documentChars` | `12000` | 放到文档页上的 Markdown 或文本文件字符数。 |
| `projectQuietMs` | `5000` | 应用项目在多长时间内没有变化后，才在后台绘制其新图片；更早请求的卡片会立即绘制。 |
| `maxWorkerHeapMb` | `512` | PDF worker 的堆上限，最小 64。 |
| `openingChars` | `4000` | 会被接受并校验；当前没有代码路径读取它。 |
| `blankStdev` | `3` | 所有颜色通道标准差都低于此值、且页面在截图范围内没有显示文字、控件或媒体的截图视为空白，不产生图片。 |
| `pdfToolPath` | 无 | poppler 的 `pdftocairo` 可执行文件，代替 pdf.js 绘制 PDF 的第一页；它绘制失败时回退到 pdf.js，没有该程序的机器在 Host 重启之前不再尝试。 |
| `officePath` | 无 | LibreOffice 的 `soffice` 可执行文件，把既没有同名 PDF 也没有内嵌缩略图的 Office 或 iWork 文件转换为 PDF 以供绘制。 |
| `ffmpegPath` | 无 | 截取视频卡片图片的 `ffmpeg` 可执行文件：由 ffmpeg 的 `thumbnail` 滤镜从前 60 帧中选出最有代表性的一帧。没有它时视频没有图片，其卡片播放视频本身。 |
| `toolDirectory` | 操作系统临时目录 | `pdftocairo` 与 `soffice` 的工作目录，每次运行一个私有目录，结束后删除。 |
| `toolRunner` | 无 | 运行 `pdftocairo` 与 `soffice` 所用的 argv 前缀，例如只能看到 `/usr` 与 `toolDirectory` 的 bubblewrap 隔离环境；省略时直接运行。 |

### 哪些文件有图片

扩展名决定渲染器：`html` 与 `htm` 是页面；`pdf` 是 PDF；`png`、`jpg`、`jpeg`、`gif`、`webp`、`avif` 与 `svg` 是图片；`md`、`markdown` 与 `txt` 是文本；`docx`、`pptx`、`xlsx`、`key`、`pages` 与 `numbers` 是 Office 或 iWork 文件；`mp4`、`mov`、`webm` 与 `m4v` 是视频。其他扩展名不读取文件，直接回答 204。图片按 EXIF 方向旋转，并从顶部裁切到卡片尺寸。画满整个区域的 SVG 以同样方式填满卡片；其他 SVG（例如徽标）完整显示在白底上，本身偏亮时显示在近黑底上（`src/drawing.ts`）。Markdown 文件去掉 YAML front matter 后，以 GitHub 风格 Markdown 渲染在白色文档页上；其中的原始 HTML 显示为文本，图片被隐藏，因此页面不加载任何内容，排版完成即截图，不经过网页所需的等待。`.txt` 文件保留其分行。Office 或 iWork 文件显示旁边同名 PDF 的第一页，slides 与 CV skill 会导出这个 PDF，并使用该 PDF 自己的图片 id，因此两张卡片共用一次绘制；没有同名 PDF 时，显示其 zip 容器中 `preview.jpg`、`QuickLook/Thumbnail.jpg`、`preview-web.jpg`、`preview-micro.jpg` 或 `docProps/thumbnail.{jpeg,jpg,png}` 中第一个存在的条目。

### 路由

`?revision=1` 回答一个 16 字符的修订号，它由各渲染器版本与图片尺寸、质量推导而来。`?account=1` 以 204 作答，并在 `X-Aeven-Account` 中给出调用者的账户 id，没有账户的调用者得到 401；Host 前面的代理用它为每个账户保留每张 immutable 图片的一份副本，并用它回答该账户的每台设备。以 `id` 指明图片 id 的请求，在该 id 下已存有图片时，先从账户已保存的图片作答，不查看 Session 或文件。以请求所指明的 id 作答的图片带有 `Cache-Control: private, max-age=31536000, immutable`；其他图片应答都是 `private, no-cache`，并以图片 id 作为 `ETag`，匹配的 `If-None-Match` 回答 304。缺少 `sessionId` 或 `path`，或路径含 NUL，回答 400。缺失或他人的 Session、被拒绝的路径、目录、不在本设备上的文件、大于 `maxSourceBytes` 的文件，以及绘制结果为无图片的版本，在账户某台设备为该文件最后保存的图片已到达本机时以那张图片作答，否则回答 204。不在本设备上的 Markdown 或文本文件，按其 Session 日志记录的文本绘制：即最后一次 `write` 或 `str_replace_editor` create 的内容，并按顺序应用其后每次成功的 `edit` 或 `str_replace`。路由从不等待同步把文件带来。

带 `copy=<attachmentId>&whole=1` 且路径为视频时，路由返回该存储视频的海报图而非卡片图片：同一代表帧，不裁剪，保持视频自身的形状，宽 `posterWidth`。视频播放器在片段加载前显示它。海报图的 id 由副本的内容地址推导，以永不变化图片的缓存策略返回，不记录指针；提到该副本的 `tool/result-file` 事件同样算作日志引用了它。被擦除 Session 的海报图按其日志提到的附件 id 删除。

带 `copy=<attachmentId>` 时，不在本设备上的文件从该存储副本绘制，前提是 Session 属于调用者，且其日志中某个 `tool/result` 事件在其元数据中提到该 id（如 `meta.producedFiles` 与 Motion 影片的 `meta.film`），或在其内容中提到它（如生成的图片或视频）。副本从不变化，因此其图片 id 就是副本的内容地址。页面的副本没有图片，因为页面所在文件夹不随副本一起保存。没有内嵌缩略图的 Office 副本只能经由 LibreOffice 获得图片。

### 可观察的失败

抛错的绘制连同图片 id 以警告级别记录，且不被记下：在 Host 重启之前不再尝试那张图片，因为超时之类的原因可能消失。缺少浏览器则完全不被记住：`BrowserUnavailableError` 回答 204，下一次请求会再次尝试启动浏览器。在未指定 `ffmpegPath` 的 Host 上的视频，以及在未指定 `officePath` 的 Host 上没有缩略图的 Office 或 iWork 文件，回答 204 且不留标记，因此指定了该程序的 Host 会绘制同一版本。绘制结果为无图片的版本记录在共享文件夹之外的标记中，因此一台设备画出的空白绝不会阻止另一台设备绘制该文件。自身地址回答 HTTP 400 及以上的页面、只画出单一颜色且没有显示文字、控件或媒体的页面，以及旁边没有构建结果的应用源页面，都没有图片。读者离开不会取消绘制，因为同一版本之后的查看都读取它的结果。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 缓存

图片 id 是一个 SHA-256 的前 40 个十六进制字符，哈希的内容是渲染器版本、种类、图片尺寸与质量，以及标明版本的信息：对文件而言，是其 Session id、日志记录的路径、以整秒计的修改时间与大小，文件同步会把它们原样带到每台设备；对已存储副本而言，是副本的内容地址。`PreviewCache` 存储 `<cacheDir>/shared/<账户>/<id 的前两个字符>/<id>.webp`，写入时先用临时名再重命名，因此读者永远看不到半个文件；本设备绘制为无图片的版本则存一个空的 `<cacheDir>/none/<id 的前两个字符>/<id>.none` 标记。`<cacheDir>/shared/<账户>/present/<设备>.json` 记录每台设备持有的文件，由 `publishPresent` 按同一顺序写入（无论扫描以何种顺序列出这些文件），且只在列表变化时写入，由 `presentElsewhere` 读取，后者跳过本设备自己的记录、无法解析的记录，以及不持有该账户任何文件的设备的记录，因为尚未记录其文件的另一台设备可能持有它们。`<cacheDir>/shared/<账户>/by-file/<xx>/<key>.<设备>.txt` 按 Session 与路径保存每台设备为该文件最后存入的图片的 id；其中图片在本设备上的最新一个供不在本设备上的文件作答。每台设备只写自己的那一个，因此文件同步不会遇到同一指针的两个版本；设备替换图片时，会保留另一台设备仍指向的图片。当 `session-persistence/erased` 报告某个 Session 已被抹除时，插件针对该 Session 日志中提到的每个具有图片种类的路径（以及每个 Office 或 iWork 文件旁的 PDF），移除其各指针所指的图片、这些图片的标记以及指针本身，从本设备的 `present` 记录中去掉该 Session 的文件，并丢弃该 Session 重建的文件文本；随后文件同步会从该账户的其他设备上移除这些共享文件。在挂载了 `fileSync` 的地方，账户同步一开始服务某个账户，其 `shared` 文件夹就以由账户推导出的文件夹 id 共享，并标为不保留冲突副本的 `derived` 文件夹；另一台设备的记录变化时发出 `artifact-previews/present`。对同一 id 的并发请求共享一次绘制。`artifactThumbs.idOf` 还会把尚未存有图片的文件排入绘制队列，逐个进行，排在读者自己的请求之后，因此账户的其他设备无需有人打开卡片就能收到图片。某个渲染器改变其绘制内容时按种类提升 `RENDER_VERSION`，这会改变该种类的每个 id 与路由修订号。

### 浏览器

`PreviewBrowser` 在第一次截图时启动一个 `puppeteer-core` 浏览器，预览持续到来时复用它，最后一次预览后 `browserIdleMs` 关闭它，插件被 dispose 时结束它，即使它仍在启动或正在打开标签页：此时所有截图都会失败，没有截图会继续等待 Puppeteer 不再给出的回应。Puppeteer 自带的信号处理器已关闭，因此收到停止信号后由 dispose 负责关闭浏览器；浏览器结束后会释放它的输出管道，因为 Chrome 启动的 Google 更新程序可能在它之后继续运行并占用这些管道。没有 `browserPath` 时，它向 `@aeven/motion-hyperframes/browser` 请求已安装的浏览器，设置了 `browserCacheDir` 时则请求下载的无头 shell。标签页以两倍卡片尺寸、0.5 的设备缩放因子布局，等待 `load`、网络安静、字体、两个动画帧与 `settleMs`，然后截图。除打开页面的那次导航外，主框架的每次导航都会被中止，因此重定向桩页面截到的是它自身。

### 页面

本机磁盘上的页面经 `serveFolder` 打开：这是一个绑定在空闲端口上的回环服务器，每个页面文件夹一个，在浏览器运行期间保持运行并随浏览器一起关闭，在解析符号链接后只以 `GET` 与 `HEAD` 提供页面所在文件夹内的常规文件，使页面的 JavaScript 模块与相对资源能够加载。`index.html` 在 `/` 打开，即应用自身路由所认的主页地址。不在本机磁盘上的页面作为内容设置。`needsAppServer` 标记加载 TypeScript、JSX、Vue 或 Svelte 源码、在没有 import map 时导入裸包名、或带有 `%PUBLIC_URL%` 或 `%BASE_URL%` 的页面；这样的页面被替换为第一个存在的 `builtPages` 条目，否则没有图片。

在 [`@aeven/host-app-preview`](../app-preview/README.zh.md) 提供 `appProjects` 的地方，本机磁盘上作为 Vite 项目 `index.html` 的页面无论其标记写的是什么，都按应用绘制。其图片 id 还涵盖其 Session 在该文件夹中的最近一次编辑（列表以 `edited` 传入），以及其构建输出 `index.html` 的修改时间和大小，因此一次编辑或一次构建都会给它新的 id。构建比页面和这些编辑更新时，图片从构建绘制；否则从项目开发服务器提供的页面绘制，开发服务器经 `appProjects.lend` 借用并在截图后释放；再否则从较旧的构建绘制；两者都没有的项目不获得图片。请求新 id 的卡片会在那时绘制；否则在项目 `projectQuietMs` 内没有变化后于后台绘制，且只针对每个文件的最新版本。存储它会删除被它替换的图片。没有 `index.html` 的项目（如 TanStack Start 应用）按其文件夹地址所代表的页面路径以同样方式绘制；在图片 id 以及与构建的比较中，由其 `package.json` 代替页面文件。手机应用的项目会说明如何拍摄其图片：它按手机屏幕的尺寸绘制，再以 `width` 和 `height` 的两倍把该图片绘制到其分享页面所显示的手机中，因为安装弹窗会以更大尺寸显示它。

### PDF

设置 `pdfToolPath` 时，`pdftocairo` 把第 1 页绘制为宽度两倍于卡片的 PNG，再由 sharp 裁切到卡片；在一份 930 kB 的演示文稿上实测为 0.5 秒，pdf.js 为 1.4 秒。每次运行获得最小环境、自己的目录和 `timeoutMs`。没有该程序时，`drawPdf` 为每个 PDF 启动一个 worker 线程，并把 `resourceLimits.maxOldGenerationSizeMb` 设为 `maxWorkerHeapMb`。worker 加载 `pdfjs-dist`，把第 1 页按卡片宽度缩放绘制到白色的 `@napi-rs/canvas` 画布上，并从顶部裁切。worker 在 `timeoutMs` 后、中止时或回复后被终止。从构建的 `lib/` 运行时入口是 `lib/pdf-worker.cjs`；从源码运行时经 tsx 启动 `pdf-worker.ts`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、路由、修订号与缓存头、存储副本访问、按种类绘制 |
| [`src/drawing.ts`](src/drawing.ts) | SVG 的卡片图 |
| [`src/kinds.ts`](src/kinds.ts) | 扩展名表、同名 PDF 路径、应用源页面检测 |
| [`src/cache.ts`](src/cache.ts) | `previewKey`、磁盘缓存、`DrawingQueue` |
| [`src/browser.ts`](src/browser.ts) | 共享无头浏览器与截图 |
| [`src/folder-server.ts`](src/folder-server.ts) | 回环只读文件夹服务器 |
| [`src/pdf.ts`](src/pdf.ts)、[`src/worker.ts`](src/worker.ts)、[`src/pdf-protocol.ts`](src/pdf-protocol.ts) | PDF worker 启动、绘制与消息 |
| [`src/office.ts`](src/office.ts) | Office 与 iWork 内嵌缩略图 |
| [`src/text.ts`](src/text.ts) | Markdown 与文本文档页 |
| [`src/tools.ts`](src/tools.ts) | 在私有临时目录中运行 `pdftocairo` 与 LibreOffice |

</details>

-----

<a id="further-exploration"></a>

为应用源页面绘制的构建，是第一个解析到该页面文件夹之内的 `builtPages` 候选；经由离开该文件夹的链接到达的候选会被跳过（[决策](../../../.agents/notes/implemented/bug-fix/2026-12-25-shared-pictures-and-card-builds-stay-with-their-owner.zh.md)）。

## 进一步探索

阅读以下内容，了解本路由共用的文件解析、它绘制所用的存储副本，以及挂载它的组合。

- [Workspace 文件服务](../../api/workspace-files/README.zh.md)——`locateFile` 与 `/api/workspace-file` 的所有权规则。
- [Attachment](../../attachment/attachment/README.zh.md)——`copy=<attachmentId>` 读取的存储副本。
- [Motion HyperFrames](../../motion/motion-hyperframes/README.zh.md)——本包复用的浏览器解析与无头 shell 下载。
- [avn-web-app 组合包](../../bundle/web-app/README.zh.md)——挂载这一行的组合。
- [HTTP 服务器子系统](../../../docs/subsystems/web-server.zh.md)——Host 路由如何被提供。

-----

<a id="model-experience"></a>
## 模型体验

无。该路由为 Artifacts 页面绘制卡片图片，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明哪些文件没有图片、哪些开销没有上限。它们是当前包约束，不是任务积压。

- **缓存从不清理**——每个已绘制的版本与每个无图片标记都留在 `cacheDir` 下，并留在账户图片所共享到的每台设备上；编辑过的文件会留下早先的图片，直到该目录被删除。抹除一个 Session 只会移除其文件指针所指的图片；其文件的早先版本，以及按内容地址键控、与其他 Session 共享的存储副本图片都会保留。
- **只有 `officePath` 指明 LibreOffice 的地方才渲染 Office 与 iWork 文件**——在其他地方，既没有同名 PDF 也没有内嵌缩略图的文件没有图片。
- **只有 `toolRunner` 指明时程序才被隔离**——没有它时，`pdftocairo` 与 `soffice` 以 Host 自身的用户读取账户的文件。
- **页面的 npm 包不在本设备上时从 npm CDN 获取**——文件同步不携带 `node_modules`，因此文件夹服务器把缺失的包文件重定向到 jsDelivr 上 `package-lock.json` 所指明的版本，预览浏览器为此需要网络访问；锁文件中没有该包条目的文件夹在没有它的情况下绘制。
- **WebGL 在有 GPU 的地方使用 GPU**——一个 3D 页面在 Apple M2 Max 上绘制用时 1.4 秒，软件渲染为 6.5 秒；没有 GPU 的机器（例如服务器）以软件绘制。
- **页面与文本图片需要浏览器**——没有已安装的 Chromium 系浏览器、`browserPath` 或 `browserCacheDir` 时，页面、Markdown 与文本文件每次请求都回答 204。
- **除非 `appProjects` 借出开发服务器，应用源页面经构建绘制**——没有 `@aeven/host-app-preview`，或其 `devServers` 关闭时，应用从其最近一次构建绘制，因此该构建之后的编辑要等再次构建后才会显示。
- **应用的图片只跟随其自身 Session 记录的编辑**——在该 Session 之外做的编辑（例如在读者的编辑器中或由命令做出）只有在页面或构建输出变化后才会改变图片。
- **不在本机磁盘上的页面不加载相对资源**——它作为内容设置而没有其文件夹，因此使用相对地址的样式表、脚本与图片不会出现在图片中。
- **不渲染 Office 文件**——既没有内嵌缩略图、也没有同名 PDF 的文件没有图片，PDF 也只显示第一页。
- **其他格式没有图片**——SVG、视频、音频以及表外的每个扩展名都回答 204。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**运行时不变式：** 不发布运行时不变式伴生入口，因为本包只拥有一条路由注册和一个缓存，而缓存对某个版本的唯一记录就是它自己的键文件；不存在可能与之背离的、对所拥有关系的第二个观察。
