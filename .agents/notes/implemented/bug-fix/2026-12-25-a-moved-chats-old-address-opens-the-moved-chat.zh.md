# Agent Note：已移动对话的旧地址打开移动后的对话

Status: implemented

[English](2026-12-25-a-moved-chats-old-address-opens-the-moved-chat.md) | 中文

## 问题

把对话共享给项目会移动它：`session.move` 把整份日志写入一个带新 id 的新 Session，擦除源对话，并在账户的同步索引中记录这次移动。此后仍指向旧 id 的任何东西都落空。2026-12-25，在托管 Host 上，对话共享两分钟后点开的一条通知加载了旧的 `/c/<id>` 地址。Web 客户端把不指向任何已列出对话的地址当作 New Session 链接，请求 Host 创建该 id，Host 照做了：共享项目里在原对话旁边出现了一个使用旧 id 的空对话，读者以为对话停止了。账户同步从不列出已擦除的 id，所以这个空对话也只存在于一台设备上。

同一天，共享对话的 `@` 弹出菜单不再提供 Æven 和成员。2026-12-14 的一次改动把弹出菜单中的行换成了灰色行内文字，只有 Tab 或右方向键能接受，而手机键盘两者都没有，并且把 `@ae` 拼成了 `@aeen`。

## 决定

- `SessionHandoff.movedTo(owner, sessionId)` 给出持有已移动 Session 日志的 Session，并跟随之后的移动。session-sync 提供方根据账户索引中的移动记录作答，包括索引打开之前或账户镜像尚未启动时所做的移动。
- 带有请求 id 的 `session.create` 先询问它。已移动的 id 不创建任何内容，返回 `{ sessionId: <替代者>, movedFrom: <所请求的> }`；已删除的 id，或替代者已被删除的已移动 id，返回 `session/not-found`。账户从未擦除过的 id 照旧创建；没有登录或没有 session sync 的 Host 不变。
- Web 客户端本来就打开创建所返回的 id。当它与地址中的 id 不同时，客户端替换地址，这样后退不会回到旧地址并重复请求。
- `@` 弹出菜单的 `member` source 恢复为 2026-12-14 之前的样子：先是 Æven，再是其他成员，按输入的文字过滤。行内灰色提及文字及其 `mentionNames` 插槽被移除，Tab 重新作用于弹出菜单中高亮的行。灰色的下一条消息建议不变。

## 考虑过的替代方案

- **以带有替代者的错误拒绝已移动的 id。** 客户端需要第二次请求才能打开它；直接返回替代者，让现有的“打开创建所返回的对话”路径完成这件事。
- **在弹出菜单旁保留行内灰色提及文字。** Tab 会先作用于灰色文字，再轮到弹出菜单中高亮的行，两者对 Tab 插入什么会不一致。

## 后果

移动记录本来就随账户的索引文档传播，所以账户的每台设备在同步之后都以同样的方式解析旧 id；没有新增存储数据。尚未收到该记录的设备行为与修复前相同。

在已删除对话的地址上重新加载页面，现在会打开一个普通对话，而不是在已删除的 id 下创建一个空对话。

## 验证

在旧代码上失败的规格：`commands-create-moved.host.spec.ts`、`erasures-at-start.spec.ts` 中的 `movedTo` 用例、`workspaces-service.client.spec.ts` 中的已移动地址用例，以及 `browser-plugin.client.spec.ts` 中恢复的 member 用例。
