# Agent Note: The phone app asks before AI uses a reader's data

Status: implemented

English | [中文](2026-12-30-phone-app-asks-before-ai-uses-data.zh.md)

## Problem

Apple's review guideline 5.1.2 asks an app to say where personal data goes and to get permission inside the app before it is shared. The phone app went from sign-in straight into a conversation. The generated iOS project also carried a fixed version, no build number, and no declaration of the data the app collects.

## Decision

`mobile/src/boot.ts` shows `mountAiConsentScreen` of [`ui-auth-aeven`](../../../../packages/client/ui-auth-aeven/README.md) after sign-in, before the application starts, until the reader agrees. It says that Æven's models answer on servers Æven manages, that a connected API key or subscription sends data to that provider, and that the agreement can be withdrawn. The reader agrees or signs out.

The agreement is kept per account on the device, with the number of the wording it was given for. A changed wording raises the number and asks again. Withdrawing it, in Settings under Account, reloads the app into the screen.

The screen uses the sign-in screens' frame, title, button and footer. The app's own cascade does not read `:has()`, so the screens that offer a choice name their style with the class `choice`.

`mobile/app.config.ts` takes the version from `apps/cli/package.json`, the build number from `AEVEN_MOBILE_BUILD`, and declares the collected data types in the privacy manifest: all linked to the account, none for tracking.

## Alternatives considered

**A build switch that leaves the screen out** was rejected: the screen belongs to the app, and a switch would let a release ship without it.

**Asking only when a provider is connected** was rejected: the reader would not learn how Æven itself uses their data before sending the first message.

## Consequences

The text is a promise. A build with this screen may be distributed only while every Æven model, dictation, images and videos included, runs on servers Æven manages with no other AI company behind it, and the privacy policy says the same. The web client shows no such screen. An agreement does not travel to another device, which asks again.
