# Agent Note：共享项目聊天的每位成员都能看到并回答其审批和提问

Status: implemented

[English](2026-12-12-shared-chat-approvals-reach-every-member.md) | 中文

## 问题

在托管的 ZenWax 聊天（一个共享项目的聊天）中，某个轮次请求批准在预览中点击 `zenwax.aeven.app`。正在看这个聊天的人登录的是另一位成员的账户，而不是发起该轮次消息的成员，因此什么也没看到：`@aeven/api-gateway` 只把 Agent 作用域的 waterfall 送达该轮次所代表账户（`Session.actor`）的 Client，于是该轮次一直等待一个没有任何已打开窗口显示的审批，直到这个人停止它。

## 决定

`@aeven/api-gateway` 中的 `scopedEventAudience` 把共享项目会话的 `approval/request` 和 `user-questions/request` 的受众设为该项目，这样 `IdentityUsers.mayReach` 会把它们送达每位成员的 Client；最先给出的回答结束该请求并撤回其余的，与同一账户多个窗口之间原有的做法一致。`allowSessionCoverage` 为 `account` 的审批仍只发给该轮次的成员：它通过该成员已连接的账户执行操作，例如从其邮箱发送。其他 Agent 作用域的 waterfall，例如 `browser/automation` 和 `location/request`，仍只送达该轮次的成员，由其浏览器和设备处理。

## 考虑过的替代方案

**审批仍只发给发起该轮次的成员。** 由后台任务或其他成员的消息继续的轮次，在该账户上可能无人在看，聊天中的成员也无法让它继续。

**让每位成员也能回答已连接账户的审批。** 那样其他成员就能批准从别人邮箱发出的邮件。

## 影响

未发起轮次的成员也可以允许或拒绝该轮次的浏览器点击和沙箱提权，并回答其提问；该轮次按这个回答继续，仍以它所代表的账户运行。被移出项目的成员不再收到这些请求，因为 `IdentityUsers.mayReach` 在送达时检查项目角色。
