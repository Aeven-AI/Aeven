# Agent Note：同步对话的附件会到达每一台读取它们的设备

Status: implemented

[English](2026-12-07-synced-attachments-fetch-on-every-host.md) | 中文

## Problem

2026-12-07，一个在桌面端继续的同步对话每一轮都以 `Attachment object is missing.` 失败。2026-12-02 在 Aeven Cloud 上运行的一轮生成了一个 PDF 和一张页面预览；桌面端持有日志，却没有这些对象。每次模型请求都会把日志中的文件投影为其存储的文本（`ctx.llm` 读取 `attachments.readFileText`），该读取在 15 ms 内失败，对话无法再进行下一轮。这些对象就在账户的中继上：同一账户的另一台桌面设备当天早上下载了全部四个对象。

`attachment-local` 在读取找不到对象时触发 `attachment/missing`，但唯一的监听器位于 `@aeven/hosted-app`，是 2026-11-06 为托管视频加入的。桌面 Host 从不在读取时取回缺失的对象；它依赖导入过程下载每个被引用的对象，而这次下载并不持久：索引在事件到达之后才列出的对象会在内存集合中等待，重启会丢弃这个集合；事件追加之后失败的下载不会再次尝试，而且它的失败会中止同一批其他对象的下载。在发布端，失败的上传只有在后来的批次再次引用同一对象时才会重试。

其他读取方也有同样的缺口：模型会收到附加文件原件的路径，但原件从不被取回；Created 缩略图和搜索文本按宿主路径读取存储副本，而搜索会为尚未到达本设备的副本保留空文本，使其内容永远无法被搜索到；`readFetchedAttachment` 在未指明账户时会搜索 Host 上的每个同步账户。

## Decision

拥有 `fetchAttachment` 的提供方 `@aeven/session-sync` 在每个挂载它的 Host 上监听 `attachment/missing`。它从运行中轮次所属账户（`ctx.agents.currentInitiator()`）的同步中取回对象，否则从已登录账户（`ctx.identityUsers.actingUser()`）的同步中取回；两者都没有指明账户或取回失败时交给下一个监听器。`fetchAttachment` 必须指明账户，因此任何读取都不会搜索 Host 上的每个账户。`@aeven/hosted-app` 中的监听器和 `readFetchedAttachment` 包装被移除：页面路由、影片和轮次都通过存储到达同一个监听器。

没有任何设备发布过的附件会在账户 `sessions/index` 文档的 `attachmentRequests` 映射中请求。持有该对象且存储着引用它的该账户对话或等待中收件箱输入的设备，会在请求到达时或下次启动时发布它并移除请求；引用检查使 Host 的共享存储不会把其他账户的对象发布出去。没有设备应答的请求在最后一次请求它的读取之后 `attachmentRequestTtlMs`（默认 30 天）被丢弃。一次下载失败不再中止导入中的其他下载。

`AttachmentStore.retrieveObject` 让存储持有一个对象而不读取它。模型请求对每个给出原件路径的附加文件启动它且不等待，因此轮次中稍后按路径打开文件的工具能找到文件；`/api/attachment-file`、Created 缩略图和搜索文本也使用它。搜索把在副本仍在到达时建立索引的会话记为不完整，因此下一轮会重新为它建立索引。

## Alternatives considered

**在设备接管对话时预取所有被引用的对象**：仍然会漏掉轮次之外的读取所需的对象，并且与读取时的取回重复。

**持久化等待中的附件集合**：修复了漏下载的一个原因，但修复不了下载失败或上传失败。

**用定时器重试失败的上传**：重启会丢失定时器，也覆盖不了从未开始上传的对象；同步索引中的请求在两台设备重启后都依然存在。

**在模型请求中用一条说明替换无法读取的附件**：能让轮次继续运行，但请求将依赖会话日志没有记录的存储状态。

## Consequences

轮次中的读取会为尚无设备发布的对象最多等待 `attachmentWaitMs`（默认 30 秒），而不是立即失败。代表其他账户或未指明账户的读取仍然立即以 `ATTACHMENT_NOT_FOUND` 失败，不会等待。应答请求会读取该账户的已存储日志直到找到引用，只有当对象仅存在于一台设备上时才需要付出这个代价。旧版本的设备既不请求也不应答；只有这类设备持有的对象在其更新后才会到达。规范测试：`tests/loader-composition.spec.ts`（两个由 Loader 组合的 Host，分别通过轮次、另一个账户的轮次和页面读取），`tests/session-sync.spec.ts` 中的请求、重启、引用、过期和部分导入测试，`attachment-local` 中的 `retrieveObject`，`@aeven/llm` 中请求对原件的取回，以及 `@aeven/host-artifacts` 中的存储副本搜索。
