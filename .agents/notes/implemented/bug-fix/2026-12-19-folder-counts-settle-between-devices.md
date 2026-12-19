# Agent Note: Two devices settle on a folder's count

Status: implemented

English | [中文](2026-12-19-folder-counts-settle-between-devices.zh.md)

## Problem

Each device that holds a workspace folder completely records the folder's size and file count in the account's `file-sync/folders` document. Two devices can count one folder differently while both are idle, as before either has the other's file list. Each then answered the other's record with its own, about eight times a second and without end. The Host on Aeven Web stored more than 10,000 updates of the document in twenty minutes, three times in two days.

## Decision

A device keeps the count it last recorded, or found recorded, for each folder. It records a count again only when its own count changes, never because another device recorded a different one.

## Alternatives considered

- **Let one device own the count:** the owner may be off for weeks while the folder changes elsewhere.
- **Wait longer between records:** the two devices would still never settle.

## Consequences

While two devices disagree, the document holds the count recorded last. It only budgets a download and shows progress, and the next change of either count replaces it.
