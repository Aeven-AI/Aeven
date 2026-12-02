# Agent Note: A branch switch removes deleted packages' residue

Status: implemented

English | [中文](2026-12-01-branch-switch-removes-deleted-package-residue.zh.md)

## Problem

Git keeps untracked files across a branch switch, so a package that exists on one branch leaves its `lib/` and `node_modules/` behind after a checkout of a branch without it. The next `pnpm run build` bundled that stale output and failed with a `RESOLVE_ERROR` in a package the checked-out branch does not contain. The shared checkout switches branches often, because several sessions work in it, and `pnpm run clean` fixed the break only when someone ran it by hand.

## Decision

`scripts/clean.ts --orphans` (`RepositoryCleaner.cleanOrphans`) removes only `packages/<group>/<pkg>` directories without a `package.json` that hold nothing but `node_modules`, `lib`, `.typecheck`, or `*.tsbuildinfo`. Like `clean`, it refuses all deletion when any such directory holds another file. A `post-checkout` job in `lefthook.yml` runs it on branch checkouts (git's third hook argument is `1`), and skips file checkouts and checkouts without `node_modules/.bin/tsx`, such as a new worktree.

## Alternatives considered

Running the full `pnpm run clean` after each switch would also delete live packages' build output and `.aeven-build`, which breaks a running `dev:desktop` and forces a full rebuild. Cleaning at build start would hide the residue from the build but leave it in place for typecheck and tests.

## Consequences

Switching branches leaves a buildable checkout without touching live build output. A manifest-less directory with an unknown file makes the hook print the refusal and delete nothing; the checkout itself still completes.

## Verification

`scripts/clean.spec.ts` covers orphan mode removing only a deleted package's residue while keeping live `lib/` and `.aeven-build`, and refusing when a manifest-less directory holds an unknown file.
