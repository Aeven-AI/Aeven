# Agent Note: desktop package transactions run in a worker thread

Status: implemented

English | [中文](2026-12-06-desktop-package-transactions-run-in-a-worker-thread.zh.md)

## Problem

`DesktopProjectManager` ran every package transaction on the Electron main thread. An update launch and a background release preparation hashed the 1.25 GB seed, extracted 1.1 GB of store archives, copied 80 MB of tarballs, removed a whole profile tree with `rmSync`, and collected the store with synchronous directory walks and SQLite calls. Measured on the owner's Mac on 2026-12-06, the rollback profile that each activation removes held 34,301 entries (1.4 GB), the store walk took 214 ms for 25,326 objects, and hashing the 360 tarballs took 130 ms. While any of these ran, the window, menus, IPC handlers, the browser extension bridge, and the Host's proxy questions waited. Each new step had to be written to yield to the event loop, and the ones that were not froze the start screen.

## Decision

Each transaction runs in its own worker thread. `DesktopReleaseTransactions` (`apps/desktop/src/release-transactions.ts`) is the main thread's handle: `recover`, `applyRelease`, and `prepareRelease` each start `release-worker.ts` with the paths, the runtime executables, and the call as `workerData`, and the worker runs the unchanged `DesktopProjectManager`. The backend lifecycle hooks need the Host process, which the main thread owns, so the worker requests `healthCheck`, `beforeActivate`, and `afterActivate` by message and waits for the answer; `progress` is a one-way message. Errors cross in both directions as structured clones. The worker closes its port after its last message and ends on its own, so its console output is delivered.

A launch whose profile already is the seed's release starts no worker: `DesktopProjectManager.holdsRelease` reads the same few records on the main thread that `applyRelease` compares under the lock, and `recover` starts a worker only when an activation journal exists.

The worker is a thread, not a process, so `process.pid` in the package transaction lock still names the Electron process and the stale-lock check is unchanged.

The worker bundle (`lib/release-worker.js`) carries every dependency and is listed in `asarUnpack`. `DesktopReleaseTransactions` rewrites `app.asar` to `app.asar.unpacked` in its path, so the thread loads an ordinary file and resolves nothing from the archive.

The same change makes `removeOwnedDirectory` asynchronous, caps the Host stderr kept for exit errors at 64 KiB (`hostStderrTail`), makes the native-host line transport search only the new chunk for a newline, and collects unreferenced tarball integrity directories ([store collection](../bug-fix/2026-11-16-desktop-store-collection.md)).

Run on 2026-12-06 with the built worker in Electron 45.5.0 against the installed 0.3.81-alpha seed and an empty home, a first installation took 35.3 s; a 10 ms main-thread timer was never late by more than 19.1 ms.

## Alternatives considered

**Converting each synchronous call to its asynchronous form** — keeps one thread, but SHA-256 and SHA-512, tar parsing, and `node:sqlite` still run on it in slices, and every later step has to be written with the same care.

**An Electron `utilityProcess`** — isolates a crash, but the package transaction lock would name a process other than the one that holds the instance lock, the hooks would need the same message protocol, and the transaction has no Chromium dependency that needs a process.

**Running the fast path in the worker too** — one code path, but every launch would pay a worker start to learn that nothing is to install.

## Consequences

A stall in a transaction no longer shows in the window. The start screen's progress line and the three hooks are the only main-thread work of an update. The fast path takes no lock, so a launch whose profile is current no longer fails when another process holds the package transaction lock. Specs run the worker from source through `tsx/esm` (`DesktopReleaseWorkerLaunch.execArgv`); loading the unpacked worker from a packaged application is covered by no automated test and is verified on a packaged build.
