# Agent Note: iPhone 与 iPad 应用检查生成的媒体，并让读者举报与屏蔽

Status: implemented

[English](2027-01-01-phone-app-content-safeguards.md) | 中文

## 问题

Apple 审核准则 1.2 要求含有用户生成内容的应用过滤不当内容、提供举报方式，并允许一个人屏蔽滥用者。该应用三者皆无。Web 客户端、桌面应用与 Android 应用不得改变。

## 决定

**一个标记说明轮次来自该应用。** [`client-store`](../../../../packages/client/store/README.zh.md) 的 `clientApp()` 依据应用外壳声明的用户代理 `AevenNative (iPhone)` 识别该应用，iPad 声明的也是它。每个启动或引导轮次的请求都以 `clientApp: 'ios'` 携带该答案，Host 把它记录在消息来源上；不带消息的操作则记录为可忽略的事件 `client/app`。`Session.turnClientApp()` 从日志推导它，因此排队或引导的消息、重试、编辑、子代理以及在已连接桌面上运行的轮次都会保留它。任何模型请求都不包含它。

**带标记轮次的媒体在前后各检查一次。** [`media`](../../../../packages/media/media/README.zh.md) 就每个 provider 的请求与结果询问同一个审查方；[`media-aeven`](../../../../packages/media/media-aeven/README.zh.md) 注册该审查方，由它调用 Aeven API，并在自己的网关调用上写明该应用，由网关自行检查。视频以 ffmpeg 取出的八帧画面检查。[`subscription-auth`](../../../../packages/llm/subscription-auth/README.zh.md) 的 Grok 与 Codex 工具不经 `ctx.media` 调用供应商，它们询问同一个审查方。没有答复时不返回任何内容。没有标记的轮次走原来的路径。

**举报与屏蔽是一个插件。** [`ui-safety`](../../../../packages/client/ui-safety/README.zh.md) 只列在移动应用的名单中，并且只在 iOS 上起作用。它把操作发布给绘制回复、图片、成员与邀请的各个包；没有发布时，它们绘制的内容与之前相同。屏蔽属于 Aeven API 上的账户，API 会丢弃被屏蔽者的邀请、提议、提及与通知；应用略去其消息。

## 考虑过的替代方案

**检查每个客户端的媒体**被否决：为了一家商店的规则，它会给网页与桌面上的每次生成增加一次请求与等待。

**标记连接而不是轮次**被否决：排队的消息、子代理与已连接的桌面，都在提出请求的连接之后或之外运行。

**在 Host 上隐藏被屏蔽者的消息**被否决：日志由所有成员共享，其他客户端也会显示出这一变化。

## 影响

只有在该应用中启动的轮次会被检查。同一账户在网页、桌面或 Android 上制作的图片会出现在应用的对话、“创作”页与文件中，生成时没有经过检查。在应用中创建的 Bot 由创建它的 Host 为其每次执行加上标记；该 Host 把这一事实保存在自己的 `automation_origins` 存储域中，而不写入同步的定义，因为读取定义的设备可能运行较早的版本。在其他 Host 上的执行、在其他地方创建的 Bot 以及 webhook 入口的轮次不带标记。使用旧版本的已连接桌面会忽略它。作为独立进程运行的外部代理、用户添加的 MCP 服务器，以及调用图像服务的脚本，在 `ctx.media` 之外生成，不受检查。Host 重启后，Grok 视频任务的标记会丢失。视频的声音不检查。

屏蔽只在 iPhone 与 iPad 应用中可见。
