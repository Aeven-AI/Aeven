# Agent Note：CV 导出交付其页面、首次构建列为新建，并在 Aeven Web 上于浏览器中打开 PDF

状态：implemented

[English](2026-12-02-cv-exports-deliver-and-open.md) | 中文

## 问题

2026-12-02 在 Aeven Cloud 中构建的一份 CV 出现了四个问题。导出器对页面预览的 `read_image` 调用以 `EACCES` 失败：`mkdtemp` 以 `0700` 模式创建每个预览文件夹，这会清空共享的 `.aeven-previews` 根目录下的 ACL mask，因此 Host 的用户无法在同一轮中打开这些图片。[Host 访问说明](2026-11-28-sandbox-files-open-to-the-host.zh.md)中记录的轮末修复只覆盖之后的读取，而该轮的文件夹在之后仍是关闭的。第一次导出因账户磁盘已满而失败，留下一个空的 `cv.pdf`，于是下一次导出把 PDF 列为已编辑、把 Word 文件列为新建，一次首次构建被拆成两个块。CV 技能把 `cv.pdf`、`cv.docx` 和 `cv.pages` 列为输出，因此 `cv.html` 从未进入文件列表。在 Aeven Web 上，文件列表中的 PDF 会被下载，因为文件侧边栏没有文档查看器，而网页端也没有可交给的桌面应用。

## 决定

CV 和幻灯片导出器通过 `scripts/preview-folder.mjs` 创建预览文件夹，它让已配置的 `AVN_EXPORT_PREVIEW_DIR` 下的文件夹为 `0770` 模式；系统临时文件夹中的文件夹保持 `0700`。bash 工具把命令执行前为空的声明输出或检测到的输出算作新建，因此失败写入留下的文件会归入其首次构建的新建块。CV 技能在一次调用中运行渲染和导出，并把 `cv.html` 列为输出，与其他文件一起交付页面，并说明 Pages 文件只在装有 Pages 的 Mac 上生成。在 Host 无法打开路径的页面上，生成的 PDF 在新的浏览器标签页中打开，有存储副本时从副本打开；标签页在点击之内、在询问侧边栏之前打开，因此浏览器保留所需的用户激活。

## 考虑过的替代方案

- **由 Host 修复每个预览文件夹。** 否决：只有文件的所有者可以更改其模式，而导出器在创建文件夹时正是其所有者。
- **在文件侧边栏中显示 PDF。** 暂时否决：这需要侧边栏中的文档查看器，而每个网页读者已经有浏览器自带的查看器。
- **不借助 Pages 应用写入 Pages 文件。** 否决：开源写入工具处于 alpha 阶段或只读，且无法还原模板的版式；Pages 文件仍与 Mac 绑定。

## 影响

在托管 Host 上，模型可在生成 CV 和幻灯片预览的同一轮中读取它们。命令执行前为空的文件现在会报告为新建，即使是用户有意清空的文件。Aeven Web 在新标签页中打开 PDF；桌面应用仍把它们交给默认应用。云端构建的 CV 交付 HTML、PDF 和 Word；装有 Pages 的 Mac 会额外生成 Pages 文件。`packages/preset/agent-presets/tests/preview-folders.spec.ts`、`packages/shell/tool-bash/tests/tools.spec.ts` 中的空文件用例，以及 `packages/client/ui-deliverables/tests/file-links.client.spec.ts` 中的 PDF 用例覆盖这三种行为。
