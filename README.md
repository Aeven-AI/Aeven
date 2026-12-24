# Æven

English | [中文](README.zh.md)

**Your AI, on every device you own — with your memory, your conversations, and your files.**

Æven is an open, model-independent AI agent that works where you work: on your computer, on the web, and in your own browser. It reads and writes your files, uses your apps, remembers what matters, and keeps all of it in step across your devices. Protect your account with a passkey and your synced conversations, memory, and settings are **end-to-end encrypted**: the key stays with your devices.

[**Download**](https://github.com/Aeven-AI/Aeven/releases) · [**Microsoft Store**](https://apps.microsoft.com/detail/9p7q0bfg2z9b) · [**Use it on the web**](https://chat.aeven.io) · [Help center](https://helpcenter.aeven.io/) · [Browser extension](https://chromewebstore.google.com/detail/aeven/cpgmlafibkmklfnpjpjbdgoegpljfofa) · [Discord](https://discord.gg/6fmTDy6hYV) · [Developers](#open-by-design)

## 🌐 [**Open Æven in your browser → chat.aeven.io**](https://chat.aeven.io)

Nothing to install. Works on your phone too. Keep the desktop app open and the web runs on your own computer.

![The Æven app home screen: the Æven wordmark with the composer below it, ready for a task](.github/assets/aeven-home.png)

> ⚠️ **Æven is in developer preview.** Features and data formats can change. Read the [safety notice](SAFETY.md) before giving it access to your files, accounts, or computer.

## Table of Contents

- [Why Æven](#why-æven)
- [Your data on every device: how sync works](#how-sync-works)
- [End-to-end encryption](#end-to-end-encryption)
- [What you can do with it](#what-you-can-do)
- [Memory that stays yours](#memory)
- [Connect your world](#connect-your-world)
- [Run](#run)
- [Open by design](#open-by-design)
- [Contributing](#contributing)
- [Community and support](#community-and-support)
- [License](#license)

-----

<a id="why-æven"></a>
## Why Æven

| | |
| --- | --- |
| 💾 **Your data, local on every device** | Install Æven on another device, sign in, and your conversations, memory, and settings are copied onto it. Sync keeps every copy in step. |
| 🖥️ **The web, on your own computer** | Type at chat.aeven.io from any browser and it runs on your computer, with your files and apps. |
| 🌍 **Almost Everywhere** | Start on your laptop, continue on your phone. A message typed on the web can run on your desktop, with its files and apps. |
| 🔐 **End-to-end encryption (opt-in)** | Protect your account with a passkey and the key stays on your devices. Æven's servers store what they cannot read. |
| 🧠 **Long-term memory** | It remembers your projects, preferences, and ways of working across conversations, and you can read, correct, and delete all of it. |
| 🔄 **Any model** | Use the included Æven models, your own API key, or your own endpoint. Change the model and keep your history, memory, and connections. A Claude Pro or Max subscription works only in the desktop app on your own computer, not in the hosted version at chat.aeven.io. |
| 🎙️ **Voice and meetings** | Dictate, have answers read aloud, and transcribe meetings with speaker labels, with no bot in the call. |
| 🛠️ **Real work** | In-app browser and browser extension, computer use, terminal and files, documents, slides, Motion films, images, bots, and connected apps. |
| 🧩 **Open and extensible** | Apache-2.0. Everything is a plugin, down to the agent loop itself. |

-----

<a id="how-sync-works"></a>
## Your data on every device: how sync works

Sync is at the heart of Æven. Your data is not just shown from a server: **each device you install Æven on holds its own local copy**. That is what the **Æ** in Æven stands for: **Almost Everywhere**.

### The web can run on your own computer

Keep the desktop app open and signed in, then type at [chat.aeven.io](https://chat.aeven.io) from any browser, your phone included. **The conversation runs on your computer**, not on a server: your folders, your apps, computer use, and the browser beside the conversation. There is nothing to set up. With more than one desktop, choose which one under **Options → Choose desktop**. If no desktop is on, Æven answers in a sandbox in Æven Cloud, so you are never left waiting. [How this works](https://helpcenter.aeven.io/docs/using/desktop-from-web)

You can also serve the web interface from your own machine, without chat.aeven.io: see [Run from source](#run-from-source).

### Install on a new device, and your data comes with you

1. Install Æven on the new device and sign in. If your account is passkey protected, unlock it with your passkey.
2. Your memory, conversations, settings, and personalization are copied onto the device. The conversation list arrives first; each conversation's history follows in the background, or at once when you open it.
3. The files Æven made for you arrive, and your folder workspaces can be brought over while a device that holds them is online.

From then on what has arrived is on the device's own disk, so you can read it without a connection, and changes made offline are synced when you reconnect. API keys and connector tokens stay on the device where you entered them, so connect those again on the new one.

### How changes travel

```mermaid
flowchart LR
    laptop["💻 Æven Desktop"]
    desktop["🖥️ Æven Desktop"]
    web["📱 chat.aeven.io"]
    relay[("🔐 Æven relay")]
    cloud["☁️ Æven Cloud"]

    laptop <-->|🔐| relay
    desktop <-->|🔐| relay
    cloud <-->|🔐| relay
    laptop <-.->|LAN · Tailscale| desktop
    web --> cloud
```

Your computers run Æven Desktop; any browser reaches Æven Cloud at chat.aeven.io. All of them exchange encrypted changes through the Æven relay, and computers on the same network also talk directly.

**Changes travel encrypted.** Each device encrypts a change before it leaves. The relay stores the encrypted change and forwards it. While devices are online they usually catch up within a second; a device that was offline catches up when it returns.

**Devices talk directly when they can.** On the same local network or tailnet, devices authenticate each other with your account key and exchange changes without going through the relay, so a conversation keeps streaming even when the relay is unreachable.

**A conversation runs where its work is.** The files a conversation made and the jobs it started live on one machine, so it keeps running there. Type from any other device and your message is passed to that machine; the answer appears everywhere as it is written. You can move a conversation to another device whenever no answer is in progress.

**Several devices at once.** Nothing is locked. A message sent while another device is answering is queued and shown as waiting on your devices. If a device was answering while disconnected and the others moved on, its messages are asked again on the shared history.

### What syncs, and how

| Data | How it travels |
| --- | --- |
| Conversations | Through the relay, and directly between devices on the same network |
| Memory | Through the relay, row by row |
| Settings and personalization | Through the relay, merged field by field |
| Files Æven makes for you | File sync between your devices, with an encrypted file cloud copy |
| Your folder workspaces | Device to device, from the desktop app |
| Your Git repositories | Through Git; ignored environment files such as `.env` travel in the encrypted account sync |
| **API keys and connector tokens** | **They do not sync. They stay on the device.** |

The details are in the [account sync documentation](packages/sync/README.md).

-----

<a id="end-to-end-encryption"></a>
## End-to-end encryption

Account sync — conversations, memory, settings, and personalization — is encrypted on your device with **AES-256-GCM** before it leaves. Files travel separately, over the encrypted connections of [Syncthing](https://syncthing.net/). Who holds the account key is your choice.

| | Standard (default) | Passkey protected |
| --- | --- | --- |
| Who holds the account key | Æven creates it and keeps it wrapped | Your devices; Æven keeps only copies wrapped under your passkey |
| Can Æven's relay read your synced data? | It holds the key, so technically yes | **No** |
| Setting up a new device | Sign in | Sign in and unlock with your passkey |
| If you lose every device **and** every passkey | Sign in again | Use your **recovery key**. Without one, **the data is gone and nobody can recover it.** |

**Turn it on** in **Settings → Account**, under **Account security**, with **Protect with a passkey**, then save a recovery key: a code you keep in a password manager or on paper. You need a passkey provider that supports the WebAuthn PRF extension; without it your account stays in standard mode and the app tells you.

Each document is encrypted under its own key, and its name is hidden from the relay. The design is in the [account sync documentation](packages/sync/README.md).

### What this does not cover

Being precise matters more than sounding good:

- **Data on your own devices is not encrypted by Æven.** Use your operating system's disk encryption.
- **Using Æven on the web means a server works for you.** When you unlock a protected account at chat.aeven.io, the Æven Cloud host holds your key so it can show and answer your conversations.
- **Models see what you send them.** A task's content goes to the model provider that answers it.

Read the [end-to-end encryption guide](https://helpcenter.aeven.io/en/docs/account/encryption), [all known limitations](packages/sync/README.md#known-limitations-and-deferred-work) and the [Privacy Policy](https://helpcenter.aeven.io/docs/privacy).

-----

<a id="what-you-can-do"></a>
## What you can do with it

Your work rarely lives in one place. Give Æven the outcome you want in your own words:

> “Compare these proposals, check the claims, and make a document explaining the tradeoffs.”
>
> “Find the files that belong to this project and propose a way to organize them.”
>
> “Investigate this bug, implement a fix, and run the relevant tests.”
>
> “Read the project discussion and draft an update for the team.”

Everything below ships with Æven. The desktop app has all of it; the web leaves out what needs your own computer, unless your desktop is running the conversation.

### 🎙️ Dictation and read-aloud

Press the microphone and talk: your words appear in the message box, ready to correct and send, and only speech is captured, not silence. In the desktop app, recognition runs **on your own computer** with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) after a one-time model download; on the web, audio goes to Æven's servers to be transcribed. Answers can be read aloud in the voice and language you pick, using Microsoft Edge's online voices. [Guide](https://helpcenter.aeven.io/en/docs/using/dictation)

### 👥 Meeting transcription with speaker labels

The **Recorder** transcribes a meeting while it happens: you from your microphone, and everyone else from your computer's audio, whether the call is in Zoom, Google Meet, Teams or a browser tab. **No bot joins the call.** Other voices are told apart and numbered (Speaker 1, Speaker 2, …), the language is detected, and both transcription and speaker separation run on your computer. Recordings are saved with their audio, follow your account to your other computers, and can be added to a chat: “list the action items”, “draft the follow-up”. Desktop app on macOS, Windows and Linux. [Guide](https://helpcenter.aeven.io/docs/using/recorder)

### 🌐 In-app browser

- **Beside the conversation:** a built-in browser with tabs. You watch a pointer move to each link, button and field before Æven acts, and sign-ins are kept for next time.
- **You stay in charge of the sensitive steps:** for a sign-in, a captcha or a payment it stops and asks you to do it. It never types your passwords.
- **More than clicking:** it reads pages, fills forms, uploads and downloads files, takes screenshots, and asks before it reads your clipboard, searches your history or clears cookies.

[Guide](https://helpcenter.aeven.io/docs/using/browser)

### 🧩 Browser extension: your own browser, your own sign-ins

The [**Æven extension**](https://chromewebstore.google.com/detail/aeven/cpgmlafibkmklfnpjpjbdgoegpljfofa) for Chrome, Brave, Edge, Arc and other Chromium browsers lets Æven work on sites you are already signed in to. It works in its own **Æven** tab group, in front of you, and does not read your other tabs. The page shows a glow and a status tag while it acts, and notifies you when it needs you or has finished. It works with both the desktop app and chat.aeven.io. With your approval it can also search your browsing history and bookmarks.

**To set it up:** [add Æven from the Chrome Web Store](https://chromewebstore.google.com/detail/aeven/cpgmlafibkmklfnpjpjbdgoegpljfofa) and keep that browser open. In the desktop app, **Settings → Appearance → Browser extension** shows which browsers are connected, and several can be connected at once. Safari, Firefox and phone browsers cannot add it.

### 🖱️ Computer use

Æven operates desktop apps on **macOS, Windows and Linux**: it reads an app's window, clicks, types and scrolls, then checks that the action had its effect. Use it for anything with no connector and no website. It needs a one-time setup of the [Cua Driver](https://github.com/trycua/cua), which Æven guides you through, and the permissions your system asks for. [Guide](https://helpcenter.aeven.io/en/docs/using/computer-use)

### 📱 Phones and simulators

Open an iOS Simulator or Android Emulator beside the conversation, tap through your app, and ask for screenshots. Requires Xcode or Android Studio. [Guide](https://helpcenter.aeven.io/docs/using/devices)

### 💻 Terminal, files and code

- **Terminal:** real interactive shells in the right sidebar, several at once. They keep running when you switch conversations.
- **Files:** browse and search the folder Æven works in, with code, Markdown, image, video and audio previews. Each finished answer lists the files it created or changed.
- **Code:** read, search, edit and run commands; plan before changing anything with `/plan`, set a goal with `/goal`, and type `@` to point at a file or an earlier conversation.
- **Teams of agents:** split a task across subagents and multi-step workflows, including Claude Code and Codex where configured. Long-running work shows in the **Jobs** list while you carry on.

### 🎬 Motion films

Ask for “a 30-second animated explainer of these three numbers, with our logo”. Unlike generated video, a Motion film is **drawn frame by frame from your own material**, so every word is spelled right and every figure is exact. It plays in the conversation as you refine it, and exports to MP4. [Guide](https://helpcenter.aeven.io/en/docs/using/motion-films)

### 🎨 Documents, slides, images and video

Word documents, spreadsheets, presentations from 36 templates (PDF, PowerPoint, Keynote), CVs from 40 templates, charts from your data, web pages and small apps, images, image editing and short video clips. Share any answer as a public link that shows only that answer.

### 📎 Reads what you give it, and searches the web

Attach PDF, Word, Excel, PowerPoint, code, images, screenshots, scanned pages (with text recognition) and short videos, several at once. It searches the web and reads pages when a task needs current information, and can use your location if you allow it.

### ⏰ Bots: work that runs itself

Describe a routine in plain words — a morning brief, an inbox triage, meeting preparation — and a bot does it on a schedule or when something happens. Nothing is saved until you confirm what it may use.

- **Runs while your computer is off.** A bot that needs only the web and your connected accounts runs in Æven Cloud. One that needs your files, browser or apps runs on your computer.
- **Wakes on what happens:** new email, a calendar event, GitHub activity, a **webhook** from another service, or another bot.
- **Bots work as a team.** A **board** lets one research, one write and one review, handing work on within a shared daily budget, with the chain visible as it runs.

[Bots](https://helpcenter.aeven.io/docs/automation/automations) · [Build a team of bots](https://helpcenter.aeven.io/en/docs/automation/bot-board)

### 🛡️ You approve what matters

Before an action of consequence Æven names it in plain words and asks: allow once, allow for this task, or don't. You choose how strict this is. What is available depends on your device, your connected accounts and the access you grant.

-----

<a id="memory"></a>
## Memory that stays yours

The model supplies intelligence. Æven keeps the context that makes it useful to **you**: your preferences and confirmed facts, your projects and environment, the tools and skills available, and procedures learned from finished tasks.

Memory recalls relevant context across conversations, and a background learner turns completed work into procedures it can reuse. Read, correct, or forget any of it in **Settings → Memory**. It belongs to your account and follows you to each device.

**Change the model. Keep your Æven.** Your sessions, memory, and integrations do not belong to a model provider. See the [model guide](docs/user/guide/providers.md).

-----

<a id="connect-your-world"></a>
## Connect your world

In **Settings → Connectors**:

**GitHub · Gmail · Google Drive · Google Calendar · Outlook · OneDrive · SharePoint · Teams · Email accounts · WhatsApp · Telegram · Discord · Slack · any MCP server**

**Skills** imports reusable instructions, including the ones you already have in Claude Code or Codex. Some connections need configuration on your host. Æven's interface is available in English, Chinese, and Spanish.

-----

<a id="run"></a>
## Run

### Web

**[chat.aeven.io](https://chat.aeven.io)** — open it in any browser, a phone included, and sign in. There is nothing to install.

### Desktop app

Download the latest build from [**Releases**](https://github.com/Aeven-AI/Aeven/releases):

| Platform | File |
| --- | --- |
| macOS (Apple silicon or Intel) | `.dmg` |
| Windows (x64 or ARM64) | [**Get it from the Microsoft Store**](https://apps.microsoft.com/detail/9p7q0bfg2z9b), or download the `.exe` |
| Linux (x64 or ARM64) | `.AppImage` or `.deb` |

[![Get it from Microsoft](https://get.microsoft.com/images/en-us%20dark.svg)](https://apps.microsoft.com/detail/9p7q0bfg2z9b)

Sign in to use the included Æven models and sync, or add your own model provider under **Settings → Providers**.

### Your first task

1. Sign in, or add a model provider and its key.
2. Choose a folder to work in.
3. Send a task:

> Summarize this repository and identify its main packages.

<a id="run-from-source"></a>
### Run from source

Install Node.js 22.19+ in the 22.x series or Node.js 24+, and the pnpm version declared in [package.json](package.json).

```sh
git clone https://github.com/Aeven-AI/Aeven.git aeven
cd aeven
pnpm install
```

Then run either the web interface or the desktop app:

**Web interface** — build once, then start it:

```sh
pnpm run build
pnpm avn web
```

It starts at `http://127.0.0.1:3080` and opens your browser. Pass `--no-open` to keep it closed; over SSH it prints the host URL for port forwarding. `pnpm avn web` launches what was built without rebuilding.

**Desktop app** — one command builds and opens it:

```sh
pnpm dev:desktop
```

The development app shows the same sessions and workspaces as the web interface, and uses the web server if one is already running. See the [desktop guide](apps/desktop/README.md) and the [development guide](docs/development.md).

-----

<a id="open-by-design"></a>
## Open by design

You can inspect, run, modify, and extend Æven yourself. Everything is a plugin: the agent loop, model adapters, tools, permissions, session persistence, sync, and UI. [Cordis](https://github.com/cordiverse/cordis) composes them into a running application, a profile selects the composition, and configuration patches replace or extend it.

Add a tool, intercept a model request, supply context, change where commands execute, or build a client on the session event stream. Developers can also run one-shot headless tasks and connect automation clients over ACP; see the [CLI reference](apps/cli/README.md).

- [Architecture](docs/architecture.md) — profiles, the agent loop, session events, and extension points.
- [Plugin development](docs/user/develop/basic/index.md) — build a Cordis plugin.
- [Extension cookbook](docs/cookbook/extension-cookbook.md) — find the extension point for a capability.
- [TypeScript SDK](packages/sdk/client/README.md) and [Python SDK](docs/user/guide/python-sdk.md) — embed agent sessions in your application.
- [Account sync](packages/sync/README.md) — the relay protocol, keys, and packages.
- [Development guide](docs/development.md) — work on the source; coding agents follow [AGENTS.md](AGENTS.md).

Cordis's design is described in [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

<a id="contributing"></a>
## Contributing

Æven is early in development, and we are not accepting external pull requests yet. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before starting work intended for this repository.

You can help by reporting reproducible bugs, sharing feedback and real use cases in [GitHub Discussions](https://github.com/Aeven-AI/Aeven/discussions), or building skills, plugins, and integrations outside this repository. Add the [`avn-plugin`](https://github.com/topics/avn-plugin) topic to plugin repositories so others can find them.

<a id="community-and-support"></a>
## Community and support

Ask questions and share what you are building in [GitHub Discussions](https://github.com/Aeven-AI/Aeven/discussions) or the [Æven Discord community](https://discord.gg/6fmTDy6hYV).

<a id="license"></a>
## License

[Apache-2.0](LICENSE). Attribution for the code Æven derives from is in [NOTICE](NOTICE). Dependency licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
