# Agent Note: Local gates skip work an earlier step already did

Status: implemented

English | [中文](2026-12-20-local-gates-skip-repeated-work.zh.md)

## Problem

`pnpm run typecheck` generated the Typert contracts with `verify-typert` and then ran Host tsdown, which repeats that generation and bundles output no type check reads. `check:ci` ran `build:lib:host` for its source gates and again inside its `build` gate. The Typert pass read the sources of every Host package before discarding those without a Typert export, and its diagnostic pass parsed TypeScript's standard library again for every package. Two spec files, `type-model.spec.ts` and `install-lefthook.spec.ts`, each took over 50 seconds.

## Decision

`typecheck` runs `verify-typert`, Host tsc, and Client tsc, without tsdown. The `ci-primary` aggregate sets `AVN_BUILD_HOST_LIB_READY=1` on its `build` gate, and `scripts/build.ts` then runs `build:lib:client` instead of `build:lib`; every other aggregate builds both faces. `WorkspaceTypertGenerator.discover` takes a manifest test, and the tsdown plugin passes its export check there, so only packages with a Typert or Remote export have their sources read. Diagnostic programs share standard-library parses through the cache the analysis programs already use.

`type-model.spec.ts` analyzes the unmodified fixture once for the tests that only read its model. The Lefthook installer cases run concurrently, except the two that act inside a timed window. The DeepSeek mock server closes its connections on teardown, because the client's pooled keep-alive sockets otherwise hold each `close()` for about three seconds.

## Alternatives considered

**Running lint after `verify-typert` alone.** Rejected: on a clean tree Oxlint reports unresolved types in `apps/web/src/preview.ts` until Host tsc has emitted declarations.

**Copying a template repository in the installer spec.** Rejected: creating the repository takes about 0.1 seconds per case; the installer's own child processes take the rest.

**Running specs with `isolate: false`.** Rejected: many specs change environment variables, globals, or fake timers, and the shared setup file patches a Cordis prototype, so files would affect each other.

## Consequences

`typecheck` no longer reports a Host bundling failure; `pnpm run build` and `check:ci` do. `AVN_BUILD_HOST_LIB_READY=1` is valid only after `build:lib:host` has completed on the same tree; any value other than `1` or unset fails the build.

## Verification

On a clean clone, Client tsc and repository-wide Oxlint pass with no tsdown output present, and the generated Typert artifacts are byte-identical with and without the manifest test. `scripts/run-gates.spec.ts` covers which aggregate reuses the Host libraries, and `tsdown-plugin.spec.ts` covers that a package without a Typert export is not generated.
