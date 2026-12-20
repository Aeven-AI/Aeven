# Agent Note：本地门禁跳过前序步骤已完成的工作

Status: implemented

[English](2026-12-20-local-gates-skip-repeated-work.md) | 中文

## 问题

`pnpm run typecheck` 先用 `verify-typert` 生成 Typert 约定，随后运行 Host tsdown；后者重复同一生成过程，并打包类型检查不会读取的产物。`check:ci` 为源码门禁运行一次 `build:lib:host`，又在 `build` 门禁中再运行一次。Typert 会先读取每个 Host 包的源码，再丢弃没有 Typert 导出的包；其诊断过程还会为每个包重新解析 TypeScript 标准库。`type-model.spec.ts` 与 `install-lefthook.spec.ts` 两个 spec 文件各自耗时超过 50 秒。

## 决策

`typecheck` 依次运行 `verify-typert`、Host tsc 和 Client tsc，不运行 tsdown。`ci-primary` 聚合在其 `build` 门禁上设置 `AVN_BUILD_HOST_LIB_READY=1`，`scripts/build.ts` 随即运行 `build:lib:client` 而非 `build:lib`；其他聚合仍构建两侧。`WorkspaceTypertGenerator.discover` 接受 manifest 判断函数，tsdown 插件将导出检查传入其中，因此只读取带有 Typert 或 Remote 导出的包的源码。诊断程序通过分析程序已使用的缓存共享标准库解析结果。

`type-model.spec.ts` 为只读取模型的测试仅分析一次未修改的 fixture。Lefthook 安装器用例并发运行，在限定时间窗口内操作的两个用例除外。DeepSeek mock server 在清理时关闭连接，否则客户端连接池中的 keep-alive socket 会让每次 `close()` 等待约三秒。

## 考虑过的替代方案

**仅在 `verify-typert` 之后运行 lint。** 否决：在干净工作树上，Host tsc 发射声明之前，Oxlint 会在 `apps/web/src/preview.ts` 中报告无法解析的类型。

**在安装器 spec 中复制模板仓库。** 否决：每个用例创建仓库约需 0.1 秒，其余时间由安装器自身的子进程占用。

**以 `isolate: false` 运行 spec。** 否决：许多 spec 会修改环境变量、全局对象或使用假定时器，共享的 setup 文件也会修改 Cordis 原型，文件之间会相互影响。

## 影响

`typecheck` 不再报告 Host 打包失败；`pnpm run build` 和 `check:ci` 会报告。`AVN_BUILD_HOST_LIB_READY=1` 仅在同一工作树上已完成 `build:lib:host` 后有效；除 `1` 或未设置之外的任何值都会使构建失败。

## 验证

在干净的克隆中，没有任何 tsdown 产物时，Client tsc 与全仓库 Oxlint 均通过；使用与不使用 manifest 判断时，生成的 Typert 产物逐字节一致。`scripts/run-gates.spec.ts` 覆盖哪个聚合会复用 Host 库，`tsdown-plugin.spec.ts` 覆盖不为没有 Typert 导出的包生成产物。
