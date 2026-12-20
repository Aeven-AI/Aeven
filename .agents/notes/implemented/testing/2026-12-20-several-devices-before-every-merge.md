# Agent Note: Several real devices sync in a test before a merge

Status: implemented

English | [中文](2026-12-20-several-devices-before-every-merge.zh.md)

## Problem

Chats, files, Git projects and apps each travel between an account's devices in their own way. Each way had specs of its own, with the other side replaced by a fake, and nothing ran two whole Hosts against each other. Faults therefore appeared only where two parts met: a publish on one computer took the file as it was before a save on another, and a person who joined a shared project saw a conflict at once, because file sync read the new workspace before its link to the project existed. The people using the product found them.

## Decision

`pnpm run test:devices` starts real Hosts through the `avn` profiles: two desktops and Aeven Web of one account, and a second person's desktop for shared projects. Each has its own home folder, its own port and, where a scenario asks for it, its own clock. They sync through a local relay, a local Aeven API, a local site host and the Syncthing binary the desktop app ships, so the test needs no key and no network. The model is a local server that answers with the tool calls a scenario names.

A scenario acts as a person does, through the remote methods the pages call or by changing files on disk, and then waits on a condition on every device. A wait that runs out names the device, the condition and the last answer. Scenarios that switch a device off or cut its network run one after another, and every device is back on before the next one, whatever failed.

Each synced document in `scripts/account-stores.ts` has a case in `apps/cli/tests/devices/store-cases.ts`, either a scenario or, where no second device can show it, a spec with the reason. `verify-account-sync` runs in the static gates and rejects a document without one, so a feature that stores account data cannot merge untested between devices.

A fault the product still has stays in the test as a `knownFaults` entry with its cause and the text the failure shows. It passes only while the scenario fails with that text, so the fix that repairs it must also move the scenario among the others.

## Alternatives considered

- **More specs with fakes.** They stay for each part, and they cannot show what two parts decide differently.
- **Several Hosts in one process.** It would start faster, but a device could no longer be killed during a transfer, and module state would be shared between devices that have none in common.
- **A browser on every device.** The pages add minutes and their own failures. The scenarios call the methods the pages call; `test:web` covers the pages.
- **Skipping scenarios that fail on a known fault.** A skipped scenario is forgotten, and nobody learns that its fault is gone.

## Consequences

The test needs a built tree and Syncthing, and fails with the reason when either is missing. Its run starts up to a dozen Hosts, so it is a command and a job of its own rather than part of `test`. It does not cover connections between devices on one local network, devices on different versions, Windows, or the sandbox of the hosted Host.
