# Agent Note: A workspace file's bytes can be sent to the Host

Status: implemented

English | [中文](2026-12-24-workspace-file-upload.zh.md)

## Problem

A client could read any workspace file through `/api/workspace-file` but could only write text, through `workspaceFiles.write`. The phone app keeps a copy of a workspace in its own folder and has to send changed files back, pictures and other non-text files included.

## Decision

- **`POST /api/workspace-file` takes the request body as the file.** It shares the path of the read route, so one registration answers `GET`, `HEAD` and `POST`. `PUT` was not used: the connection routes only `GET`, `HEAD`, `POST` and `DELETE`.
- **It writes under the rule of an editor save.** The folder must exist, the Session's file policy must allow writing, and the path must stay inside the workspace. A file already there is replaced after its bytes are kept as an earlier version.
- **It checks no version.** The sender compares both sides before it sends, and the kept earlier version covers a change that arrives in between.
- **`maxUploadBytes` limits one body**, 64 MiB by default, because the route holds the body in memory.

## Alternatives considered

- **A `workspaceFiles` Remote method taking the bytes as text.** A Remote call carries JSON, so every file would travel as base64, a third larger, and be decoded in memory twice.
- **Making the phone a file-sync device.** A phone runs no background program on iOS, and on Android it costs memory and battery the whole day; the owner declined it.

## Consequences

- The Host holds one upload in memory, so `maxUploadBytes` also bounds what a phone can send; larger files stay where they are.
- A client that sends a file replaces the Host's whatever its version. A client that needs the check compares first, as the phone's mirror does.

## Sync

The route writes a workspace file as any other write does, so file sync carries it to the account's other devices and `workspace-files/changed` tells open pages. It adds no stored data of its own.
