# Agent Note：Telegram 聊天查找遍历全部对话框，已保存联系人获得列表工具

Status: implemented

[English](2026-12-03-telegram-dialogs-page-past-the-recent-cache.md) | 中文

## 问题

2026-12-03，在一个有 1,082 个对话框的账户上，Aeven 找不到与某位联系人的 Telegram 聊天。内置的 `bstuff/telegram-mcp` 只把最近的 `TELEGRAM_MCP_DIALOG_LIMIT`（400）个对话框载入缓存，而 `list_chats`、`resolveChat` 以及 `aeven/refs.ts` 中的 Aeven 人员查找都只筛选这份缓存，因此提高 `limit` 或传入 `refresh: true` 都永远到不了更早的聊天。连接器没有已保存联系人的列表工具；经由 `telegram_api_call` 调用 `contacts.GetContactIDs` 只返回一半列表，且每个 id 后跟一个零，因为 teleproto 的 schema 将其声明为 `Vector<int>`，而 Telegram 发送 64 位 id（[Telethon #4524](https://github.com/LonamiWebs/Telethon/issues/4524)）。

## 决策

`source/src/client.ts` 在已加载的对话框旁保留一个 teleproto 对话框迭代器作为游标，并导出 `findDialogs(match, { need })`：只有当已加载对话框的匹配数少于 `need` 时，才按每页 `TELEGRAM_MCP_DIALOG_LIMIT` 个加载更早的页。加载逐个执行，遍历过的页一直缓存到 `TELEGRAM_MCP_DIALOG_TTL` 到期。`resolveChat`（按 id 与按标题）以及 `aeven/refs.ts` 中的 `userDialogs`/`userById` 只要求一个匹配，因此位于最近对话框中的聊天不产生额外请求，只有未命中时才遍历更早的页。`list_chats` 接受 `offset`，带筛选时搜索全部对话框，并给出下一页的 offset。Aeven 自有的 `list_contacts` 通过 `contacts.GetContacts` 读取通讯录，其 `User` 对象带有完整 id，并按名称分页。这是对 `source/` 的唯一修改；包 README 为上游同步记录了它，所提供的工具清单增至 52 个（[守护进程笔记](../architecture/2026-10-07-telegram-connector-daemon.zh.md)）。

## 曾考虑的替代方案

**提高 `TELEGRAM_MCP_DIALOG_LIMIT`。** 每次刷新缓存都会拉取全部对话框，这会拖慢大账户上的每次查找，而超出任何固定上限的账户仍会遇到同样的失败。

**保持 `source/` 不变，从 `aeven/` 覆盖 `list_chats`。** 每个接受 `chat` 的上游工具都经由 `resolveChat` 解析，因此其他地方仍然无法到达更早的聊天。

## 后果

未命中近期对话框的查找会逐页请求更早的对话框，因此大账户上的首次未命中比命中缓存更慢；之后的查找会复用已遍历的页面，直到 `TELEGRAM_MCP_DIALOG_TTL` 到期。换来的是：账户上的每个聊天都能被所有接受 `chat` 的工具找到。`source/` 带有一处本地修改，每次同步上游都必须保留。

## 验证

`tsc` 与守护进程构建通过。实际检查在开发版桌面端中让 Aeven 查找报告里的那个聊天。
