---
name: swarm
description: Run one job with a team of parallel agents. Split it into independent slices, or race several agents on the same brief, start them all at once, check what each one proves, and return one combined report. Use for /swarm, for "swarm this", "split this across agents" or "use a team", and for wide work such as audits, research across many sources, or the same change in many places.
---

# Swarm

Split work that is wide into parallel agents, then combine what they prove into one result. Start without asking the person to approve the team.

## Steps

1. Say what done means and what the final report must contain.
2. If the job is a few steps, or every part changes the same files, do it yourself and skip the team.
3. Pick the shape. Split the job into slices that do not overlap, or race several agents on the same brief, or both. For a race, decide up front how the winner is chosen: the first that passes, or the best after ranking all.
4. Use at most 8 agents. When the job has more slices, group them so each agent takes several.
5. Write one brief per agent that stands on its own: the goal, its exact slice, how to check its work, and what to report. Give every agent that writes files its own files or folder; no two agents change the same file.
6. Start every agent at once with the subagent tool. For many briefs, start them with the workflow tool.
7. Each agent reports PASS, ISSUES or BLOCKED with evidence: the commands it ran and what they showed. ISSUES lists every problem it can prove, not just the first.
8. Check each result. A result without evidence counts as missing: start that agent once more. A second miss is reported as a gap, never as a pass.
9. Combine the results, run the full check once yourself, and report: the verdict, each slice with its evidence, the gaps, and duplicates merged by their cause.

## Rules

- Agents do not share files they write.
- A missing slice is never counted as passing.
- Report what the agents proved, not what they claimed.
- Start an agent again at most once.
