# Agent Note：登出的页面先脱离会话，再请求 API

Status: implemented

[English](2026-12-12-sign-out-leaves-the-session-first.md) | 中文

## 问题

在 chat.aeven.io 的账号菜单中登出后，下一个页面停在加载动画上，直到读者手动刷新。账号菜单调用 `signOut` 后加载 `/`。在 `/logout` 结束会话期间，正在登出的文档仍在工作：账号 socket 报告会话已结束，于是在该文档中再次运行 gate；应用仍在发出的 Host 调用发现没有 bearer，便去续期。每次续期都会获取整个源共享的 `aeven-session-refresh` Web Lock 并调用 `/refresh-token`。在那次失败登出的 nginx 日志中，`/` 的加载完成时旧文档的 `/refresh-token` 仍未结束，而新文档从未向 API 发出任何请求：它的 gate 在等待旧文档持有的锁。在正常的登出中，旧文档的续期先完成。

## 决策

`signOut` 在请求 API 之前调用 `beginSignOut`，把文档标记为处于两次会话之间。此后 `sessionBearer` 不续期、直接返回空，传输不访问 Host、直接返回 `401`，账号 socket 触发的 `leaveForSignIn` 不运行 gate。页面接下来显示什么由 `signOut` 的调用方决定：账号菜单加载 `/`，恢复界面的登出让该界面结束，gate 再次读取会话。下一个开始监视会话的 pass 会清除该标记，与任何会话结束之后相同。

## 考虑过的替代方案

**限制等待刷新锁的时间。** 不持锁就继续的续期可能出示另一个标签页已经轮换掉的 refresh cookie，API 会因此结束会话。锁的等待保持不设上限，而离开的文档不获取锁。

## 影响

`tests/watch.client.spec.ts` 在安装传输后登出，然后依次触发一次 Host 调用、一次 bearer 读取、账号 socket 的报告以及一小时的续期定时器；在改动之前的代码上，页面在 `/logout` 之后又向 `/refresh-token` 发送了两次请求。
