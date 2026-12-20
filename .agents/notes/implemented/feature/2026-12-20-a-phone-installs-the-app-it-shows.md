# Agent Note: A phone installs the app it shows

Status: implemented

English | [中文](2026-12-20-a-phone-installs-the-app-it-shows.zh.md)

## Problem

The modals that install and launch a phone app were laid out for a computer. Opened on a phone, Install showed a code to scan on the screen of the phone that had to scan it. The heading lay over the app's picture, and texts and buttons shared one narrow row, so "Still needed" broke into six lines. Telegram's sign-in opened on a code as well, and the authenticator setup kept its key closed under one.

## Decision

`phonePlatform()` in `ui-primitives` tells which phone a page runs on, and each place that shows a code to scan asks it or the primary pointer.

- **The phone the modal is opened on downloads the app itself.** Install opens on that phone's own way. On Android the finished cloud build starts downloading at once, also when it was finished before the modal opened, and a button downloads it again. On an iPhone a button opens TestFlight.
- **Another phone still gets its code.** The way to an iPhone, opened on an Android phone, shows the code, since the iPhone can scan it there.
- **The download runs in a hidden frame.** A build takes about a minute, after which a browser no longer counts the press on Start building and blocks a new tab. A frame needs no press, leaves the page in place when the address has ended, and stays when the modal closes. Each build's address is loaded once per page load, so opening the modal again repeats no 40 MB download.
- **A computer's own build waits for a press.** Its address is plain HTTP on the local network, which a page served over HTTPS may open but not frame.
- **On a narrow window the modal fills the screen in one column,** as the settings do. The heading has a row of its own, the app shows its upper part, the screenshots scroll sideways, and every text and button takes the whole width.
- **Telegram opens on the phone number, as WhatsApp does,** and the authenticator setup shows its key open.

## Alternatives considered

- **Downloading with a link.** A browser ignores `download` for another origin, so an address that has ended would replace the app with an error page.
- **Fetching the file and saving it from memory.** It needs cross-origin permission on the address and holds 40 MB in a phone's memory.
- **Hiding the other phone's way on a phone.** The person may hold one phone and want the app on another.

## Consequences

- Android asks to confirm the file and, once, to allow installing from the browser; a page cannot answer either.
- An iPad and an Android tablet count as phones.
- Opening Install on an Android phone while a finished build is kept downloads that build, which may be older than the app's latest change; Build again makes a new one.
