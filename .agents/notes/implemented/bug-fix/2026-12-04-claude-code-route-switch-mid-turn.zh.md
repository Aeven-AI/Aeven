# Agent Note：对话在回合中途从 Claude Code 切走

Status: implemented

[English](2026-12-04-claude-code-route-switch-mid-turn.md) | 中文

## 问题

一位用户在 [Claude Code 对话路由](../feature/2026-12-02-claude-code-chat-route.zh.md)的对话中请求用 ffmpeg 压缩影片，回合开始六秒后选择了 Aeven-1.0-Flash。Aeven 循环在 Claude Code 的第一次工具调用后结束了该步，并把下一次请求发给 Flash。随后出现两个故障：

- **Claude Code 在看不见的地方继续工作。** CLI 的回合从未被中断，于是它执行了两遍编码并写出回复；两者都没有到达对话，迟到的消息还排在该对话下一次 Claude Code 请求的队列里。
- **回合卡住。** Flash 读到历史中的 Claude Code 调用，调用了 `Bash` 镜像工具。该对话的 Claude Code 会话仍然存活，镜像便等待一个 Claude Code 永远不会为它从未发出的调用产生的结果，直到用户停止回合。

## 决定

- **镜像只等待 Claude Code 自己的调用。** `ClaudeCodeSession` 记录它流出的每个 Claude Code 自有工具调用，并在镜像取走结果后忘掉它。`ClaudeCodeRuntime.toolOutcome` 立即拒绝其他任何调用，提示 "Only Claude Code can run `<name>`. Switch this chat back to a Claude Code model."，无论该对话的 Claude Code 会话是否存活。
- **发往其他路由的请求会中断 Claude 回合。** 投递桥接工具结果的每对话 `session/event` 监听器也监视 `request/header`：指名其他 provider 的请求头会中断该对话正在运行的 Claude 回合，被中断回合迟到的消息与任何中断一样被跳过。

## 考虑过的替代方案

**在 `model/selection` 时中断。** 用户一选模型就会记录选择，这能最早停下 Claude Code，但此时 Aeven 循环可能仍在读取某个 Claude Code 步，或在等待该步工具调用的镜像；此时中断会让这些读取悬空。下一步的请求头只在该步的工具全部结算后才记录，因此它中断时没有未完成的读取。

**切换时销毁 Claude Code 会话。** 这同样能停止回合，但会结束 CLI 进程及其已加载的上下文，切回时要付出冷启动；中断则为下一次 Claude Code 请求保留会话。

**对其他路由的请求隐藏镜像工具。** 这消除了诱因，但模型仍可能说出历史里的工具名，而强制应在执行处完成；镜像的拒绝覆盖每一个调用方。

## 影响

切换在下一个请求头时才中断，而不是在选择时，因此新路由在首次请求前压缩对话期间（报告的对话中为 47 秒），Claude Code 仍可能继续运行。其他路由对 Claude Code 工具名的调用会立即失败，模型会读到应改用自己的工具。

## 验证

`packages/llm/llm-claude-code/tests/runtime.spec.ts` 用脚本化的 Agent SDK query 驱动运行时：Claude Code 自己的调用返回其结果；会话存活时，另一个模型对 `Bash` 镜像的调用被拒绝；已被取走的结果不能再次等待；指名其他路由的请求头会中断 Claude 回合，而指名本路由的不会；销毁对话会移除监听器。没有这项改动时，拒绝用例会卡住，中断用例会失败。
