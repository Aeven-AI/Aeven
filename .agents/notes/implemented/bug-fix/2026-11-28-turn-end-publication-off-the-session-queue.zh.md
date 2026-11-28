# Agent Note：已结束轮次的账户发布不再占用会话队列

状态：implemented

[English](2026-11-28-turn-end-publication-off-the-session-queue.md) | 中文

## 问题

在上一条回复之后 30 到 60 秒发送的消息，要等最多一分钟它的轮次才开始。在托管 Host 上，其中一条这样的消息的 `POST /api/session/prompt` 请求一直没有得到回答，直到浏览器放弃（nginx 状态 499），而它的重试立刻被接受。

挂在运行中的 Host 的 `SessionMirror` 上的计时器显示了原因。一轮结束时，`holdRunner(sessionId, false)` 发布该会话，然后等待 `sync.synchronize(owner)`，全部在会话的串行队列（`own`）内进行。`synchronize` 等待账户的整个发件箱和中继积压，在同时同步记忆的账户上，每轮之后这要花 52 到 57 秒。提示通过 `claim` 取得会话。本设备的租约仍被持有时，`claim` 不经过队列直接返回；vault 发布期间租约无法续期（`exclusive sync work needs the account connected to the relay`），所以它在 `runnerLease.ttlMs`（30 秒）后失效。从那时起到发布结束，`claim` 排在它后面：记录到两条提示分别等待了 22.8 秒和 6.6 秒，而一次中继往返本身只花了 15 毫秒。

## 决定

`holdRunner(sessionId, false)` 分三部分运行。会话自身的发布和最终的释放（交还租约、清除运行标记、确认用的 fold）各自占用会话的队列。两者之间的账户级 `synchronize` 在队列之外运行。每次释放都有标识，本设备对该会话的 `claim` 或在此开始的轮次会取代它：挂起的释放随后不交还任何东西。因此在发布期间到达的 claim 立刻取得会话，它的轮次在本设备运行。

## 考虑过的替代方案

- **缩短中继请求超时或限制租约往返时间。** 否决：往返只花了 15 毫秒，卡住期间没有中继请求超时。等待的是队列，不是中继。
- **在轮次结束时跳过 `synchronize`。** 否决：接下来取得会话的另一台设备需要中继上有完整的历史，然后租约才能释放。
- **只要本设备持有 claim 就让 `claim` 跳过队列。** 否决：这样 claim 也会在同一会话的 fold 或导入中途运行，而队列正是为防止这一点而存在。

## 影响

同一设备上下一轮的输入不再等待账户的发布。在 vault 发布期间开始的轮次，在 vault 重新在线之前没有续期的中继租约，之后由 claim 的租约持有者续期；与另一台设备的冲突由 fold 解决，和中继不可达时一样。`holdRunner(sessionId, false)` 返回的 promise 仍然在整个释放完成后才结束。`tests/session-sync.spec.ts` 覆盖租约失效后在发布挂起期间的 claim；在之前的代码上它会等待。
