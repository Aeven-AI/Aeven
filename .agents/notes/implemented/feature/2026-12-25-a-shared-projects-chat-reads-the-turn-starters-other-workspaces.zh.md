# Agent Note：共享项目的聊天读取 turn 发起者的其他工作区

Status: implemented

[English](2026-12-25-a-shared-projects-chat-reads-the-turn-starters-other-workspaces.md) | 中文

## Problem

在托管 Aeven 上，会话可以读取其所有者的其他工作区文件夹（`ownerWorkspaceReads`），但共享项目的聊天一个也得不到。同时参与两个项目、且各自与不同的人共享的用户，无法让其中一个项目的聊天读取另一个项目的源码，尽管两者都是他们自己的。

之所以不授予，是因为该聊天运行其他成员写的请求，而文件夹按聊天所有者选取：任何成员的 turn 都会读到所有者的文件夹。

## Decision

在共享项目的聊天以及归档在共享项目工作区中的私人聊天里，`SandboxPolicyService` 授予发起当前 turn 的成员（`Session.actor()`）的其他工作区文件夹，并把它们加入该聊天的 `readableRoots`。`sandbox-jail` 不再为共享项目文件夹中的命令丢弃 `additionalReadableRoots`；它本来就以 turn 发起者的身份运行该命令，并且只挂载该账户可读的文件夹（`reads`）。

## Alternatives considered

- **授予聊天所有者的文件夹。** 否决：其他成员在该聊天中的 turn 会读到它们。
- **只授予成员完全重合的项目。** 否决：它拒绝了所报告的情形，即两个项目分别与不同的人共享。

## Consequences

每个成员通过共享聊天读到的，正是他们在自己的聊天中能读到的。成员的 turn 从其他工作区读到的内容会出现在共享聊天中，项目的其他成员看得到；其他成员放进项目的文件也可能在该成员的 turn 中让模型去读取它们；这些文件夹保持只读。
