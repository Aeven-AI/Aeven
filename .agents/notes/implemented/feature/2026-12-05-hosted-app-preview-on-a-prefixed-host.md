# Agent Note: Hosted app preview answers on a prefixed host

Status: implemented

English | [中文](2026-12-05-hosted-app-preview-on-a-prefixed-host.zh.md)

## Problem

On 2026-12-05 a conversation on Aeven Web made a React app and showed it with `sidebar_files`. The Files pane drew a blank page. The hosted Host had no `AVN_HOSTED_PREVIEW_ORIGIN`, so `app-preview` was disabled, `/api/app-preview` answered 404, and the pane fell back to the project's source `index.html`, whose `/src/main.tsx` no file route serves. The app template of `sandbox-jail` was not installed either.

The address [the origin note](2026-12-03-app-preview-on-its-own-origin.md) planned, `https://{name}.aeven.app`, was taken since: the Aeven API stores published copies and nginx serves them at that pattern, without the Host on the request path. `origin` required the name to be the whole first label, and Cloudflare's certificate covers one label under `aeven.app`, so no other pattern on the domain was expressible.

The same run changed every file through shell commands, so the Created page had no candidate for the app.

## Decision

- **A prefix before the name.** `origin` accepts `https://<prefix>--{name}.<domain>`. The prefix is lowercase letters, digits and inner hyphens and must end in `--`. The hosted deployment uses `https://p--{name}.aeven.app`, and the proxy sends that pattern to the Host.
- **No site name holds `--`.** The Host's rename refuses such a name, and the Aeven API's name rule does the same in `servers/node`. A private host therefore never equals the public host of another site, so nobody can publish a site that answers inside another owner's preview frame.
- **A shown page is an app candidate.** When one of the Session's commands started a project, an `index.html` it opened with `sidebar_files` is a candidate, confirmed on disk like the others. `CACHE_VERSION` is 15.

## Alternatives considered

- **One host for the private site and its published copy.** nginx would have to tell the owner's credentialed requests from public ones, or the owner would see the published copy instead of the working files.
- **`p-{name}`.** A site named `p-shop` is plausible, and reserving every `p-` name blocks real names; `--` blocks none in practice.
- **A second label, `{name}.preview.aeven.app`.** It needs a certificate the deployment does not have.

## Consequences

- The security work the origin note lists for `aeven.app` (session cookies with the `__Host-` prefix, the Public Suffix List entry) is still open; private sites answer only credentialed requests, and published sites already put user content on the domain.
- An app made without a scaffolder command, or one the Session never shows, is still not listed.
