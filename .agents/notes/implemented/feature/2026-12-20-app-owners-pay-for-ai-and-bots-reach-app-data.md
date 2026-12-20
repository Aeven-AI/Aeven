# Agent Note: App owners pay for AI, and timers and bots reach the app's data

Status: implemented

English | [中文](2026-12-20-app-owners-pay-for-ai-and-bots-reach-app-data.zh.md)

## Problem

The people who use an app had to allow and pay for its AI from a plan of their own, which a hairdresser's clients do not have. An app could not make pictures, remind clients by itself, take payments without new code each time, or let a bot of its owner read its client list. With client data in apps, what a stranger, another client or a previous owner can reach decides whether an app may be published at all.

## Decision

- **The app's owner pays for AI, whoever asks.** People only sign in. Because strangers then spend somebody else's credit, the server limits it: 100 questions and 10 pictures a day for each person, and 1,000 questions and 50 pictures for the whole app, which `app_database` action `ai_limits` changes.
- **`makePicture` makes pictures,** such as a client's photo with another haircut. The app asks for one and fetches it when it is done, since making it outlasts a request, and nothing keeps it.
- **A server function can run at set times.** The server starts it at least five minutes apart and says so in a header no caller can send; `isTimer` reads it.
- **A bot reaches the app by its database key.** `app_database` takes the key where a conversation lacks the folder. The key is public and opens nothing: the API answers only for a database of the conversation's owner, or of a shared project they are in, so no client gets in with it.
- **Payments, purchases inside a phone app and booking in words are tested functions the skill copies,** with the tables and policies each needs. Every function decides first who may go on, through `functions/server.ts`.
- **Credentials never reach a page.** The API refuses SQL after which pages could read a column such as `password` or `api_key`; a publish, a share and `deploy_function` refuse files that hold a secret key. `app_database` answers `openToEveryone` with what everyone can reach after each change of access.
- **An app's rules follow its owner.** A copy's structure names a placeholder that becomes whoever sets it up, and a transfer rewrites the policies and functions that named the previous owner before it changes hands.
- **Building an app and running it are separate rights.** Members of a shared project work on the app as its owner, while its policies and `isOwner` know the owner alone; `enable` and `status` name that owner whoever asks. Colleagues get into the owner's screens through a `staff` table the owner writes.
- **WhatsApp goes through the number the owner linked to Æven.** A bot of the owner sends the reminders, and an incoming message wakes a bot that answers it, both with the WhatsApp connector, so an app holds no WhatsApp account, key or messages. Reminders go only to clients who ticked the box, and a number that says stop gets none.
- **A bot that anybody can wake by writing can do little.** It reads and answers that one chat, knows nothing of the owner's memories, and reaches the app only through database functions that take the number Æven fills in.
- **What people buy inside a phone app goes through Apple and Google,** as both require for digital goods. `functions/store.ts` checks the store's signed answer before the app's database grants anything.
- **The conversation installs and launches a phone app,** through the tool `phone_app`, which starts the same builds and opens the same windows as the buttons. The steps only a person may take stay with them.
- **Every phone app gets its own icon when it is made.** The model draws one and `scripts/app-icon.mjs` makes it fit for both stores; every build makes the other sizes and Android's layers from it, and `phone_app` builds no app without one.

## Alternatives considered

- **Keeping the signed-in person as the payer.** The clients of a business have no reason to own a plan with Æven, and an app that stops at the first question has no use.
- **Opening the client list to bots through a server function with a key.** Each app would hold one more secret to leak, while the owner's own account already proves who asks.
- **A WhatsApp business account for each app.** The owner would register with Meta and keep its keys in the app, while Æven already sends from the number they linked. That number can be blocked for many unasked messages, so the guide names at most fifteen clients a day, each with their consent.
- **Only warning about credentials.** A key in a published file is public from the first visitor on, and the person who publishes may not read code.

## Consequences

- An app stops answering when its owner's credit is used up; `AIError` says `no-credit` and the app says it does not work right now.
- `openToEveryone` and the credential checks find known mistakes by name and form. They do not prove that an app is safe, and the guide says so.
- Live updates still tell anyone that a named table changed, without the row.
- WhatsApp bots run where the number is linked, so that computer has to be awake.
- No real Stripe, App Store or Google Play account has run the payment functions yet. Purchases work in a version from TestFlight or a store, not in the preview or the cloud's Android file.
- `servers/node` is deployed before a Host that ships this guide: an older server passes on a caller's timer header.
