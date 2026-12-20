# Agent Note: Files follow once the network is back

Status: implemented

English | [中文](2026-12-20-files-follow-once-the-network-is-back.zh.md)

## Problem

A device that came back online received messages at once and files up to a minute later. Syncthing looks up the address of another device through a discovery server, and after a failed lookup it does not ask again for a minute; a lookup made while the network was gone fails. A message that continues a project on another device waits for that device's files, so the first one after a device returned could wait that minute too.

## Decision

The [provider](../../../../packages/sync/file-sync-syncthing/README.md) follows `sync/status`. When an account's connection to the relay returns, it reads which devices of the account hold no file connection, turns global discovery off, pauses those devices, turns discovery on, and ends the pause. Turning discovery off and on forgets the failed lookups, and Syncthing dials a device whose pause ends without waiting for its next attempt. Accounts that return together share one pass, and nothing is written while every device is connected. If Syncthing refuses one of these writes, the retry that applies the whole configuration turns discovery on and ends the pauses.

## Alternatives considered

**A shorter `reconnectionIntervalS`** was rejected: it does not shorten the minute after a failed lookup, and it makes every device dial those that are switched off more often. **Writing each device's last address beside `dynamic`** was rejected: a computer that moved to another network needs the new address, which only a lookup gives. **Restarting Syncthing** was rejected: it ends the connections that work and reads every folder again.

## Consequences

Syncthing dials a device at once at most three times in two minutes; a network that drops more often falls back to its own intervals. Every returning device announces its address to the discovery server anew.
