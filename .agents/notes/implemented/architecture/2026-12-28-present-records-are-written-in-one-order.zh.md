# Agent Note：设备对其所持文件的记录按同一顺序写入

Status: implemented

[English](2026-12-28-present-records-are-written-in-one-order.md) | 中文

## 问题

2026-12-28，只要某个共享项目的一台桌面端与托管 Host 同时运行，托管 Host 的主线程就一直处于 98%。`artifact-previews` 按扫描列出文件的顺序写入每台设备的 `present/<设备>.json`，而共享项目的文件是按扫描所代表的成员的顺序列出的。同一批文件换一种顺序就会重写该记录。文件同步把它带到另一台设备，后者的 `artifact-previews/present` 监听器再次扫描项目的每个成员，并随之重写自己的记录。两台设备每 30 秒互相应答一次，没有尽头；停掉桌面端后 40 秒内 Host 降到 1%。

## 决定

`publishPresent` 在把记录与上次写入的记录比较之前，先按 Session id、再按路径（UTF-16 码元顺序）对记录中的文件排序。同一批文件在每台设备上、对每个成员都得到同一份记录，因此没有新发现的扫描不写入任何内容，其他设备也不会扫描。

## 考虑过的替代方案

- 在读取方把记录作为集合比较：每个读取方都要解析每份到达的记录，而写入方仍会重写文件并由文件同步传送。
- 在由其他设备的记录引发的扫描之间加入停顿：这种往复会以更慢的节奏继续。

## 影响

设备在此改动后的第一次扫描会按新顺序重写一次自己的记录，其他每台设备为此扫描一次。`route.spec.ts` 的 “leaves its record alone when a later scan lists the same files in another order” 在未排序的写入方上失败。
