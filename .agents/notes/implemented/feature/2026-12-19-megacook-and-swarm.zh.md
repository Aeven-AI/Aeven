# Agent Note：/megacook 与 /swarm

Status: implemented

[English](2026-12-19-megacook-and-swarm.md) | 中文

## Problem

Issue #1205：把一项任务的所有设置调到最高需要四步（`/goal`、模型菜单中的推理强度、`/permission`，以及一段要求模型全力工作并拆分任务的长提示词）；智能体团队也没有自己的入口，尽管 subagent 与 workflow 工具已经能运行团队。

## Decision

`aeven` 预设中的两个命令，各自把工作交给一个默认技能，并都出现在输入框 `+` 菜单中“计划”下方：先是带三蜂图标的 Swarm，再是带 Lucide `chef-hat` 图标的 Megacook。“反馈”离开该菜单；`/feedback` 仍是命令。

- **`/megacook <goal>`**（`@aeven/command-goal/megacook`）选择当前模型提供的 `max`、`xhigh`、`high` 中的第一个，不经询问切换到 `danger-full-access`，并启用 goal：`Use the megacook skill.` 作为最后一段，至少 1024 个 Round。若有未完成的 goal，则改为编辑并重新启动它。供应商与模型保持原选择。四项设置都是预设行的字段。
- **推理强度不是新的默认值。** `sessionController.selectReasoningEffort(agent, effort)` 像手动选择一样记录 `model/selection`，但跳过设备默认值，因此一次 `/megacook` 不会让之后的所有对话都使用最高推理强度。`modelSelectionOf(agent)` 读取当前选择。
- **权限切换走 `/permission` 的路径。** `permissionPresets.select(agent, name)` 就是该命令原有的实时切换，现在公开；`set(session, name)` 仍是初始化写入方。
- **`/swarm <job>`**（`@aeven/commands/prompt`）把 `Use the swarm skill for this job:` 加上任务排为下一轮次，显示为 `Swarm: …` 通知行。通用插件让 `/swarm` 只需配置。
- **技能承载方法。** `megacook` 先规划，用 swarm 技能拆分，以证据检查，仅在完成条件成立时完成 goal。`swarm` 不经询问最多启动 8 个智能体，检查每个结果的证据，同一智能体最多重启一次，小任务独自完成。8 个智能体的上限是目前的预算保护。
- **`+` 菜单入口先确认。** 菜单中的 Megacook 打开一个 `RiskConfirmation`，说明最高推理强度、完全访问与智能体团队，勾选确认后才运行 `/megacook`；手动输入的命令立即运行。
- **弹出层与模态框只靠阴影区分。** `--dsw-elevation-prominent` 不再带描边，所有弹出层、菜单与模态框规则都去掉了描边重绑定与内高光；菜单图标以 `--dsw-alias-label-primary` 绘制并保持同一线宽，风险警告图标不再是红色。
- **推理强度偏好是一个列表。** 适配器按显示顺序列出推理强度，而 Claude Agent SDK 不保证其升序，因此命令选择模型提供的第一个配置 id，而不是列表中最后一个推理强度。

## Alternatives considered

- **切换到最强模型。** 这可能把对话移到另一台桌面并改变费用；用户保留自己选择的模型。
- **团队启动前的选择器或确认。** 两者都未被要求；由模型决定结构并启动。
- **命令切换到完全访问前询问。** 用户选择了自动切换；确认只属于菜单入口。
- **新的 swarm 引擎。** subagent 与 workflow 工具已能运行并行智能体；由技能指挥它们。

## Consequences

- `/megacook` 之后的对话保持完全访问，直到用户用 `/permission` 切回。
- 由工具而非仅由技能强制执行的智能体上限仍待实现。
