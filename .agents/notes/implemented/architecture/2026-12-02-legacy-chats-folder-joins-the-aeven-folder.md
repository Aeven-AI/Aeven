# Agent Note: The former chats folder joins the Aeven folder

Status: implemented

English | [中文](2026-12-02-legacy-chats-folder-joins-the-aeven-folder.zh.md)

## Problem

Before chats without a workspace worked in the Aeven folder's `chats/`, the desktop gave them `~/.aeven/chats`. File sync carries only the Aeven folder, so files those chats made, such as `/Users/Mac/.aeven/chats/pls-website/index.html`, existed on that desktop alone, and Aeven Web answered 404 for them. On 2026-12-02 one account's folder held 39 entries and about 4 GB, named by 65 of its chats.

## Decision

`@aeven/aeven-folder-sync` takes `legacyChats`, set by the desktop composition to `avnHomePath('chats')`. Once per device, in the background two minutes after the account's folder is first shared, it copies the folder's entries into the Aeven folder's `chats/`, one at a time, never replacing a file and leaving out tooling folders. A marker file in the former folder makes the copy run once. The originals stay. The device publishes the folder's path with its Aeven folder's, and every device maps a path into it to the same place in its own `chats/`, so a log's old path resolves on Aeven Web while the desktop is off.

A Mac can hold several accounts' chats, and one account's files must not reach another's devices, so only the top-level entries the account's own Sessions name by a path inside them are copied, and an entry a Session of another account also names is not. Refusing the whole folder when another account's chat merely names it copied nothing on a Mac where other accounts' chats had used it as their working directory.

## Alternatives considered

**Sharing the former folder as a folder of its own.** It avoids a copy, but the folder is the device's, not one account's, so it could carry one account's files to another's devices.

**Moving instead of copying.** It saves disk, but the desktop's own sessions and tools still name the old paths, and a failed move loses files.

## Consequences

- The account's devices and the file cloud receive the former folder's contents once, which on a large folder takes a while and uses that much storage on each.
- An entry another account's chat names, and one no chat of the account names by its path, such as a file written by a relative name, stays reachable only on its device.
