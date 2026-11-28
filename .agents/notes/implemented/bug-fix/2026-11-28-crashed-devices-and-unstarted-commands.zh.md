# Agent Note：重启的设备释放其会话，未开始的命令得以保留

Status: implemented

[English](2026-11-28-crashed-devices-and-unstarted-commands.md) | 中文

## 问题

[多设备输入](2026-11-28-multi-device-input-is-not-lost.zh.md)遗留了三种情况：

- 崩溃的 Host 即使已经重启，其回合的中继租约也要等到过期。
- 转发的命令在运行之前就离开账户收件箱，因此在其会话加载期间退出会丢失它。
- 为窗口尚未打开的会话上报的“编辑未生效”被丢弃。

## 决定

会话镜像在启动时释放自己仍发布着实时状态的每个会话的租约——正常停止本会清除这些状态。转发的命令保持排队并标记为已被领取，直到执行它的 Consumer 调用 `SessionHandoffInput.started`；在此之前的失败会重试，在此之后没有任何设备再应用它。客户端的会话管理器保留尚未打开会话的“编辑未生效”，并在打开时显示。

## 考虑过的替代方案

- **为每条命令记录请求 id 并跳过已记录的。** 否决：为覆盖同一时间窗口需要改动命令事件和两个 SDK，而且仍无法判断被中断的命令是否已产生影响。
- **缩短运行者租约。** 否决原因同前：短暂断网就会交出正在运行的回合。

## 后果

崩溃后重启的设备在重新上线时立即释放其会话；一直停机或断网的设备仍持有会话直到租约过期。运行中被中断的命令仍不会再次运行。在打开该会话之前关闭窗口，“编辑未生效”提示会丢失。`@aeven/session-sync` 的 `tests/session-sync.spec.ts`、`@aeven/session-controller` 的 `manager.client.spec.ts` 与 `commands-handoff.host.spec.ts`、`@aeven/desktop-host` 的 `host-commands.spec.ts` 覆盖这些行为。
