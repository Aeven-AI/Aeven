# Agent Note: The mic shows its model getting ready in a dialog

Status: implemented

English | [中文](2026-12-25-the-mic-shows-its-model-getting-ready-in-a-dialog.zh.md)

## Problem

A tap on the composer's microphone while the dictation model still had to download started the download and opened Settings on the Voice section to show its progress. The person asked to dictate and was taken out of the conversation to a settings screen; on the phone that read as the microphone opening Settings by mistake.

## Decision

`VoiceInput` keeps the person at the composer: the tap starts the download as before and opens a `Modal` titled with the recognizer's name. It holds the `SettingsMeter` the Voice section shows, with the same label and percentage, or the status sentence when the download failed, was cancelled, or the Host is unreachable. The dialog closes when the model is ready. A turned-off voice input still opens Settings, because its switch is there.

## Alternatives considered

- **Start recording when the download ends.** Rejected: a download can take minutes, and a microphone that opens by itself later is a surprise.
- **A new loader design at the mic button.** Rejected: the Settings row's meter already says this, and one loader keeps both places alike.

## Consequences

Web, desktop and the phone app share the component and change together. Cancelling a download stays in Settings, on the recognizer's switch.
