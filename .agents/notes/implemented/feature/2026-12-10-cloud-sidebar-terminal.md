# Agent Note: The right sidebar's terminal on Æven Cloud

Status: implemented

English | [中文](2026-12-10-cloud-sidebar-terminal.zh.md)

## Problem

The right sidebar's terminal ran only in the desktop app, where its shell is a process on the reader's own computer. The hosted composition turned `terminal-controller` and `ui-sidebar-terminal` off, because an unconfined shell on a Host serving many accounts would reach every account's data, so the web client and the iPhone and Android apps, which show the web client, opened the "Available in Aeven Desktop" dialog instead. The reader asked for the terminal to work in the apps as it does on the desktop.

## Decision

A hosted terminal is a shell inside its account's jail, the one the bash tool's commands already run in:

- `@aeven/api-terminal-controller` gains `confineShells`. With it, each user shell's argv goes through the execution environment's `ctx.sandbox.confine()` with `workspace-write` on the shell's working directory before `spawnTerminal` allocates the PTY; an execution environment without a sandbox refuses the shell. `TERM` and `AVN_SESSION_ID` are set inside the jail through `env`, since the jail starts from an empty environment.
- `SandboxPolicy` gains `ownTerminal`: the argv runs on a terminal allocated for it alone. `@aeven/sandbox-jail` then leaves out bubblewrap's `--new-session`, so the shell keeps the PTY as its controlling terminal: Ctrl-C and Ctrl-Z signal its foreground job and bash has job control. `--new-session` exists to stop a confined command injecting input into a terminal it shares; this terminal reaches only the jailed shell, and pink also runs with `dev.tty.legacy_tiocsti = 0`.
- The hosted composition enables both rows with `AVN_HOSTED_SANDBOX=1`, `hostShells: true` and `confineShells: true`. With `hostShells`, a shell opens in the conversation's folder in the account (`chats/` or the project's folder) without resuming the conversation's Agent, so a conversation that another device runs, which the Host only mirrors and cannot resume, still opens a terminal; the desktop handoff dialog stays the Terminal entry's launcher only when the jail is off, because a launcher answers only a kind no pane registers.
- `ui-sidebar-terminal` shows a key row under the screen on a touch screen while the screen has focus: Esc, Tab, a Ctrl that applies to the next key, and the four arrows in the cursor-key mode the running program set. The keys keep focus on pointer down, so the phone keyboard stays open.

Checked on pink as the Host user with the installed `aeven-sandbox-exec`, bubblewrap, Landlock launcher, and system-call filter: with the session kept, the shell runs as `aeven-sandbox`, Ctrl-C ends only the running command (status 130), Ctrl-Z stops it and `jobs`/`kill` reach it, a resize reaches the shell, and Python sees a terminal of the new size; with `--new-session`, bash reports no job control and Ctrl-C ends the whole shell.

## Alternatives considered

**The PTY inside the jail, with a relay helper.** It keeps `--new-session`, but needs a new helper in the sandbox image, a side channel for resizes and signals, and its own foreground inspection, for no isolation gain over a terminal that reaches only its own shell.

**A per-account cloud machine (E2B or a VM) for terminals.** It isolates further, but costs a machine per open terminal and splits the account's files from the folder its chats and commands use.

## Consequences

- Shells run with the jail's limits: the account folder, the read-only image, the egress proxy, the account's cgroup and disk quota, and no other account's files.
- `tty` names `/dev/console`, because the PTY's slave has no path in the jail's `/dev`; programs that need the slave's path, such as `ssh` asking for a password, do not find one.
- `signalForeground` cannot signal a jailed job, which runs as the sandbox user; keys typed into the terminal signal through the terminal itself.
- The model on hosted gains the `sidebar_terminal` tool, asking approval as on the desktop.
