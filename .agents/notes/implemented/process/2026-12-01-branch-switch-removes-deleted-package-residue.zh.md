# Agent Note：切换分支时移除已删除包的残留

Status: implemented

[English](2026-12-01-branch-switch-removes-deleted-package-residue.md) | 中文

## 问题

Git 在切换分支时保留未跟踪的文件，因此在一个分支上存在的包，在检出不含它的分支之后，会留下它的 `lib/` 和 `node_modules/`。下一次 `pnpm run build` 打包了这些过期输出，并在检出分支并不包含的包中以 `RESOLVE_ERROR` 失败。共享检出经常切换分支，因为有多个会话在其中工作，而 `pnpm run clean` 只有在有人手动运行时才能修复这个问题。

## 决策

`scripts/clean.ts --orphans`（`RepositoryCleaner.cleanOrphans`）只移除没有 `package.json`、且只包含 `node_modules`、`lib`、`.typecheck` 或 `*.tsbuildinfo` 的 `packages/<group>/<pkg>` 目录。与 `clean` 一样，只要任何这样的目录包含其他文件，它就拒绝所有删除。`lefthook.yml` 中的 `post-checkout` 任务在分支检出时运行它（git 的第三个钩子参数为 `1`），并跳过文件检出以及没有 `node_modules/.bin/tsx` 的检出，例如新的 worktree。

## 考虑过的替代方案

每次切换后运行完整的 `pnpm run clean`，也会删除仍存在的包的构建输出和 `.aeven-build`，这会破坏正在运行的 `dev:desktop` 并迫使完整重新构建。在构建开始时清理，会让构建看不到残留，但残留仍留给类型检查和测试。

## 后果

切换分支后检出仍可构建，且不触碰仍存在的包的构建输出。一个没有清单却含有未知文件的目录会让钩子打印拒绝信息且不删除任何东西；检出本身仍然完成。

## 验证

`scripts/clean.spec.ts` 覆盖了孤儿模式只移除已删除包的残留、同时保留仍存在的 `lib/` 和 `.aeven-build`，以及当没有清单的目录含有未知文件时拒绝删除。
