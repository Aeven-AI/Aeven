# Agent Note: /megacook and /swarm

Status: implemented

English | [中文](2026-12-19-megacook-and-swarm.zh.md)

## Problem

Issue #1205: turning everything to its highest setting for one task took four steps (`/goal`, the effort in the model menu, `/permission`, and a long prompt asking the model to work hard and split the work), and a team of agents had no entry of its own although the subagent and workflow tools already run one.

## Decision

Two commands in the `aeven` preset, each handing the work to a default skill, and both in the composer's `+` menu below Plan: Swarm with a three-bee icon, then Megacook with Lucide's `chef-hat`. Feedback left that menu; `/feedback` stays a command.

- **`/megacook <goal>`** (`@aeven/command-goal/megacook`) selects the first of `max`, `xhigh` and `high` that the current model offers, switches to `danger-full-access` without asking, and arms the goal with `Use the megacook skill.` as its last paragraph and at least 1024 rounds. An open goal is edited and restarted instead. Provider and model stay as chosen. All four settings are fields of the preset row.
- **The effort is not a new default.** `sessionController.selectReasoningEffort(agent, effort)` records `model/selection` like a picked effort but skips the device default, so one `/megacook` does not put every later conversation on the highest effort. `modelSelectionOf(agent)` reads the current selection.
- **The permission switch is the `/permission` path.** `permissionPresets.select(agent, name)` is the live switch the command already ran, now public; `set(session, name)` stays the initialization writer.
- **`/swarm <job>`** (`@aeven/commands/prompt`) queues `Use the swarm skill for this job:` and the job as the next turn, shown as a `Swarm: …` notice row. The generic plugin keeps `/swarm` to configuration.
- **The skills hold the method.** `megacook` plans, splits with the swarm skill, checks with evidence and completes the goal only when its done condition holds. `swarm` starts at most 8 agents without asking, checks each result's evidence, starts an agent again at most once, and does small jobs alone. The 8-agent cap is the budget guard for now.
- **The `+` menu entry confirms first.** Megacook in the menu opens a `RiskConfirmation` naming the highest effort, Full access and the agent team, and runs `/megacook` only after the acknowledgement; the typed command runs at once.
- **Popups and modals separate by shadow alone.** `--dsw-elevation-prominent` carries no stroke, and every popup, menu and modal rule dropped its ring rebind and inset highlight; the menu's icons draw in `--dsw-alias-label-primary` at one line weight, and the risk warning glyph is no longer red.
- **The effort preference is a list.** Adapters list efforts in display order, which the Claude Agent SDK does not promise is ascending, so the command takes the first configured id the model offers instead of the last listed effort.

## Alternatives considered

- **Switching to the strongest model.** It can move the conversation to another desktop and changes what it costs; the person keeps the model they chose.
- **A picker or a confirmation before the team starts.** Asked for neither; the model decides the shape and starts.
- **Asking before full access in the command.** The person chose the switch to be automatic; the confirmation belongs to the menu entry only.
- **A new swarm engine.** The subagent and workflow tools already run parallel agents; the skill directs them.

## Consequences

- A conversation after `/megacook` runs with full access until the person switches back with `/permission`.
- A worker cap the tools enforce, not only the skill, remains open.
