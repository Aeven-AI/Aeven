# Agent Note：连接器启动时不再 fork Host

Status: implemented

[English](2026-12-23-connectors-start-without-forking-the-host.md) | 中文

## 问题

在长对话和对话列表被拆分为小步之后，托管 Host 仍会记录 250 至 535 ms 的 `event loop held`，且常常出现在对话开始一轮时。对运行中的 2.8 GB Host 所做的 CPU 分析显示了一轮会启动什么：每个本地连接器（Google、Discord、Microsoft）都是独立的程序，而 MCP SDK 的 stdio 传输会为每一个 fork Host。一次启动占住事件循环约 57 ms：28 ms 复制页表，再用 29 ms 等新程序运行。对话会同时连接其所有账户，因此这些启动一个接一个、中间没有停顿；在一个测试对话中，四个连接器里的前两个连续占住了 115 ms。jail 在一轮结束后修复已写文件时，也以同样的方式 fork Host。在同一份分析中，已经通过 [`@aeven/subprocess-executor`](../../../../packages/subprocess/subprocess-executor/README.zh.md) 启动的命令只需 1 至 3 ms。

## 决定

`@aeven/mcp-client` 新增 stdio 选项 `managedProcess`，通过自己的传输 `ManagedStdioTransport` 由 `ctx.subprocess` 启动服务器。账户连接器启用该选项。jail 的修复同样通过 `ctx.subprocess` 启动。托管环境的启动器池由 8 个增至 16 个，因为多个对话可能同时打开，而找不到就绪启动器的启动会 fork Host。

连接器通过环境接收令牌，而启动器过去把每个变量都作为 `env` 的参数传递，其他本地用户可在短时间内读取。现在，启动器由 shell 导出名称像凭据的变量，只把其余变量作为参数传递。

## 考虑过的替代方案

**让连接器依次启动并在中间停顿**被否决：每次启动仍会占住事件循环 57 ms，而且第一步要等更久。**让所有 stdio 服务器都由子进程提供方启动**被否决：如果某个组合的子进程提供方在别处运行程序（例如 E2B），为 Host 所在机器配置的服务器就会被移走。**在对话之间共享一个连接器进程**还能节省内存，但会改变持有某个账户令牌的进程的归属；消除卡顿并不需要它。

## 影响

关闭连接器会结束其整个进程树，而不只是直接子进程。未挂载子进程提供方时，连接器会失败，错误消息会指出该选项。在托管机器上，连接器是执行器辅助进程的子进程，因此进程列表中不再把它们显示在 Host 之下。
