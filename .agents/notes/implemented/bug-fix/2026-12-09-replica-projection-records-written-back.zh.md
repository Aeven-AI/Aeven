# Agent Note：冷读取后写回副本的投影记录

Status: implemented

[English](2026-12-09-replica-projection-records-written-back.md) | 中文

## 问题

当 Aeven Web 打开在桌面上运行的对话时，pink 上的托管 Host 会阻塞事件循环数秒，nginx 对排在其后的请求返回 `502`。一次冷打开的 CPU 剖析显示，最长的阻塞在 `hydratePrepared` 中：`restore` 从第一个事件起折叠投影单元（`foldFromStart`），并为其余单元重放很长的尾部，在 1.86 秒的阻塞中占 1.2 秒，下一个请求又花了 0.9 秒。

在 pink 上，971 条副本记录中有 885 条至少有一行属于较旧的 `stateVersion`（`turnOutline` 3、`turnDeliverables` 1 或 2、`contextPressure` 4、`workingDirectory` 2），505 条缺少某个单元的行。带有这种行的单元在每次冷读取时都要重新折叠整个日志。记录由实时 write-behind 和导入后的 `coldSnapshot` 写入；副本从不在 Host 上运行，而 `hydratePrepared` 不写任何内容，因此这些记录一直过时，对话的每次冷读取都重复这次折叠。

## 决定

`hydratePrepared` 对每个已准备的 Session 比较一次注册表在已水合切点处的行与存储的记录，当某个单元没有行、行的 `stateVersion` 较旧或行处于其他水位时写回记录。它只对副本（`header.replica`）这样做：持久化层不会为副本合成恢复闭合事件，并会从其事件中去掉撕裂的尾部，因此已准备的事件正是存储的日志，记录不会超前于日志。Host 可能运行的 Session 在此路径上仍不写入，因为其观察可能包含尚未持久化的闭合事件。写入与 `coldSnapshot` 一样是 fail-soft 且即发即弃的。

## 考虑过的替代方案

**为每个已准备的 Session 写回。** 非副本的观察可能以尚未持久化的合成闭合事件结尾；越过它们的行会超前于存储的日志。

**启动时一次性重写所有过时记录。** 这会在启动时折叠每个副本的日志，包括没人打开的对话；冷读取本来就会折叠正在打开的那个。

## 影响

- 对带有过时记录的副本，第一次冷读取的代价与之前相同；之后对同一日志的冷读取都从各单元的行开始。
- 单元的 `stateVersion` 升级只让每个副本在下一次冷读取时完整折叠一次，而不是每次冷读取都折叠。
- 对约 300,000 个事件的日志，准备日志和搜索索引仍让一次冷读取花费 0.4–1.3 秒。
