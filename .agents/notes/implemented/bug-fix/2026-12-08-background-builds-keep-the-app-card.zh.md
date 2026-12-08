# Agent Note：后台构建保留应用卡片

Status: implemented

[English](2026-12-08-background-builds-keep-the-app-card.md) | 中文

## Problem

修改 Web 应用源码并重新构建的 Turn，只有在 `bash` 于前台运行构建时才显示应用卡片（名称、Details、Preview）。`tool-bash` 在前台命令结束后读取输出监视与应用构建监视，并把构建出的应用页面记为 `producedFiles`；以 `run_in_background: true` 启动的命令，或超过 `detachAfterMs` 后交给 job 的命令，只返回 job id，什么也不记录。bash 系统提示要求在后台运行构建，因此遵循它的模型（例如 2026-12-08 用户在对话中途切换到的模型）在切换后的每次修改都失去了卡片。

## Decision

后台或脱离前台的 `bash` 命令在启动前建立同样的监视，进程退出时由它的 job 读取。文件写入 job 的结果 `JobOutcome.producedFiles`，`avn-jobs-local` 在结算后的第一次读取中与 `result` 一起交出一次。`avn-tool-jobs` 随交付输出的那次读取一并传递：`job_output` 结果把它们记为 `producedFiles` 元数据，客户端 `deliverables` Definition、`turnDeliverables` 投影和 Created 列表本来就读取它；内联的完成通知把它们记在 `tool-jobs` source 上，`@aeven/session-turn-outline` 中的 `noticeOutputs` 从那里读取，归入通知进入的 Turn。为此 `turnDeliverables` 状态记录最新开始的 Turn，其 `stateVersion` 为 3。

## Alternatives considered

**要求模型在前台构建**：与提示中对时长不可控命令的规则相矛盾，而且超过 `detachAfterMs` 的构建仍会失去卡片。

**让带文件的 job 的每条通知都指向 `job_output`**：每次后台构建都要多一个模型步骤。

## Consequences

job 的文件只有路径。前台命令的文件以附件保存，由结果内容或其条目引用；而 job 在调用结果写入日志之后才结算，没有已记录的内容为它引用副本；无法打开 Host 文件夹的读者，拿不到后台命令所写文档的下载。

在此变更之前记录的 Turn 保留着不含文件的结果，因此它们的卡片不会恢复。
