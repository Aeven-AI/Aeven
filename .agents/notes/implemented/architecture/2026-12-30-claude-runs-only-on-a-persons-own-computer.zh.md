# Agent Note：Claude 只在用户自己的电脑上运行

Status: implemented

[English](2026-12-30-claude-runs-only-on-a-persons-own-computer.md) | 中文

## 问题

托管 bundle 在沙箱开启时为每个账户挂载 `llm-claude-code`。浏览器登录无法到达托管 Host，因此 Claude 卡片要求粘贴 `claude setup-token` 值，并由 Host 保存。Anthropic 对运行 Claude Code 的产品的条款要求用户自己登录未经修改的 CLI，并且产品不收集或保存该登录信息。

## 决策

托管 bundle 关闭 `llm-claude-code`。在网页和手机上，Claude 卡片显示提供该路由的账户桌面端名称，或打开“可在 Aeven 桌面版中使用”弹窗，与 GitHub Copilot 的卡片相同。使用 Claude 模型的对话在该桌面端运行。`install-cli-providers.sh` 不再在沙箱主机上安装 Claude CLI。

对随附的 bundle 而言，这取代了[跟随 setup token 的路由](../bug-fix/2026-12-14-hosted-claude-route-follows-setup-token.zh.md)。

## 考虑过的替代方案

**把令牌保存在账户的加密存储中**被否决：Host 仍会持有并使用它。

**从 `llm-claude-code` 中删除按账户模式**暂未决定。随附的 bundle 均未设置 `accounts: true`；该代码保留到单独删除为止。

## 影响

没有运行 Aeven 的电脑的用户无法使用 Claude 订阅。此更改之前保存的令牌仍留在托管机器上各账户的 `.aeven-cli/claude` 文件夹中，直到在那里删除。
