# Agent Note: Check for Updates… showed nothing while Æven loaded or nobody was signed in

Status: implemented

English | [中文](2026-12-06-update-check-before-sign-in.zh.md)

## Problem

On 2026-12-06 the owner reported that the Desktop menu's **Check for Updates…** opened no popup during startup or on the sign-in screen. The popup is a `shell.overlay` entry of `@aeven/client-ui-update`, and the Web boot shows the sign-in screens before the plugin graph exists, so no page subscribed to update state. The shell holds a surface request until a page subscribes, so the request waited until someone signed in. During startup the menu only wrote "Checking for updates" on the start screen. The check itself waited for startup to finish.

## Decision

- **The sign-in screens show the same popup.** `src/client/standalone.tsx` mounts `UpdateDialog` over its own store, following the shell through the same `followDesktopShell` as the slot entry. The boot imports it on demand, only when the preload carries `avnDesktop.update`, and removes it before the plugin graph boots. Theme sheets mount when the popup first opens, as the sign-in screens' own popup mounts them.
- **A check asked for during startup runs at once.** The update coordinator is built before the menu is installed. Each state it publishes writes the popup's sentence on the start screen's line, with the bar while work is in flight and the spinner otherwise. A release step (unpacking, installing, checking the new version) keeps the line for the rest of that launch. Once the page is up, the popup opens on the check's state.
- **Clearing update residue starts with the launch** and every check awaits it, so the first check still sees clean caches. Preparing a downloaded release waits for startup, because the project manager installs one release at a time and startup may be installing one.
- **The start screen's bar is 240px wide**, about 1.5 times the width of "Checking the new version" at 14px Google Sans Flex (163px).

## Alternatives considered

**Boot plugins before authentication.** That breaks the gate's guarantee that no client entry runs without a session.

**Copy the popup into `@aeven/client-ui-auth-aeven`.** That would leave two renderings of one surface to keep in step, and the duplication gate rejects the copy.

**Load the `ui-update` bundle through the module system on the sign-in screen.** The module system is created only after the gate. Creating it earlier would mean waiting for the rendering family before the sign-in screen paints.

## Consequences

The standalone chunk (about 5.5 KB) is the shell's own lazy chunk and reuses the eagerly requested primitives chunk. A menu command sent after the sign-in popup comes off and before the slot entry subscribes reaches no listener. That window lasts only while the plugin graph boots. An open sign-in popup closes when the reader signs in.

## Verification

`tsc -b` for `ui-update`, `client-web`, and `ui-auth-aeven`; `tsc --noEmit` for `apps/desktop`; `pnpm run build:client` and the desktop build. The built `standalone-*.js` chunk is separate from the boot's entry chunk.
