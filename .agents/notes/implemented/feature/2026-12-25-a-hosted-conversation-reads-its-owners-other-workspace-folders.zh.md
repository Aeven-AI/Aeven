# Agent Note：托管会话可读取其所有者的其他工作区文件夹

Status: implemented

[English](2026-12-25-a-hosted-conversation-reads-its-owners-other-workspace-folders.md) | 中文

## Problem

`project-context` 把所有者其他项目文件夹的标题和路径交给每个会话，并告诉模型在问题涉及这些文件夹时读取它们。在托管 Host 上这从未生效：监狱只挂载会话自己的工作区，`read` 和 `read_image` 拒绝其外的每个路径。有人以另一个工作区中的旧网站为起点构建新网站时，得到的回答是找不到源代码。

## Decision

`SandboxExecutionPolicy` 新增只读授权 `additionalReadableRoots`。部署设置 `ownerWorkspaceReads` 时，`SandboxPolicyService` 用会话所有者除会话自身工作区之外的文件夹工作区填充它；hosted bundle 设置了此项。共享项目的聊天、共享项目工作区中的私人聊天以及没有所有者的会话不会得到任何文件夹，关联到共享项目的工作区也不会被列入，因为其他成员会写入那些文件。监狱在确认每个授权文件夹位于同一账户文件夹内、不在任何项目内且不包含工作区之后，先于可写根目录以 `--ro-bind-try` 挂载它。`tool-fs` 接受这些文件夹下的读取目标。选择规则与 `project-context` 列出的一致，因此提示词与沙箱相符。

## Alternatives considered

- **用工具把指定工作区复制到当前工作区。** 它会重复占用账户的磁盘限额，并且提示词仍然承诺一个会失败的读取。
- **复用 `readableRoots`。** 该字段是限制：设置后会移除其他位置的读取，且只有共享项目的聊天使用它。
- **挂载账户的整个文件夹。** 其中包含聊天文件夹、其他会话的附件以及监狱有意隐藏的 `.transfer` 文件夹。
- **从托管提示词中移除该列表。** 以旧项目为新项目起点的请求仍会失败。

## Consequences

植入某个工作区的文本可以让托管会话读取所有者的其他工作区，并把内容发送到出口代理允许的任何主机；桌面端一直具有这种访问范围。每条命令为每个工作区多带一个挂载。在另一个工作区中运行的命令只能看到它目前已同步的部分。本地后端不限制读取，并忽略该字段。
