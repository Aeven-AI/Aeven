# Agent Note: Hosted card pictures use a browser on the Host

Status: implemented

English | [中文](2026-12-02-hosted-card-pictures-use-a-host-browser.zh.md)

## Problem

On the hosted Host every Created card of a web page, Markdown file, or text file showed its placeholder, while the desktop showed a screenshot. `avn-host-artifact-previews` draws those kinds in a headless browser, the hosted bundle named none, and the deployment's Chromium lives in the sandbox image, outside the paths the plugin searches. Each request failed with `BrowserUnavailableError`, which is never cached, so every visit asked again and showed each card's spinner until the empty 204 arrived.

## Decision

The hosted bundle's `artifact-previews` row sets `browserPath` from `AVN_HOSTED_PREVIEW_BROWSER`. Only that row reads the variable: no session, tool, or other plugin is given the browser, and the bundle's other Host-browser rows stay off. Unset, the cards keep their placeholder. The owner chose this on 2026-12-02 over drawing in the jail, on the condition that the browser serves card pictures only.

The Created page also keeps a card's "no source loaded" outcome in its per-account browser record. On the next visit that card is its paper card at once, with no spinner, while its sources are asked once more behind it; a picture that arrives replaces the paper card.

## Alternatives considered

- **Draw inside the account's jail.** Deferred: the sandbox image already carries Chromium, and a page would then see only its account's folder and the egress proxy, but the preview plugin has no path into the jail yet.
- **Install Chromium at a searched path such as `/usr/bin/chromium`.** Rejected: Motion's browser resolution searches the same paths, so the browser would no longer be limited to card pictures.
- **Start Chromium with `--no-sandbox`.** Rejected: account-made pages would run without Chromium's renderer sandbox in the Host's own user.

## Consequences

A page an account made runs its scripts in a Chromium on the Host, under Chromium's sandbox, and can send requests from the Host's network, including to loopback services; the [hosted bundle README](../../../../packages/bundle/hosted-app/README.md#known-limitations-and-deferred-work) lists this. Where AppArmor restricts unprivileged user namespaces, the named executable needs a profile granting `userns`.

## Verification

Reload `/created/apps` on the hosted Host: each `/api/artifact-preview` request for an `.html` file answers 200 `image/webp`, and a second visit reads it from the browser's cache.
