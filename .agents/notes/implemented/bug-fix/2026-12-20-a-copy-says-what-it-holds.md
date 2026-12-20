# Agent Note: A copy says what it holds

Status: implemented

English | [中文](2026-12-20-a-copy-says-what-it-holds.zh.md)

## Problem

Uncommitted work in a Git project could stay on the device it was made on until somebody sent another message. Two faults in [workspace-git-sync](../../../../packages/workspace/workspace-git-sync/README.md) led there. A turn listed the other devices' checkpoints once, and went on waiting for a checkpoint its device had meanwhile replaced, which never arrives. And a device that found another device's checkpoint to be an earlier state of its own recorded that it holds that work, but its published checkpoint did not say so. The other device then took the two for separate changes, which only a turn combines, and left its files as they were.

## Decision

Bringing in a device's checkpoint follows the one it published last: a wait ends when the checkpoint is replaced and goes on with the newer one, within the same limit. A transfer folder that already holds the next checkpoint does not count as the one waited for, since the two may name different commits. A copy whose published checkpoint turns out to hold another device's work adds that work to the checkpoint's `seen` at once.

## Alternatives considered

**A shorter wait** was rejected: it gives up on checkpoints that are still arriving. **Letting a reader combine separate changes** was rejected: a person's uncommitted changes would then change without a turn. **Publishing a new checkpoint** instead of its `seen` alone was rejected: the files are the same, and every device would fetch them again.

## Consequences

A device that publishes again and again keeps another one waiting no longer than `handoffWaitMs`. Adding to `seen` changes the account's document, not the transfer folder.
