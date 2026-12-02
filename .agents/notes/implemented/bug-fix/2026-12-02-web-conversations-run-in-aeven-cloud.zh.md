# Agent Note：在 Aeven Web 上输入的对话在 Aeven Cloud 运行，且能获取公开文件

Status: implemented

[English](2026-12-02-web-conversations-run-in-aeven-cloud.md) | 中文

## 问题

chat.aeven.io 上一个使用 Codex 订阅模型的对话暴露了五个故障：

- 它的回合在用户的桌面设备上运行，尽管 Aeven Cloud 提供该模型。[远程](../feature/2026-11-10-remote-runs-web-chats-on-the-desktop.zh.md)默认把每个 Web 对话发给在线的桌面设备。
- 每条消息都短暂显示为“排队中”。控制器把还没有设备应用的转发输入列为排队行，即使没有回合在运行。
- 桌面回合制作的影片在 Web 上没有图片。这些图片属于该账户在 Aeven Cloud 上的文件夹仍需下载的约 1 GB 内容，而 Syncthing 按随机顺序拉取。
- 之后在 Aeven Cloud 运行的回合无法写入桌面设备创建的文件夹：Syncthing 应用了发送方的 `0755` 模式，收窄了 ACL 掩码，去掉了 jail 用户的写权限。
- 该回合也无法下载这些图片：jail 的出站允许列表只包含软件包仓库。

## 决定

- **路由。** 始终在线设备上的 `homeOf` 只转发固定在某台桌面设备上的对话。还没有设备运行过的对话留在始终在线设备上，除非用户为它选择了桌面设备。固定来自“选择桌面设备”，或来自只有桌面设备提供的模型路由（`claude-code`、`copilot-oauth`）。用户从这类路由切换到始终在线设备自己提供的路由时，它的 `selectModel` 会把对话取回。
- **排队行。** `withPending` 只在有回合运行时列出还没有设备应用的输入。没有回合运行时，这样的输入会在 `remoteFallbackMs` 内开始下一回合，其发送方把它显示为已发送。
- **拉取顺序。** 共享文件夹按 `newestFirst` 拉取。
- **权限。** `avn-file-sync-syncthing` 新增 `ignorePerms`，托管 bundle 会设置它。
- **出站。** `allow` 接受表示所有主机的 `*`，`deny` 列出即便如此也拒绝的主机。托管 bundle 允许 443 端口上的所有主机，并拒绝 `github.com` 与 `*.github.com`，它们仍走带凭据的 Git 和 API 路由。代理只接受不带末尾点号的完全限定 DNS 名称，因此单段名称、IP 地址或 `github.com.` 都会被拒绝，它还拒绝 6to4 和 Teredo 地址。地址检查、连接已检查的地址、每账户的连接与字节上限以及每日 2 GB 上限均未改变。

## 考虑过的替代方案

把桌面默认保留在一个设置后面被否决：用户决定 Web 提供的模型就在 Web 上运行，而桌面设备在“选择桌面设备”中一按即可选用。

延迟一段时间后再把未应用的输入列为排队行，可以让它在等待期间在其他设备上可见，代价是每个输入一个定时器；等待时间以 `remoteFallbackMs`（10 秒）为上限，因此改为不列出该行。

更长的图片和数据主机出站允许列表被否决：用户的请求会指名任意公开站点，而代理的地址检查、端口列表和字节上限并不依赖主机名。

## 影响

Web 对话要使用计算机操作和桌面设备的浏览器，需要“选择桌面设备”或仅桌面设备提供的模型。jail 中的命令可以在账户上限内读取任何公开 HTTPS 站点并向其上传；明文 HTTP、其他端口、私有地址以及通过 `apt` 安装软件包仍被拒绝。在其他设备上，等待首个回合的消息在该回合写入日志之前不会显示。

## 验证

session-controller、session-sync 和 sandbox-jail 的 spec 通过。在 chat.aeven.io 上的实际检查：桌面应用打开时 Codex 对话在 Aeven Cloud 运行，Claude 对话在桌面设备上运行，消息在其回合开始前不显示“排队中”，jail 中的命令能从公开站点下载图片。
