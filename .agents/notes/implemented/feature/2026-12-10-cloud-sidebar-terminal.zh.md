# Agent Note：Æven Cloud 上的右侧边栏终端

Status: implemented

[English](2026-12-10-cloud-sidebar-terminal.md) | 中文

## 问题

右侧边栏的终端只在桌面应用中运行，其 shell 是读者自己电脑上的进程。托管组合关闭了 `terminal-controller` 与 `ui-sidebar-terminal`，因为在服务许多账户的 Host 上，不受约束的 shell 会触及每个账户的数据，所以 Web 客户端以及显示 Web 客户端的 iPhone 与 Android 应用改为打开“在 Aeven 桌面版中可用”对话框。读者要求终端在应用中像在桌面上一样工作。

## 决定

托管终端是其账户监狱中的 shell，也就是 bash 工具的命令已在其中运行的那个监狱：

- `@aeven/api-terminal-controller` 新增 `confineShells`。启用后，在 `spawnTerminal` 分配 PTY 之前，每个用户 shell 的 argv 都经过执行环境的 `ctx.sandbox.confine()`，对 shell 的工作目录使用 `workspace-write`；没有沙箱的执行环境会拒绝该 shell。由于监狱从空环境启动，`TERM` 与 `AVN_SESSION_ID` 通过 `env` 在监狱内设置。
- `SandboxPolicy` 新增 `ownTerminal`：argv 运行在专为它分配的终端上。`@aeven/sandbox-jail` 随即省去 bubblewrap 的 `--new-session`，使 shell 把 PTY 保留为控制终端：Ctrl-C 与 Ctrl-Z 向其前台作业发送信号，bash 具备作业控制。`--new-session` 用于阻止受限命令向它共用的终端注入输入；此终端只通向被监禁的 shell，并且 pink 还以 `dev.tty.legacy_tiocsti = 0` 运行。
- 托管组合在 `AVN_HOSTED_SANDBOX=1` 时启用这两行，并设置 `hostShells: true` 与 `confineShells: true`。启用 `hostShells` 时，shell 在账户中该会话的文件夹（`chats/` 或项目的文件夹）中打开，而不恢复会话的 Agent，因此由另一台设备运行、Host 只做镜像而无法恢复的会话也能打开终端；只有监狱关闭时，桌面交接对话框才仍是终端入口的启动器，因为启动器只响应没有窗格注册的类型。
- `ui-sidebar-terminal` 在触摸屏上、屏幕获得焦点时，在屏幕下方显示按键行：Esc、Tab、作用于下一个键的 Ctrl，以及按运行中程序设置的光标键模式发送的四个方向键。按键在按下时保留焦点，使手机键盘保持打开。

已在 pink 上以 Host 用户、使用已安装的 `aeven-sandbox-exec`、bubblewrap、Landlock 启动器与系统调用过滤器检查：保留会话时，shell 以 `aeven-sandbox` 运行，Ctrl-C 只结束正在运行的命令（状态 130），Ctrl-Z 将其停止且 `jobs`/`kill` 能触及它，调整大小能到达 shell，Python 看到新尺寸的终端；使用 `--new-session` 时，bash 报告没有作业控制，Ctrl-C 结束整个 shell。

## 考虑过的替代方案

**PTY 放在监狱内，并配一个中继助手。** 它保留 `--new-session`，但需要沙箱镜像中的新助手、用于调整大小与信号的旁路通道以及自己的前台检查，而相比只通向自身 shell 的终端，并没有隔离上的收益。

**为终端提供每账户的云机器（E2B 或虚拟机）。** 它隔离得更彻底，但每个打开的终端都要占用一台机器，并把账户的文件与其聊天和命令使用的文件夹分开。

## 后果

- shell 以监狱的限制运行：账户文件夹、只读镜像、出站代理、账户的 cgroup 与磁盘配额，以及无法访问其他账户的文件。
- `tty` 显示 `/dev/console`，因为 PTY 的从设备在监狱的 `/dev` 中没有路径；需要从设备路径的程序（例如询问密码的 `ssh`）找不到它。
- `signalForeground` 无法向被监禁的作业发送信号，因为它以沙箱用户运行；在终端中输入的按键通过终端本身发送信号。
- 托管环境中的模型获得 `sidebar_terminal` 工具，并像桌面上一样请求批准。
