# Agent Note：后台记忆工作携带 `memory` 用途并会重试

Status: implemented

[English](2026-12-03-background-memory-work-carries-memory-purpose.md) | 中文

## 问题

2026-12-03，一个运行在 Claude Code 上的对话什么也没学到：每次捕获判断、反思和流程提炼都以 `llm_unavailable` 失败。这些调用在任何对话轮次之外运行，却以普通请求到达路由，而 Claude Code 路由只把普通请求当作该对话本身来服务。失败一次的学习运行会被丢弃，一个从未结束的后台写入会无限期占住其会话的写入队列。

## 决策

`GenerateOptions.purpose` 新增 `memory`。MemOS 宿主桥（`memory-memos/src/host-llm.ts`）在除轮次开始时的相关性判断（`RECALL_RELEVANCE_OP`）以外的每个后台调用上设置它；相关性判断在召回预算内运行，必须快速失败。tool-capability 学习器在其学习与维护调用上设置它。只服务实时对话的路由对带用途的请求一次性作答，正如 Claude Code 对标题和压缩所做的那样。

学习器对失败的运行重试 `retries` 次（默认 2 次），等待 `retryDelayMs`（默认 30 秒）并每次加倍；释放时中止等待。没有自身期限的 MemOS 辅助调用使用 `auxiliaryTimeoutMs`（默认 120 秒），一次后台写入最多占用其会话队列 `writeTimeoutMs`（默认 10 分钟），之后下一个写入开始，迟到的写入在结束时记录日志。

## 曾考虑的替代方案

**让每个路由识别后台调用方。** 每个路由都需要自己的识别逻辑，而用途字段已经为标题和压缩承载了这一区分。

**相关性判断也携带 `memory` 用途。** 在 Claude Code 上一次性作答会启动进程，每次约 2.5 秒，会拖住轮次的开始；拒绝它能让召回立即回退。

## 后果

学习与捕获在包括 Claude Code 在内的每个路由上都能工作，代价是在以这种方式回答带用途请求的路由上，每个后台任务多一次一次性模型调用。暂时性失败的运行会被重试而不是丢失。学习器在任务等待时被关闭仍会丢弃该任务；把队列移入能持久化待处理任务的宿主级服务被推迟。
