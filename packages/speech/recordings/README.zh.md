---
description: "按账户保存录音机的录音：转录经账户同步镜像，音频文件保存在账户的 Aeven 文件夹中。"
kind: "package-reference"
---

# @aeven/recordings

[English](README.md) | 中文

## 概述

`ctx.recordings` 为每个账户保存录音机已完成的录音。一个账户的转录保存在 `dataRoot` 下的一个 JSON 文件中，并镜像到该账户同步的 `recordings` 文档，因此会出现在它的所有设备上；最后修改的条目胜出，删除会留下墓碑记录，在所有设备上移除录音及其音频。音频是每段录音一个文件，存放在账户 Aeven 文件夹内的 `.recordings` 中，因此随该文件夹到达账户的各设备、托管应用与文件云，并计入账户的存储空间。在本宿主上没有 Aeven 文件夹的账户（例如没有登录用户时）把音频保存在 `dataRoot` 下，账户的 Aeven 文件夹首次使用时会把这些音频移入其中。

## 目录

- [使用本包](#use-this-package)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

以绝对路径 `dataRoot` 编排本插件；`maxAudioBytes` 限制一段录音的音频大小。每个方法都以 `owner` 接收账户（没有登录用户时为 `LOCAL_OWNER`，也可从服务的 `localOwner` 读取）：`list` 按从新到旧返回摘要，`has` 在不访问音频文件的情况下判断账户是否有录音，`get` 返回一段录音，`save` 保存一段含有已转录语音的录音，`rename` 与 `remove` 修改一段录音，`appendAudio`、`finishAudio` 与 `readAudio` 分块传输它的音频。`recordingId` 会在任何非 UUID 的 id 成为文件名之前拒绝它。服务在 `sync/status` 时打开账户的同步文档并与本地条目合并；在编排了 `ctx.aevenFolder` 时从中读取账户的 Aeven 文件夹。上传中的文件带 `.tmp` 后缀，文件同步会忽略它。

-----

<a id="further-exploration"></a>
## 延伸阅读

- [api-speech-to-text](../api-speech-to-text/README.zh.md) —— 把本存储暴露给浏览器的 `speech` Remote 方法。
- [ui-sidebar-meeting](../../client/ui-sidebar-meeting/README.zh.md) —— 录音机，它把录音保存到这里并列出它们。
- [sync](../../sync/sync/README.zh.md) 与 [aeven-folder-sync](../../sync/aeven-folder-sync/README.zh.md) —— 本存储所依托的账户同步与同步的 Aeven 文件夹。

-----

<a id="model-experience"></a>
## 模型体验

无，因为保存的转录与音频留在账户自己的存储中；只有当用户把转录添加到聊天，或 agent 通过 `tool-recordings` 读取它时，它才会进入请求。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **无不变式伴生入口** —— 不发布不变式伴生入口，因为每个账户的条目只有一个所有者，即本服务，它在同一次提交中写入本地文件与同步文档，不存在可与之背离的独立观察。
- **音频随 Aeven 文件夹传输** —— 没有 Aeven 文件夹服务的宿主能收到转录，但收不到音频；录音的音频要等该文件夹把它带到另一台设备后，才能在那里播放。
- **录音机中没有重命名控件** —— agent 通过 `recording_rename` 重命名，但录音机的弹窗没有提供重命名。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 —— 点击展开</summary>

无。

</details>
