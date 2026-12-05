# Agent Note：Discord `send_file` 写明大小上限，并在请求批准前拒绝过大的文件

Status: implemented

[English](2026-12-05-discord-upload-limit-stated-before-approval.md) | 中文

## 问题

2026-12-05，所有者要求一个会话把 96 MB 的宣传视频发布到两个 Discord 服务器。Agent 把它编码为 17 MB 并调用 `send_file`；所有者批准了这次发布，随后 Discord 服务端以“The file is larger than this connector may upload.”拒绝。Agent 重新编码为 5.7 MB，远低于可容纳的大小，并再次请求批准。10485760 字节的上限只存在于 Discord 服务端的默认值中：工具描述、错误信息和 Discord 技能都没有给出数字，而大小检查在上传内部执行，此时 Host 已经请所有者批准了一次不可能成功的发布。

## 决策

- **描述和错误信息带上数字。** `send_file` 根据配置的上限描述其限制（“at most 10.0 MB”），本地拒绝会写明文件大小和上限。Discord 自身返回的 413 对应专门的句子，而不是通用的拒绝。
- **Host 先拒绝，再询问。** `account-integrations` 的批准规则读取 Discord `send_file` 调用所指文件的大小，并用同样的两个数字拒绝超过上限的文件。不是绝对路径、或不是可读普通文件的路径会进入通常的批准流程，由 Discord 服务端报告该失败。
- **上限由 Host 持有。** `discordMaxUploadBytes`（默认 10485760，最大 536870912）是经过校验的 `Config` 字段，并以 `DISCORD_MAX_FILE_BYTES` 传给 Discord 服务端，因此 Host 的检查与服务端的检查读取同一个值。

## 考虑过的替代方案

- **读取服务器的加成等级并推导上限。** 这能在无需配置的情况下为已加成的服务器提高上限，但每次批准前都要多一次 Discord 请求，并让 Host 依赖 Discord 的等级表；因此保留了配置的上限。
- **只在 Discord 技能中写明上限。** 技能按需加载，而部署可以更改上限，因此在调用工具的地方这个数字会缺失或过时。

## 影响

Agent 第一次尝试就能把文件大小调整到上限以内，所有者也不会再被要求批准连接器会拒绝的上传。服务器已加成的部署可以提高 `discordMaxUploadBytes`；上限高于服务器实际限制时，批准后会得到 Discord 自身的 413。
