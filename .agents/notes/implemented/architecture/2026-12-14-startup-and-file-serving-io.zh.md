# Agent Note：启动、文件服务与流式渲染少做重复工作

Status: implemented

[English](2026-12-14-startup-and-file-serving-io.md) | 中文

## 问题

桌面端启动时，Host 广播、浏览器扩展安装、更新残留检查和种子存储分片处理逐步执行，且使用同步文件调用。Host 在应答前把整个预览文件和存储副本读入内存。Chat 与 Trajectory 在每个流式 token 上重建所有助手行；记忆同步、产物搜索、profile 启动和工具 schema 在每次调用时重复相同的读取与序列化。

## 决定

相互独立的启动步骤并行执行，这些路径上的文件调用改为异步；登录 shell 的 PATH 只应用一次，在首次安装发行版或启动 Host 之前。预览文件和存储副本从磁盘流式发送：预览文件以 `206` 或 `416` 应答 `Range`，每个响应都保留 `Content-Length`，iOS 播放视频需要它。助手行的可见性增量更新；只推进流式回复的 Trajectory 更新沿用上一个快照，其请求比较通过一个类型列出全部请求字段，缺少字段时无法编译。profile 启动在每次遍历中缓存 manifest 与搜索路径，工具 schema 被冻结并缓存其 JSON，记忆同步复用预编译语句并跳过未变的行，产物搜索按批查询 Session。

## 考虑过的替代方案

**只在启动 Host 时应用登录 shell 的 PATH。** 这让探测与发行版安装重叠，但安装的构建脚本会在没有 Homebrew 等工具的情况下运行。

## 影响

spec 固定了存储副本的 `Content-Length`、首次渲染后到达的轮次上的阅读标记，以及预览文件的 Range 应答。在 `defineTool` 之后修改工具 `parameters` 的代码现在会抛出异常。
