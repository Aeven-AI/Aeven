# Agent Note：由账户的一台 Mac 制作 Pages 与 Keynote 文件

Status: implemented

[English](2026-12-03-pages-and-keynote-from-a-mac.md) | 中文

## 问题

简历与幻灯片技能只在这些应用可运行的地方交付 Pages 与 Keynote 文件。在 Aeven Cloud 或 Windows 上制作的简历或演示文稿只得到 PDF、Word 与 HTML，导出器会打印 `Pages file not made` 或 `Keynote file not made`。没有开源工具能写出有效的 `.pages` 或 `.key` 文件，因此只有装有该应用的 Mac 才能制作。

## 决定

所有者于 2026-12-03 选择由云端请求已连接的 Mac。`@aeven/mac-export` 通过账户的 `mac-export` 同步文档传递请求与答复；页面与制作出的文件通过同步的 Aeven 文件夹传输，并以 SHA-256 摘要识别，因此 Mac 导出的正是云端发出的内容，云端交付的正是 Mac 制作的文件。模型在导出后调用一次 `export_on_mac`；工具在文件到达时返回，或返回一行原因。

- **同意。** Mac 默认接受请求；Mac 上的设置 → 通用 → 高级有一个开关（`mac-export` `allowRequests`），关闭后它不再被列出并拒绝请求。所有者选择默认开启。
- **无 Mac。** 交付其他文件，回复用一行说明 Pages 或 Keynote 文件需要用户运行着 Æven 的 Mac。
- **范围。** 由简历导出器制作 Pages，由幻灯片导出器制作 Keynote。请求只指定格式和 Aeven 文件夹内的页面；Mac 只运行该格式的随附导出器，一次一个请求。

这是对[机器人运行位置决定](2026-11-10-bot-placement.zh.md)的一个窄例外，该决定让一次运行留在一个 Host 上：这里云端的一轮会等待设备上制作的文件，但没有工具调用、提示或命令在设备上运行。

## 考虑过的替代方案

- **在云端使用 LibreOffice 或其他转换器。** 已否决：没有一个能写出 Pages 或 Keynote 文件。
- **把整轮放到 Mac 上运行。** 已否决：对话会为了一个文件离开 Aeven Cloud，并在 Mac 休眠时停止。
- **对设备的通用远程工具调用。** 已否决：它会让云端的一轮在设备上运行任意工作，而机器人运行位置决定将其排除在范围之外。

## 影响

请求 Pages 或 Keynote 文件的云端一轮最多等待 Mac `answerMs` 加 `arriveMs`。文件通过文件同步出现在每台设备上与页面相同的文件夹中。[包 README](../../../../packages/sync/mac-export/README.zh.md#known-limitations-and-deferred-work) 列出其余限制。

## 验证

在装有 Pages 的 Mac 上运行桌面应用，在 Aeven Cloud 中制作一份简历：本轮的“新建”区块列出 HTML、PDF、Word 与 Pages 文件，Pages 文件可在 Mac 上从 Aeven 文件夹打开。关闭开关后，回复交付三个文件并说明原因。
