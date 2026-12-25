# Agent Note：Discord 和 Telegram 的文件工具只在所有者的文件夹内

Status: implemented

[English](2026-12-25-discord-and-telegram-file-tools-stay-in-the-owners-folder.md) | 中文

## Problem

在为多个账户服务的 Host 上，连接器程序以 Host 自己的 Unix 用户运行，位于各账户的沙箱之外。Discord 的 `send_file` 和 Telegram 的 `send_file` 会读取该用户可读的任意路径并发送出去，Telegram 的 `download_media` 会在该用户可写的任意文件夹中创建并写入，且没有审批提示。一个账户可以指向另一个账户文件夹中的文件。Ghost 和 Squarespace 的上传已限制在所有者的文件夹内；这两个连接器没有。通过阅读代码发现；没有在线上 Host 上尝试。

## Decision

两个连接器都采用 Ghost 的规则。`discordReadRoot` 和 `telegramReadRoot` 指向每个账户各有一个文件夹的目录；Host 把 `<root>/<owner>` 作为 `DISCORD_READ_ROOTS` 和 `TELEGRAM_MCP_READ_ROOTS` 传入，托管包两者都设置。指定根目录后，真实路径在其之外的文件会在任何请求之前被拒绝，`download_media` 只写入根目录或守护进程自己的下载文件夹之内，不在别处创建任何内容。Host 在 Discord 审批之前的大小检查遵循同样的根目录，因此不会透露其外文件的任何信息。所有者 id 不是普通文件夹名时不启动服务，而不是启动一个不受限制的服务。Telegram 的两个工具位于引入的上游代码中：检查写在 `native/telegram-mcp/aeven/paths.ts`，上游文件只改动一处导入和两处调用，并记录在该包的 README 中。

## Alternatives considered

- **在账户的沙箱内运行连接器程序。** 暂时否决：沙箱无法访问连接器的凭据和网络，每个连接器都需要单独的通路。
- **通过 MCP SDK 的私有注册表访问 Telegram 的处理函数。** 否决：SDK 更新时会无声失效，而记录在案的两处调用改动不会。

## Consequences

没有这些配置项时（如桌面端），两个连接器的行为不变。在托管 Aeven 上，位于属于其他账户的共享项目文件夹中的文件会被拒绝，与 Ghost 现有行为相同。Telegram 默认把下载保存到自己的文件夹，沙箱内的会话可能无法读取；它可以指定自己的文件夹。Host 侧的接线只有类型检查覆盖。
